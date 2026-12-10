import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachReportRuntime } from '../src/report/reportRuntime';

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]) {
    for (const token of tokens) this.set.add(token);
  }
  remove(...tokens: string[]) {
    for (const token of tokens) this.set.delete(token);
  }
  toggle(token: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string) {
    return this.set.has(token);
  }
}

class FakeElement {
  id = '';
  className = '';
  textContent: string | null = '';
  value = '';
  src = '';
  alt = '';
  open = false;
  disabled = false;
  hidden = false;
  checked = false;
  offsetWidth = 100;
  dataset: Record<string, string | undefined> = {};
  style: Record<string, string> & { setProperty: (name: string, val: string) => void } = Object.assign(
    {} as Record<string, string>,
    {
      setProperty(this: Record<string, string>, name: string, val: string) {
        this[name] = val;
      },
    },
  );
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Set<(event: unknown) => void>>();
  scrolled = false;

  constructor(readonly tagName: string, attrs: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') {
      this.className = value;
      for (const cls of value.split(/\s+/).filter(Boolean)) this.classList.add(cls);
    }
    if (name.startsWith('data-')) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = value;
    }
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'src') this.src = '';
  }
  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((item) => item !== this);
    this.parentElement = null;
  }
  addEventListener(type: string, handler: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(handler);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({ preventDefault: () => undefined, ...event });
    }
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const trimmed = part.trim();
      if (!trimmed) return false;
      const pieces = trimmed.split(/\s+/);
      const leaf = pieces[pieces.length - 1]!;
      const ancestor = pieces.length > 1 ? pieces.slice(0, -1).join(' ') : undefined;
      if (!this.matchesSingle(leaf)) return false;
      if (!ancestor) return true;
      let cursor = this.parentElement;
      while (cursor) {
        if (cursor.matches(ancestor)) return true;
        cursor = cursor.parentElement;
      }
      return false;
    });
  }
  private matchesSingle(sel: string): boolean {
    let rest = sel;
    const tagMatch = rest.match(/^[a-z0-9]+/i);
    if (tagMatch) {
      if (this.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    for (const m of rest.matchAll(/\.([a-z0-9_-]+)/gi)) {
      if (!this.classList.contains(m[1]!)) return false;
    }
    for (const m of rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)) {
      const attr = m[1]!;
      const val = m[2];
      const current = this.getAttribute(attr);
      if (current === null) return false;
      if (val !== undefined && current !== val) return false;
    }
    return true;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    let cursor = this.parentElement;
    while (cursor) {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }
  scrollIntoView(): void {
    this.scrolled = true;
  }
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
    this.dispatch('close');
  }
  select(): void {
    // noop
  }
  getBoundingClientRect() {
    return { left: 100, top: 100, right: 500, bottom: 400 };
  }
}

function buildReportFixtureDom() {
  const root = new FakeElement('html', { 'data-theme': 'light', 'data-report-hash': 'abc123' });
  const body = new FakeElement('body');
  root.appendChild(body);

  // Audience buttons + tech drawer
  const readerBtn = new FakeElement('button', { 'data-audience-btn': 'reader' });
  const engineerBtn = new FakeElement('button', { 'data-audience-btn': 'engineer' });
  const aiBtn = new FakeElement('button', { 'data-audience-btn': 'ai' });
  const drawer = new FakeElement('details', { class: 'wl-tech-drawer' });
  body.appendChild(readerBtn);
  body.appendChild(engineerBtn);
  body.appendChild(aiBtn);
  body.appendChild(drawer);

  // AI handoff text & copy button
  const aiPre = new FakeElement('pre', { id: 'wl-ai-handoff-text' });
  aiPre.textContent = '# AI Handoff Payload';
  const copyAiBtn = new FakeElement('button', { 'data-action': 'copy-ai-handoff' });
  const copyAiLabel = new FakeElement('span');
  copyAiLabel.textContent = '一键复制给 AI';
  copyAiBtn.appendChild(copyAiLabel);
  body.appendChild(aiPre);
  body.appendChild(copyAiBtn);

  // Theme toggle & print
  const themeBtn = new FakeElement('button', { 'data-action': 'toggle-theme' });
  const themeSpan = new FakeElement('span');
  themeBtn.appendChild(themeSpan);
  const printBtn = new FakeElement('button', { 'data-action': 'print-report' });
  body.appendChild(themeBtn);
  body.appendChild(printBtn);

  // Visual flow node & target section + seek button
  const flowTarget = new FakeElement('section', { id: 'block-step-1' });
  const flowNode = new FakeElement('button', { 'data-flow-target': 'block-step-1' });
  const seekBtn = new FakeElement('button', { 'data-seek-ms': '4200' });
  body.appendChild(flowTarget);
  body.appendChild(flowNode);
  body.appendChild(seekBtn);

  // Mobile TOC + Desktop TOC
  const mobileToc = new FakeElement('details', { class: 'wl-mobile-toc' });
  mobileToc.open = true;
  const mobileTocLink = new FakeElement('a', { class: 'wl-toc-link', href: '#block-step-1' });
  mobileToc.appendChild(mobileTocLink);
  const desktopToc = new FakeElement('aside', { class: 'wl-toc' });
  const desktopTocLink = new FakeElement('a', { class: 'wl-toc-link', href: '#block-step-1' });
  desktopToc.appendChild(desktopTocLink);
  body.appendChild(mobileToc);
  body.appendChild(desktopToc);

  // Before/After slider
  const baSection = new FakeElement('section', {
    'data-block-type': 'before_after',
    'data-ba-mode': 'slider',
  });
  const baToggle = new FakeElement('button', { 'data-action': 'toggle-ba-mode' });
  const baSlider = new FakeElement('div', { class: 'wl-ba-slider' });
  const baRange = new FakeElement('input', { 'data-ba-slider': '' });
  baRange.value = '65';
  baSection.appendChild(baToggle);
  baSection.appendChild(baSlider);
  baSection.appendChild(baRange);
  body.appendChild(baSection);

  // Lightbox + 2 triggers
  const trigger1 = new FakeElement('button', {
    'data-lightbox-src': 'data:image/webp;base64,AAA',
    'data-lightbox-alt': 'Frame 1',
    'data-lightbox-focus': JSON.stringify({
      nx: 0.4,
      ny: 0.5,
      pinNumber: 1,
      box: { x: 0.3, y: 0.4, w: 0.2, h: 0.2 },
    }),
  });
  const trigger2 = new FakeElement('button', {
    'data-lightbox-src': 'data:image/webp;base64,BBB',
    'data-lightbox-alt': 'Frame 2',
  });
  const lightbox = new FakeElement('dialog', { id: 'screenshot-lightbox' });
  const stage = new FakeElement('div', { class: 'wl-lightbox-stage' });
  const lbImg = new FakeElement('img');
  const lbOverlay = new FakeElement('div', { class: 'wl-lightbox-overlay' });
  stage.appendChild(lbImg);
  stage.appendChild(lbOverlay);
  const lbCaption = new FakeElement('div', { class: 'wl-lightbox-caption' });
  const lbCounter = new FakeElement('span', { class: 'wl-lightbox-counter' });
  const lbPrev = new FakeElement('button', { 'data-lightbox-nav': 'prev' });
  const lbNext = new FakeElement('button', { 'data-lightbox-nav': 'next' });
  const lbZoom = new FakeElement('button', { 'data-lightbox-action': 'zoom' });
  const lbAnno = new FakeElement('button', { 'data-lightbox-action': 'annotations' });
  lightbox.appendChild(stage);
  lightbox.appendChild(lbCaption);
  lightbox.appendChild(lbCounter);
  lightbox.appendChild(lbPrev);
  lightbox.appendChild(lbNext);
  lightbox.appendChild(lbZoom);
  lightbox.appendChild(lbAnno);
  body.appendChild(trigger1);
  body.appendChild(trigger2);
  body.appendChild(lightbox);

  // Code card copy
  const codeCard = new FakeElement('div', { class: 'wl-code-card' });
  const pre = new FakeElement('pre');
  const code = new FakeElement('code');
  code.textContent = 'const ok = true;';
  pre.appendChild(code);
  const copyCodeBtn = new FakeElement('button', { 'data-action': 'copy-code' });
  codeCard.appendChild(pre);
  codeCard.appendChild(copyCodeBtn);
  body.appendChild(codeCard);

  // Action checklist
  const checklist = new FakeElement('section', { 'data-block-type': 'action_checklist' });
  const checkItem = new FakeElement('label', { class: 'wl-check-item' });
  const checkbox = new FakeElement('input', { type: 'checkbox', 'data-checklist-item': 'item-1' });
  const progressBadge = new FakeElement('span', { 'data-checklist-progress': '' });
  const progressBar = new FakeElement('div', { 'data-checklist-bar': '' });
  checkItem.appendChild(checkbox);
  checklist.appendChild(checkItem);
  checklist.appendChild(progressBadge);
  checklist.appendChild(progressBar);
  body.appendChild(checklist);

  const storageMap = new Map<string, string>();
  const postedMessages: unknown[] = [];
  let printCalls = 0;
  let observerCallback: ((entries: Array<{ isIntersecting: boolean; target: FakeElement; boundingClientRect: { top: number } }>) => void) | undefined;

  class FakeIntersectionObserver {
    constructor(cb: typeof observerCallback) {
      observerCallback = cb;
    }
    observe() {}
    disconnect() {}
  }

  const fakeWin = {
    print: () => {
      printCalls += 1;
    },
    parent: {
      postMessage: (msg: unknown) => {
        postedMessages.push(msg);
      },
    },
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => {
        storageMap.set(key, val);
      },
    },
    IntersectionObserver: FakeIntersectionObserver,
  };

  const doc = {
    documentElement: root,
    body,
    defaultView: fakeWin,
    createElement: (tag: string) => new FakeElement(tag),
    execCommand: () => true,
    getElementById: (id: string) => {
      if (root.id === id) return root;
      const all = root.querySelectorAll('*');
      return all.find((el) => el.id === id) ?? null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === '*') {
        const all: FakeElement[] = [];
        const walk = (n: FakeElement) => {
          for (const c of n.children) {
            all.push(c);
            walk(c);
          }
        };
        walk(root);
        return all;
      }
      return root.querySelectorAll(sel);
    },
    querySelector: (sel: string) => root.querySelector(sel),
  };

  return {
    doc: doc as unknown as Document,
    root,
    readerBtn,
    engineerBtn,
    aiBtn,
    drawer,
    copyAiBtn,
    copyAiLabel,
    themeBtn,
    themeSpan,
    printBtn,
    flowNode,
    flowTarget,
    seekBtn,
    mobileToc,
    mobileTocLink,
    desktopTocLink,
    baSection,
    baToggle,
    baSlider,
    baRange,
    trigger1,
    trigger2,
    lightbox,
    lbImg,
    lbOverlay,
    lbCaption,
    lbCounter,
    lbPrev,
    lbNext,
    lbZoom,
    lbAnno,
    copyCodeBtn,
    checkbox,
    checkItem,
    progressBadge,
    progressBar,
    postedMessages,
    getPrintCalls: () => printCalls,
    triggerIntersect: () =>
      observerCallback?.([
        { isIntersecting: true, target: flowTarget, boundingClientRect: { top: 10 } },
      ]),
    storageMap,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('attachReportRuntime (V3 interactive report runtime)', () => {
  it('binds audience views, theme, print, visual flow jump, seek postMessage, slider, lightbox, copy, and checklist', async () => {
    const copied: string[] = [];
    vi.stubGlobal('window', {
      setTimeout: (fn: () => void) => {
        fn();
        return 1;
      },
      localStorage: { getItem: () => null, setItem: () => undefined },
      postMessage: () => undefined,
    });
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });

    const fixture = buildReportFixtureDom();
    const dispose = attachReportRuntime(fixture.doc);
    // Second call is idempotent no-op
    expect(typeof attachReportRuntime(fixture.doc)).toBe('function');

    // 1. Audience switcher
    expect(fixture.root.dataset.audience).toBe('reader');
    expect(fixture.drawer.open).toBe(false);
    fixture.engineerBtn.dispatch('click');
    expect(fixture.root.dataset.audience).toBe('engineer');
    expect(fixture.drawer.open).toBe(true);
    fixture.aiBtn.dispatch('click');
    expect(fixture.root.dataset.audience).toBe('ai');
    fixture.readerBtn.dispatch('click');
    expect(fixture.drawer.open).toBe(false);

    // 2. Copy AI handoff + code copy
    fixture.copyAiBtn.dispatch('click');
    fixture.copyCodeBtn.dispatch('click');
    await Promise.resolve();
    expect(copied).toEqual(['# AI Handoff Payload', 'const ok = true;']);

    // 3. Theme toggle & print
    fixture.themeBtn.dispatch('click');
    expect(fixture.root.dataset.theme).toBe('dark');
    expect(fixture.themeSpan.textContent).toBe('切换亮色');
    fixture.printBtn.dispatch('click');
    expect(fixture.getPrintCalls()).toBe(1);

    // 4. Visual flow click & seek postMessage
    fixture.flowNode.dispatch('click');
    expect(fixture.flowTarget.scrolled).toBe(true);
    fixture.seekBtn.dispatch('click');
    expect(fixture.postedMessages).toEqual([{ type: 'wl-report-seek', timestampMs: 4200 }]);

    // 5. Mobile TOC & Desktop TOC click MUST preventDefault (avoids srcdoc iframe navigation hang) & smooth-scroll
    const desktopPrevented = vi.fn();
    fixture.flowTarget.scrolled = false;
    fixture.desktopTocLink.dispatch('click', { preventDefault: desktopPrevented });
    expect(desktopPrevented).toHaveBeenCalledTimes(1);
    expect(fixture.flowTarget.scrolled).toBe(true);
    expect(fixture.desktopTocLink.classList.contains('is-active')).toBe(true);

    // Clicking TOC while in AI handoff view automatically restores reading view so target is visible
    fixture.aiBtn.dispatch('click');
    expect(fixture.root.dataset.audience).toBe('ai');
    const mobilePrevented = vi.fn();
    fixture.flowTarget.scrolled = false;
    fixture.mobileToc.open = true;
    fixture.mobileTocLink.dispatch('click', { preventDefault: mobilePrevented });
    expect(mobilePrevented).toHaveBeenCalledTimes(1);
    expect(fixture.root.dataset.audience).toBe('reader');
    expect(fixture.mobileToc.open).toBe(false);
    expect(fixture.flowTarget.scrolled).toBe(true);

    fixture.triggerIntersect();
    expect(fixture.desktopTocLink.classList.contains('is-active')).toBe(true);

    // 6. Before/After slider toggle + input
    fixture.baToggle.dispatch('click');
    expect(fixture.baSection.getAttribute('data-ba-mode')).toBe('side_by_side');
    fixture.baRange.dispatch('input');
    expect(fixture.baSlider.style['--pos']).toBe('65%');

    // 7. Lightbox open, overlay pins, nav, zoom, annotations toggle, keyboard, backdrop close
    fixture.trigger1.dispatch('click');
    expect(fixture.lightbox.open).toBe(true);
    expect(fixture.lbCounter.textContent).toBe('1 / 2');
    expect(fixture.lbOverlay.children.length).toBe(2); // focus rect + pin
    fixture.lbNext.dispatch('click');
    expect(fixture.lbCounter.textContent).toBe('2 / 2');
    fixture.lbPrev.dispatch('click');
    expect(fixture.lbCounter.textContent).toBe('1 / 2');
    fixture.lbZoom.dispatch('click');
    expect(fixture.lightbox.dataset.zoom).toBe('actual');
    fixture.lbAnno.dispatch('click');
    expect(fixture.lightbox.dataset.hideAnnotations).toBe('true');
    fixture.lightbox.dispatch('keydown', { key: 'ArrowRight' });
    expect(fixture.lbCounter.textContent).toBe('2 / 2');
    fixture.lightbox.dispatch('keydown', { key: 'ArrowLeft' });
    expect(fixture.lbCounter.textContent).toBe('1 / 2');
    fixture.lightbox.dispatch('pointerdown', { clientX: 10, clientY: 10 });
    fixture.lightbox.dispatch('pointerup', { clientX: 10, clientY: 10 });
    expect(fixture.lightbox.open).toBe(false);

    // 8. Action checklist persistence + progress bar
    fixture.checkbox.checked = true;
    fixture.checkbox.dispatch('change');
    expect(fixture.progressBadge.textContent).toBe('已完成 1 / 1 (100%)');
    expect(fixture.progressBar.style.width).toBe('100%');
    expect(fixture.storageMap.get('wl-report-checks-abc123')).toContain('"item-1":true');

    // 9. Cleanup releases runtime marker
    dispose();
    expect(fixture.root.dataset.wlRuntimeBound).toBeUndefined();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventCollector } from '../src/probe/event-collector';
import type { CapturedEvent, SourceHint } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000001';
const sourceHint: SourceHint = {
  framework: 'react19',
  componentStack: ['CheckoutButton'],
  filePath: 'src/CheckoutButton.tsx',
  line: 28,
  column: 5,
  resolutionMethod: 'debugStack_sourcemap',
};

class EventSurface {
  private listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    const entries = this.listeners.get(type) ?? new Set();
    entries.add(listener);
    this.listeners.set(type, entries);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as Event);
  }
}

function target(overrides: Record<string, unknown> = {}) {
  const attributes = new Map<string, string>(Object.entries((overrides.attributes ?? {}) as Record<string, string>));
  return {
    tagName: 'BUTTON',
    textContent: 'Place order',
    value: '',
    type: 'button',
    autocomplete: '',
    dataset: {},
    labels: [],
    parentElement: null,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    hasAttribute: (name: string) => attributes.has(name),
    closest: () => null,
    getBoundingClientRect: () => ({ x: 40, y: 50, width: 120, height: 32 }),
    ...overrides,
  };
}

function makeHarness() {
  const document = new EventSurface();
  const window = Object.assign(new EventSurface(), {
    innerWidth: 1280,
    innerHeight: 720,
    location: { href: 'https://shop.test/checkout' },
    setTimeout,
    clearTimeout,
  });
  const batches: CapturedEvent[][] = [];
  let id = 1;
  const collector = createEventCollector({
    sessionId,
    startedAt: 1000,
    document: document as unknown as Document,
    window: window as unknown as Window,
    now: () => 1125,
    makeId: () => `0190a5e6-0000-7000-8000-${String(id++).padStart(12, '0')}`,
    findCss: () => '#checkout-submit',
    requestSourceHint: async () => sourceHint,
    sendBatch: async (events) => { batches.push(events); },
  });
  return { document, window, batches, collector };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Isolated World event collector', () => {
  it('captures click coordinates, semantic locator, CSS selector and source hint', async () => {
    const h = makeHarness();
    h.collector.start();
    const button = target({ attributes: { 'data-testid': 'checkout-submit' } });
    h.document.dispatch('click', {
      target: button,
      clientX: 72,
      clientY: 61,
      composedPath: () => [button],
    });
    await h.collector.flush();

    expect(h.batches.flat()).toMatchObject([
      {
        sessionId,
        timestampMs: 125,
        kind: 'click',
        coords: { x: 72, y: 61, viewportW: 1280, viewportH: 720 },
        target: {
          tag: 'button',
          textSnippet: 'Place order',
          cssSelector: '#checkout-submit',
          playwrightLocator: "getByTestId('checkout-submit')",
        },
        sourceHint,
      },
    ]);
    await h.collector.stop();
  });

  it('ignores extension UI clicks found in the composed path', async () => {
    const h = makeHarness();
    h.collector.start();
    const button = target();
    const host = { getAttribute: (name: string) => name === 'data-walkthrough-ignore' ? 'true' : null };
    h.document.dispatch('click', { target: button, clientX: 2, clientY: 3, composedPath: () => [button, host] });
    await h.collector.flush();
    expect(h.batches.flat()).toEqual([]);
    await h.collector.stop();
  });

  it('debounces ordinary input to the latest value and redacts sensitive fields', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.collector.start();
    const ordinary = target({
      tagName: 'INPUT',
      type: 'text',
      value: 'first',
      attributes: { 'aria-label': 'Search' },
      textContent: '',
    });
    h.document.dispatch('input', { target: ordinary, composedPath: () => [ordinary] });
    ordinary.value = 'latest';
    h.document.dispatch('input', { target: ordinary, composedPath: () => [ordinary] });
    const password = target({ tagName: 'INPUT', type: 'password', value: 'top-secret', textContent: '' });
    h.document.dispatch('input', { target: password, composedPath: () => [password] });

    await vi.advanceTimersByTimeAsync(300);
    await h.collector.flush();
    expect(h.batches.flat()).toMatchObject([
      { kind: 'input', value: 'latest', target: { playwrightLocator: "getByRole('textbox', { name: 'Search', exact: true })" } },
      { kind: 'input', value: '[REDACTED]' },
    ]);
    await h.collector.stop();
  });

  it('records route changes, manual marks, and annotations with screenshot ids', async () => {
    const h = makeHarness();
    h.collector.start();
    h.window.location.href = 'https://shop.test/checkout/complete';
    h.window.dispatch('popstate');
    h.collector.recordManualMark('Payment confirmed');
    h.collector.recordAnnotation({ x: 400, y: 250, viewportW: 1280, viewportH: 720 }, '0190a5e6-0000-7000-8000-000000000010');
    await h.collector.flush();

    expect(h.batches.flat().map((event) => event.kind)).toEqual([
      'navigation', 'manual_mark', 'annotation_draw',
    ]);
    expect(h.batches.flat()[0]).toMatchObject({ value: 'https://shop.test/checkout/complete' });
    expect(h.batches.flat()[2]).toMatchObject({ screenshotId: '0190a5e6-0000-7000-8000-000000000010' });
    await h.collector.stop();
  });

  it('flushes a pending debounced input when recording stops', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.collector.start();
    const input = target({ tagName: 'INPUT', type: 'text', value: 'last keystroke', textContent: '' });
    h.document.dispatch('input', { target: input, composedPath: () => [input] });
    await h.collector.stop();
    expect(h.batches.flat()).toMatchObject([{ kind: 'input', value: 'last keystroke' }]);
  });

  it('redacts input and strips text metadata inside a sensitive shadow host', async () => {
    const h = makeHarness();
    h.collector.start();
    const input = target({ tagName: 'INPUT', value: 'private text', textContent: 'private label' });
    const host = target({ attributes: { 'data-sensitive': '' } });
    h.document.dispatch('input', { target: host, composedPath: () => [input, host] });
    await h.collector.stop();
    const [event] = h.batches.flat();
    expect(event).toMatchObject({ kind: 'input', value: '[REDACTED]' });
    expect(event?.target?.textSnippet).toBeUndefined();
    expect(event?.target?.playwrightLocator).toBeUndefined();
  });

  it('flushes the click and pending input on pagehide even when source resolution is pending', async () => {
    const h = makeHarness();
    h.collector.start();
    const button = target();
    const input = target({ tagName: 'INPUT', value: 'last keystroke' });
    h.document.dispatch('click', { target: button, clientX: 20, clientY: 30, composedPath: () => [button] });
    h.document.dispatch('input', { target: input, composedPath: () => [input] });
    h.window.dispatch('pagehide');
    expect(h.batches.flat()).toMatchObject([{ kind: 'click' }, { kind: 'input', value: 'last keystroke' }]);
    await h.collector.stop();
  });

  it('computes normalized coords (nx/ny), dpr, scroll, and boundingBox.norm on clicks', async () => {
    const h = makeHarness();
    Object.assign(h.window, { devicePixelRatio: 2, scrollX: 12, scrollY: 34 });
    Object.assign(h.document, { documentElement: { clientWidth: 1000, clientHeight: 500 } });
    h.collector.start();
    const button = target({
      getBoundingClientRect: () => ({ left: 200, top: 100, x: 200, y: 100, width: 100, height: 50 }),
    });
    h.document.dispatch('click', {
      target: button,
      clientX: 250,
      clientY: 125,
      composedPath: () => [button],
    });
    await h.collector.flush();
    const [evt] = h.batches.flat();
    expect(evt?.coords).toMatchObject({
      x: 250,
      y: 125,
      viewportW: 1000,
      viewportH: 500,
      dpr: 2,
      nx: 0.25,
      ny: 0.25,
      scrollX: 12,
      scrollY: 34,
    });
    expect(evt?.target?.boundingBox).toMatchObject({
      x: 200,
      y: 100,
      width: 100,
      height: 50,
      norm: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 },
    });
    await h.collector.stop();
  });

  it('promotes clicks on nested <svg><path> inside a clickable pointer container to the container', async () => {
    const h = makeHarness();
    h.collector.start();
    const pathEl = target({
      tagName: 'path',
      textContent: '',
      getBoundingClientRect: () => ({ left: 102, top: 52, x: 102, y: 52, width: 12, height: 12 }),
    });
    const svgEl = target({
      tagName: 'svg',
      textContent: '',
      getBoundingClientRect: () => ({ left: 100, top: 50, x: 100, y: 50, width: 16, height: 16 }),
    });
    const clickableCard = target({
      tagName: 'DIV',
      textContent: '提交订单',
      style: { cursor: 'pointer' },
      getBoundingClientRect: () => ({ left: 90, top: 40, x: 90, y: 40, width: 140, height: 40 }),
    });
    h.document.dispatch('click', {
      target: pathEl,
      clientX: 108,
      clientY: 58,
      composedPath: () => [pathEl, svgEl, clickableCard],
    });
    await h.collector.flush();
    const [evt] = h.batches.flat();
    expect(evt?.target?.tag).toBe('div');
    expect(evt?.target?.textSnippet).toBe('提交订单');
    expect(evt?.target?.boundingBox?.width).toBe(140);
    await h.collector.stop();
  });
});

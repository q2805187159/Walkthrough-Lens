import { finder } from '@medv/finder';
import { CapturedEventSchema, type CapturedEvent, type CoordsSchema } from '../types/schema';
import type { SourceHint } from '../types/schema';
import { isIgnoredTarget } from './ignore';
import { buildPlaywrightLocator, findInteractionTarget } from './locator';
import { isSensitiveField, REDACTED_INPUT, type SensitiveFieldLike } from './sensitive';
import { makeCaptureId } from './capture-id';
import type { NormalizedProbeEvent } from './event-normalizer';

type Coordinate = (typeof CoordsSchema)['_output'];

export interface EventCollectorOptions {
  sessionId: string;
  startedAt: number;
  document: Pick<Document, 'addEventListener' | 'removeEventListener'> & {
    documentElement?: { clientWidth?: number; clientHeight?: number } | null;
  };
  window: Pick<Window, 'addEventListener' | 'removeEventListener' | 'innerWidth' | 'innerHeight' | 'location' | 'setTimeout' | 'clearTimeout'> & {
    devicePixelRatio?: number;
    scrollX?: number;
    scrollY?: number;
  };
  now(): number;
  makeId?(): string;
  findCss?(element: Element): string;
  requestSourceHint?(cssSelector: string): Promise<SourceHint | undefined>;
  onClick?(coords: Coordinate): void;
  initialNavigation?: boolean;
  sendBatch(events: CapturedEvent[]): Promise<void>;
}

export interface EventCollector {
  start(): void;
  stop(): Promise<void>;
  flush(): Promise<void>;
  recordManualMark(value?: string, coords?: Coordinate, screenshotId?: string, timestampMs?: number): void;
  recordAnnotation(coords: Coordinate, screenshotId?: string, timestampMs?: number, target?: CapturedEvent['target']): void;
  recordProbe(event: NormalizedProbeEvent): void;
}

function asElement(value: EventTarget | null): Element | undefined {
  if (typeof value !== 'object' || value === null || !('tagName' in value)) return undefined;
  return value as Element;
}

function textSnippet(element: Element): string | undefined {
  const accessible = element.getAttribute('aria-label') ??
    (element as HTMLInputElement).labels?.[0]?.textContent ??
    element.textContent ?? '';
  const text = accessible.trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, 120) : undefined;
}

function isSensitiveTarget(element: Element, path: readonly EventTarget[]): boolean {
  return isSensitiveField(element as unknown as SensitiveFieldLike) ||
    path.some((node) => asElement(node)?.hasAttribute('data-sensitive'));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function eventTarget(
  element: Element,
  findCss: (element: Element) => string,
  sensitive: boolean,
  vw: number,
  vh: number,
): CapturedEvent['target'] {
  let cssSelector: string | undefined;
  try {
    if (!sensitive) cssSelector = findCss(element).trim() || undefined;
  } catch {
    cssSelector = undefined;
  }

  let playwrightLocator: string | undefined;
  try {
    if (!sensitive) playwrightLocator = buildPlaywrightLocator(element, () => cssSelector ?? '');
  } catch {
    playwrightLocator = undefined;
  }

  const rect = element.getBoundingClientRect();
  const rectLeft = typeof rect.left === 'number' ? rect.left : rect.x;
  const rectTop = typeof rect.top === 'number' ? rect.top : rect.y;
  const boundingBox = rect.width > 0 && rect.height > 0
    ? {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      norm: {
        x: clamp01(rectLeft / vw),
        y: clamp01(rectTop / vh),
        w: clamp01(rect.width / vw),
        h: clamp01(rect.height / vh),
      },
    }
    : undefined;
  const text = sensitive ? undefined : textSnippet(element);
  return {
    tag: element.tagName.toLowerCase(),
    ...(text ? { textSnippet: text } : {}),
    ...(cssSelector ? { cssSelector } : {}),
    ...(playwrightLocator ? { playwrightLocator } : {}),
    ...(boundingBox ? { boundingBox } : {}),
  };
}

export function createEventCollector(options: EventCollectorOptions): EventCollector {
  const findCss = options.findCss ?? finder;
  const makeId = options.makeId ?? makeCaptureId;
  let pending: CapturedEvent[] = [];
  let flushing: Promise<void> | undefined;
  let flushTimer: number | undefined;
  let started = false;
  const pendingInputs = new Map<Element, CapturedEvent>();
  const inputTimers = new Map<Element, number>();
  const pendingCaptures = new Set<Promise<void>>();

  function timestampMs(): number {
    return Math.max(0, Math.floor(options.now() - options.startedAt));
  }

  function makeEvent(
    kind: CapturedEvent['kind'],
    input: {
      value?: string;
      coords?: Coordinate;
      target?: CapturedEvent['target'];
      sourceHint?: SourceHint;
      screenshotId?: string;
    } = {},
  ): CapturedEvent {
    return CapturedEventSchema.parse({
      id: makeId(),
      sessionId: options.sessionId,
      timestampMs: timestampMs(),
      kind,
      ...input,
    });
  }

  function scheduleFlush(): void {
    if (!started || flushTimer !== undefined) return;
    flushTimer = options.window.setTimeout(() => {
      flushTimer = undefined;
      void flush().catch(() => scheduleFlush());
    }, 250);
  }

  function queue(event: CapturedEvent): void {
    pending.push(event);
    if (pending.length >= 25) {
      void flush().catch(() => scheduleFlush());
    } else {
      scheduleFlush();
    }
  }

  async function flush(waitForSource = true): Promise<void> {
    if (waitForSource && pendingCaptures.size > 0) await Promise.all([...pendingCaptures]);
    if (flushing) return flushing;
    const drain = async () => {
      while (pending.length > 0) {
        const batch = pending.slice(0, 100);
        await options.sendBatch(batch);
        pending = pending.slice(batch.length);
      }
    };
    flushing = drain();
    try {
      await flushing;
    } finally {
      flushing = undefined;
    }
  }

  function viewportSize(): { vw: number; vh: number } {
    return {
      vw: Math.max(1, options.document.documentElement?.clientWidth || options.window.innerWidth || 1),
      vh: Math.max(1, options.document.documentElement?.clientHeight || options.window.innerHeight || 1),
    };
  }

  function coordinates(x: number, y: number): Coordinate {
    const { vw, vh } = viewportSize();
    return {
      x,
      y,
      viewportW: vw,
      viewportH: vh,
      dpr: options.window.devicePixelRatio || 1,
      nx: clamp01(x / vw),
      ny: clamp01(y / vh),
      scrollX: options.window.scrollX || 0,
      scrollY: options.window.scrollY || 0,
    };
  }

  function clickListener(raw: Event): void {
    const event = raw as MouseEvent;
    const path = event.composedPath();
    const element = findInteractionTarget(path, event.target);
    if (!element || isIgnoredTarget(event.target, path)) return;

    const { vw, vh } = viewportSize();
    const target = eventTarget(element, findCss, isSensitiveTarget(element, path), vw, vh);
    const coords = coordinates(event.clientX, event.clientY);
    if (event.button === 0) options.onClick?.(coords);
    const base = makeEvent('click', {
      coords,
      ...(target ? { target } : {}),
    });
    const selector = target?.cssSelector;
    if (!selector || !options.requestSourceHint) {
      queue(base);
      return;
    }
    queue(base);
    const capture = options.requestSourceHint(selector).then(
      (sourceHint) => {
        if (!sourceHint) return;
        const existing = pending.find((event) => event.id === base.id);
        if (existing && !flushing) existing.sourceHint = sourceHint;
        else queue({ ...base, sourceHint });
      },
      () => undefined,
    );
    pendingCaptures.add(capture);
    void capture.finally(() => pendingCaptures.delete(capture));
  }

  function commitInput(element: Element): void {
    const timer = inputTimers.get(element);
    if (timer !== undefined) options.window.clearTimeout(timer);
    inputTimers.delete(element);
    const event = pendingInputs.get(element);
    if (!event) return;
    pendingInputs.delete(element);
    queue(event);
  }

  function inputListener(raw: Event): void {
    const event = raw as InputEvent;
    const path = event.composedPath();
    const element = asElement(path[0] ?? event.target);
    if (!element || isIgnoredTarget(event.target, path)) return;
    const field = element as HTMLElement & SensitiveFieldLike;
    const sensitive = isSensitiveTarget(element, path);
    const value = sensitive
      ? REDACTED_INPUT
      : field.value ?? (field.isContentEditable ? field.textContent ?? '' : '');
    const rect = element.getBoundingClientRect();
    const { vw, vh } = viewportSize();
    const coords = coordinates(rect.x + rect.width / 2, rect.y + rect.height / 2);
    pendingInputs.set(element, makeEvent('input', {
      value,
      coords,
      target: eventTarget(element, findCss, sensitive, vw, vh),
    }));
    const previous = inputTimers.get(element);
    if (previous !== undefined) options.window.clearTimeout(previous);
    inputTimers.set(element, options.window.setTimeout(() => commitInput(element), 300));
  }

  let lastUrl = options.initialNavigation ? '' : options.window.location.href;
  function navigationListener(): void {
    const url = new URL(options.window.location.href);
    if (url.href === lastUrl) return;
    lastUrl = url.href;
    url.username = '';
    url.password = '';
    url.search = '';
    queue(makeEvent('navigation', { value: url.href }));
  }

  function pageHideListener(): void {
    for (const field of [...pendingInputs.keys()]) commitInput(field);
    void flush(false).catch(() => undefined);
  }

  return {
    start() {
      if (started) return;
      started = true;
      options.document.addEventListener('click', clickListener, true);
      options.document.addEventListener('input', inputListener, true);
      options.window.addEventListener('popstate', navigationListener);
      options.window.addEventListener('hashchange', navigationListener);
      options.window.addEventListener('pagehide', pageHideListener, true);
      const navigation = (options.window as Window & { navigation?: EventTarget }).navigation;
      navigation?.addEventListener('currententrychange', navigationListener);
      if (!lastUrl) navigationListener();
    },

    async stop() {
      if (started) {
        started = false;
        options.document.removeEventListener('click', clickListener, true);
        options.document.removeEventListener('input', inputListener, true);
        options.window.removeEventListener('popstate', navigationListener);
        options.window.removeEventListener('hashchange', navigationListener);
        options.window.removeEventListener('pagehide', pageHideListener, true);
        const navigation = (options.window as Window & { navigation?: EventTarget }).navigation;
        navigation?.removeEventListener('currententrychange', navigationListener);
      }
      if (flushTimer !== undefined) {
        options.window.clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      for (const element of [...pendingInputs.keys()]) commitInput(element);
      await flush();
    },

    flush,

    recordManualMark(value, coords, screenshotId, at) {
      const event = makeEvent('manual_mark', {
        ...(value ? { value } : {}),
        ...(coords ? { coords } : {}),
        ...(screenshotId ? { screenshotId } : {}),
      });
      queue(at === undefined ? event : { ...event, timestampMs: at });
    },

    recordAnnotation(coords, screenshotId, at, target) {
      const event = makeEvent('annotation_draw', {
        coords,
        ...(target ? { target } : {}),
        ...(screenshotId ? { screenshotId } : {}),
      });
      queue(at === undefined ? event : { ...event, timestampMs: at });
    },

    recordProbe(event) {
      if (!started) return;
      queue(CapturedEventSchema.parse({ ...event, id: makeId(), sessionId: options.sessionId }));
    },
  };
}

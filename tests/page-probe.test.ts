import { describe, expect, it, vi } from 'vitest';
import { createPageProbe, type PageProbeWindowLike, type ProbeRuntimeEvent } from '../src/probe/page-probe';
import { normalizeProbeMessage } from '../src/probe/event-normalizer';

const nonce = '0190a5e6-0000-7000-8000-000000000001';

interface FakeXhr {
  status: number;
  responseURL: string;
  listeners: Map<string, Set<(event: ProbeRuntimeEvent) => void>>;
  addEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void): void;
  removeEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void): void;
  dispatch(type: string): void;
}

function createHarness() {
  const sent: unknown[] = [];
  const listeners = new Map<string, Set<(event: ProbeRuntimeEvent) => void>>();
  const calls: unknown[][] = [];
  let now = 1125;
  let fetchStatus = 500;
  const consoleError = vi.fn((...args: unknown[]) => calls.push(args));
  const onerror = vi.fn();
  const fetch = vi.fn(async (input: unknown) => ({ status: fetchStatus, url: String(input) }));
  const open = vi.fn(function (this: FakeXhr, _method: unknown, url: unknown) {
    this.responseURL = String(url);
    return 'opened';
  });
  const send = vi.fn(function (this: FakeXhr, body?: unknown) {
    calls.push(['send', body]);
    this.dispatch('loadend');
    return 'sent';
  });
  const xhrPrototype = { open, send };
  const windowLike = {
    location: { href: 'https://app.test/page' },
    console: { error: consoleError },
    fetch,
    XMLHttpRequest: { prototype: xhrPrototype },
    onerror,
    addEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void) {
      const entries = listeners.get(type) ?? new Set();
      entries.add(listener);
      listeners.set(type, entries);
    },
    removeEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void) {
      listeners.get(type)?.delete(listener);
    },
    postMessage(message: unknown) {
      sent.push(message);
    },
  } as unknown as PageProbeWindowLike;

  function makeXhr(status = 400, url = 'https://api.test/api/items?token=private'): FakeXhr {
    const xhr: FakeXhr = {
      status,
      responseURL: url,
      listeners: new Map(),
      addEventListener(type, listener) {
        const entries = this.listeners.get(type) ?? new Set();
        entries.add(listener);
        this.listeners.set(type, entries);
      },
      removeEventListener(type, listener) {
        this.listeners.get(type)?.delete(listener);
      },
      dispatch(type) {
        for (const listener of this.listeners.get(type) ?? []) listener({});
      },
    };
    return xhr;
  }

  return {
    windowLike,
    sent,
    listeners,
    calls,
    onerror,
    consoleError,
    fetch,
    open,
    send,
    makeXhr,
    now: () => now,
    setNow(value: number) {
      now = value;
    },
    setFetchStatus(value: number) {
      fetchStatus = value;
    },
  };
}

describe('MAIN world page probe lifecycle', () => {
  it('captures console.error and unhandledrejection with recording-relative timestamps', () => {
    const h = createHarness();
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });

    h.windowLike.console.error('render failed', new Error('component error'));
    h.listeners.get('unhandledrejection')?.values().next().value?.({ reason: new Error('async failed') });

    expect(h.consoleError).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]).toMatchObject({
      marker: 'wl/page-probe/v1',
      nonce,
      kind: 'console_error',
      occurredAt: 1125,
      timestampMs: 125,
      errorDetail: { message: 'render failed component error', stack: expect.stringContaining('Error: component error') },
    });
    expect(normalizeProbeMessage(h.sent[0], 1000)).toMatchObject({ kind: 'console_error', timestampMs: 125 });
    expect(normalizeProbeMessage(h.sent[1], 1000)).toMatchObject({
      kind: 'console_error',
      errorDetail: { message: 'async failed' },
    });
    probe.detach();
  });

  it('observes window error events without replacing the page onerror handler', () => {
    const h = createHarness();
    const originalHandler = h.windowLike.onerror;
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    h.listeners.get('error')?.values().next().value?.({
      message: 'script failed',
      filename: 'https://app.test/assets/app.js',
      lineno: 9,
      colno: 4,
      error: new Error('script failed'),
    });

    expect(h.sent[0]).toMatchObject({ kind: 'console_error', errorDetail: { message: 'script failed' } });
    expect(h.windowLike.onerror).toBe(originalHandler);
    probe.detach();
  });

  it('records failed fetch metadata without changing the response or exposing query strings', async () => {
    const h = createHarness();
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    const response = await h.windowLike.fetch('https://user:password@api.test/api/items?token=private#fragment');

    expect(response).toMatchObject({ status: 500 });
    expect(h.sent[0]).toMatchObject({
      kind: 'network_error',
      errorDetail: { requestUrl: 'https://api.test/api/items', httpStatus: 500 },
    });
    expect(JSON.stringify(h.sent[0])).not.toContain('private');
    probe.detach();
  });

  it('ignores successful fetch and XHR responses', async () => {
    const h = createHarness();
    h.setFetchStatus(200);
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    await h.windowLike.fetch('/api/ok');
    const xhr = h.makeXhr(204, 'https://api.test/api/ok');
    h.windowLike.XMLHttpRequest.prototype.open.call(xhr, 'GET', xhr.responseURL);
    h.windowLike.XMLHttpRequest.prototype.send.call(xhr);
    expect(h.sent).toEqual([]);
    probe.detach();
  });

  it('preserves rejected fetch promises and records failed XHR status without request bodies', async () => {
    const h = createHarness();
    h.fetch.mockRejectedValueOnce(new Error('offline'));
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    await expect(h.windowLike.fetch('/api/fails')).rejects.toThrow('offline');

    const xhr = h.makeXhr();
    expect(h.windowLike.XMLHttpRequest.prototype.open.call(xhr, 'POST', xhr.responseURL)).toBe('opened');
    expect(h.windowLike.XMLHttpRequest.prototype.send.call(xhr, 'sensitive-body')).toBe('sent');
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      kind: 'network_error',
      errorDetail: { requestUrl: 'https://api.test/api/items', httpStatus: 400 },
    });
    expect(JSON.stringify(h.sent[0])).not.toContain('sensitive-body');
    probe.detach();
  });

  it('restores native console, fetch and XHR functions and removes listeners on detach', () => {
    const h = createHarness();
    const originals = {
      error: h.windowLike.console.error,
      fetch: h.windowLike.fetch,
      open: h.windowLike.XMLHttpRequest.prototype.open,
      send: h.windowLike.XMLHttpRequest.prototype.send,
    };
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    probe.detach();

    expect(h.windowLike.console.error).toBe(originals.error);
    expect(h.windowLike.fetch).toBe(originals.fetch);
    expect(h.windowLike.XMLHttpRequest.prototype.open).toBe(originals.open);
    expect(h.windowLike.XMLHttpRequest.prototype.send).toBe(originals.send);
    expect([...h.listeners.values()].every((entries) => entries.size === 0)).toBe(true);
  });

  it('keeps the time of the observation when asynchronous enrichment finishes later', async () => {
    const h = createHarness();
    let resolveHint!: () => void;
    const hint = new Promise<undefined>((resolve) => { resolveHint = () => resolve(undefined); });
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce, getSourceHint: () => hint });
    h.windowLike.console.error('failure');
    expect(h.sent).toHaveLength(0);
    h.setNow(1300);
    resolveHint();
    await hint;
    expect(h.sent[0]).toMatchObject({ occurredAt: 1125 });
    probe.detach();
  });

  it('preserves the page result when inspecting an argument or response throws', async () => {
    const h = createHarness();
    const unreadable = { get message(): string { throw new Error('inaccessible'); } };
    const response = { get status(): number { throw new Error('inaccessible'); }, url: '/api/items' };
    h.fetch.mockResolvedValueOnce(response);
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    expect(h.windowLike.console.error(unreadable)).toBe(1);
    await expect(h.windowLike.fetch('/api/items')).resolves.toBe(response);
    probe.detach();
  });

  it('leaves replacement functions installed by the page during recording', () => {
    const h = createHarness();
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    const replacement = vi.fn();
    h.windowLike.console.error = replacement;
    h.windowLike.fetch = replacement;
    h.windowLike.XMLHttpRequest.prototype.send = replacement;
    probe.detach();
    expect(h.windowLike.console.error).toBe(replacement);
    expect(h.windowLike.fetch).toBe(replacement);
    expect(h.windowLike.XMLHttpRequest.prototype.send).toBe(replacement);
  });

  it('leaves an otherwise inaccessible page-owned promise untouched', () => {
    const h = createHarness();
    const response = Promise.resolve({ status: 200, url: '/api/items' });
    const getThen = vi.fn(() => { throw new Error('private getter'); });
    Object.defineProperty(response, 'then', { get: getThen });
    h.windowLike.fetch = () => response;
    const probe = createPageProbe({ window: h.windowLike, startedAt: 1000, now: h.now, nonce });
    const result = h.windowLike.fetch('/api/items') as Promise<unknown>;
    expect(result).toBe(response);
    expect(getThen).not.toHaveBeenCalled();
    probe.detach();
  });
});

describe('probe event normalization', () => {
  it('rejects messages without the probe marker or a valid error detail', () => {
    expect(normalizeProbeMessage({ kind: 'network_error', occurredAt: 1200 }, 1000)).toBeUndefined();
    expect(normalizeProbeMessage({
      marker: 'wl/page-probe/v1',
      nonce,
      kind: 'network_error',
      occurredAt: 1200,
      errorDetail: { message: '' },
    }, 1000)).toBeUndefined();
  });
});

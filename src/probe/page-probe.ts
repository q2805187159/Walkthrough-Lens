import { PageProbeMessageSchema } from '../shared/protocol';
import type { ErrorDetail, SourceHint } from '../types/schema';

export interface ProbeRuntimeEvent {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
  reason?: unknown;
}

export interface ProbeResponseLike {
  status: number;
  url?: string;
}

export interface ProbeXhrLike {
  status: number;
  responseURL: string;
  addEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void): void;
  removeEventListener(type: string, listener: (event: ProbeRuntimeEvent) => void): void;
}

type ProbeFunction = (this: unknown, ...args: unknown[]) => unknown;
type ProbeXhrFunction = (this: ProbeXhrLike, ...args: unknown[]) => unknown;
type ProbeListener = (event: ProbeRuntimeEvent) => void;

export interface PageProbeWindowLike {
  location: { href: string };
  console: { error: ProbeFunction };
  fetch: ProbeFunction;
  XMLHttpRequest: {
    prototype: {
      open: ProbeXhrFunction;
      send: ProbeXhrFunction;
    };
  };
  onerror: unknown;
  addEventListener(type: string, listener: ProbeListener): void;
  removeEventListener(type: string, listener: ProbeListener): void;
  postMessage(message: unknown, targetOrigin?: string): void;
}

export interface PageProbeOptions {
  window: PageProbeWindowLike;
  startedAt: number;
  nonce: string;
  now(): number;
  getSourceHint?(stack?: string): SourceHint | undefined | Promise<SourceHint | undefined>;
}

export interface PageProbe {
  detach(): void;
}

function errorMessage(value: unknown): { message: string; stack?: string } {
  if (value instanceof Error) return { message: value.message || value.name, stack: value.stack };
  if (typeof value === 'object' && value !== null) {
    const message = Object.getOwnPropertyDescriptor(value, 'message')?.value;
    const stack = Object.getOwnPropertyDescriptor(value, 'stack')?.value;
    return {
      message: typeof message === 'string' ? message : '[Object]',
      ...(typeof stack === 'string' ? { stack } : {}),
    };
  }
  return { message: typeof value === 'function' ? '[Function]' : String(value) };
}

function sanitizeRequestUrl(value: unknown, baseUrl: string): string | undefined {
  if (typeof value !== 'string' && !(value instanceof URL)) return undefined;
  try {
    const url = new URL(String(value), baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

function errorDetail(value: unknown, extra: Partial<ErrorDetail> = {}): ErrorDetail {
  const error = errorMessage(value);
  return {
    message: error.message || 'Page error',
    ...(error.stack ? { stack: error.stack } : {}),
    ...extra,
  };
}

function observe(callback: () => void): void {
  try {
    callback();
  } catch {
    // Diagnostics must not change the behavior of the page's original call.
  }
}

export function createPageProbe(options: PageProbeOptions): PageProbe {
  const win = options.window;
  const pageConsole = win.console;
  const xhrPrototype = win.XMLHttpRequest.prototype;
  const originalConsoleError = pageConsole.error;
  const originalFetch = win.fetch;
  const originalOpen = xhrPrototype.open;
  const originalSend = xhrPrototype.send;
  const xhrUrls = new WeakMap<ProbeXhrLike, string>();
  const pendingXhrs = new Map<ProbeXhrLike, ProbeListener>();
  let detached = false;

  function emit(kind: 'console_error' | 'network_error', detail: ErrorDetail): void {
    if (detached) return;
    const occurredAt = Math.max(options.startedAt, Math.floor(options.now()));
    const errorDetail = {
      ...detail,
      message: detail.message.slice(0, 2_048) || 'Page error',
      stack: detail.stack?.slice(0, 8_192),
      requestUrl: detail.requestUrl?.slice(0, 2_048),
    };
    const post = (sourceHint?: SourceHint): void => {
      if (detached) return;
      observe(() => {
        const message = PageProbeMessageSchema.safeParse({
          marker: 'wl/page-probe/v1',
          nonce: options.nonce,
          kind,
          occurredAt,
          timestampMs: occurredAt - options.startedAt,
          errorDetail,
          ...(sourceHint ? { sourceHint } : {}),
        });
        if (message.success) win.postMessage(message.data, new URL(win.location.href).origin);
      });
    };

    try {
      const sourceHint = options.getSourceHint?.(errorDetail.stack);
      if (sourceHint && typeof sourceHint === 'object' && 'then' in sourceHint) {
        void Promise.resolve(sourceHint).then(post, () => post());
        return;
      }
      post(sourceHint);
    } catch {
      post();
    }
  }

  const consoleError: ProbeFunction = function (...args) {
    const result = Reflect.apply(originalConsoleError, this, args);
    observe(() => {
      const errors = args.slice(0, 10).map(errorMessage);
      emit('console_error', errorDetail(errors.map((error) => error.message).join(' '), {
        stack: errors.find((error) => error.stack)?.stack ?? new Error().stack,
      }));
    });
    return result;
  };

  const fetch: ProbeFunction = function (...args) {
    const response = Reflect.apply(originalFetch, this, args);
    try {
      if (
        detached || !(response instanceof Promise) ||
        Object.getPrototypeOf(response) !== Promise.prototype || Object.hasOwn(response, 'then')
      ) return response;
      // Forward rejection through the promise returned to the page so unhandledrejection keeps working.
      return response.then((result: ProbeResponseLike) => {
        observe(() => {
          const status = result.status;
          if (status >= 400) {
            const requestUrl = sanitizeRequestUrl(result.url || args[0], win.location.href);
            emit('network_error', errorDetail(`HTTP ${status}`, { requestUrl, httpStatus: status }));
          }
        });
        return result;
      });
    } catch {
      return response;
    }
  };

  const open: ProbeXhrFunction = function (...args) {
    const result = Reflect.apply(originalOpen, this, args);
    observe(() => {
      const url = sanitizeRequestUrl(args[1], win.location.href);
      if (url) xhrUrls.set(this, url);
      else xhrUrls.delete(this);
    });
    return result;
  };

  const send: ProbeXhrFunction = function (...args) {
    if (detached || pendingXhrs.has(this)) return Reflect.apply(originalSend, this, args);
    const listener: ProbeListener = () => {
      pendingXhrs.delete(this);
      observe(() => {
        this.removeEventListener('loadend', listener);
        const status = this.status;
        if (status < 400) return;
        const requestUrl = sanitizeRequestUrl(this.responseURL || xhrUrls.get(this), win.location.href);
        emit('network_error', errorDetail(`HTTP ${status}`, { requestUrl, httpStatus: status }));
      });
    };
    observe(() => {
      this.addEventListener('loadend', listener);
      pendingXhrs.set(this, listener);
    });
    try {
      return Reflect.apply(originalSend, this, args);
    } catch (error) {
      pendingXhrs.delete(this);
      observe(() => this.removeEventListener('loadend', listener));
      throw error;
    }
  };

  const onError: ProbeListener = (event) => {
    observe(() => {
      const error = errorMessage(event.error);
      const stack = error.stack ??
        (event.filename ? `${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}` : undefined);
      if (event.message || event.error) emit('console_error', errorDetail(event.message || error.message, { stack }));
    });
  };
  const onUnhandledRejection: ProbeListener = (event) => {
    observe(() => emit('console_error', errorDetail(event.reason)));
  };
  observe(() => { pageConsole.error = consoleError; });
  observe(() => { win.fetch = fetch; });
  observe(() => { xhrPrototype.open = open; });
  observe(() => { xhrPrototype.send = send; });
  observe(() => win.addEventListener('error', onError));
  observe(() => win.addEventListener('unhandledrejection', onUnhandledRejection));

  return {
    detach() {
      if (detached) return;
      detached = true;
      observe(() => { if (pageConsole.error === consoleError) pageConsole.error = originalConsoleError; });
      observe(() => { if (win.fetch === fetch) win.fetch = originalFetch; });
      observe(() => { if (xhrPrototype.open === open) xhrPrototype.open = originalOpen; });
      observe(() => { if (xhrPrototype.send === send) xhrPrototype.send = originalSend; });
      observe(() => win.removeEventListener('error', onError));
      observe(() => win.removeEventListener('unhandledrejection', onUnhandledRejection));
      for (const [xhr, listener] of pendingXhrs) {
        observe(() => xhr.removeEventListener('loadend', listener));
      }
      pendingXhrs.clear();
    },
  };
}

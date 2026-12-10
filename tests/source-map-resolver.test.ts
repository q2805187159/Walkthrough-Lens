import { describe, expect, it, vi } from 'vitest';
import { createSourceMapResolver, readSourceMapResponse } from '../src/probe/source-map-resolver';

function response(text: string, ok = true) {
  return { ok, status: ok ? 200 : 404, text: async () => text };
}

describe('same-origin Source Map resolver', () => {
  it('loads and caches the map declared by the matching script', async () => {
    const fetchText = vi.fn(async (url: string) =>
      url.endsWith('.map')
        ? response(JSON.stringify({ version: 3, sourceRoot: '../src', sources: ['Checkout.tsx'], names: [], mappings: 'AAAA' }))
        : response('(()=>{})();\n//# sourceMappingURL=app.js.map'),
    );
    const resolve = createSourceMapResolver({
      pageUrl: 'http://localhost:5173/checkout',
      isLoadedScript: () => true,
      fetchText,
    });
    const stack = 'at Checkout (http://localhost:5173/assets/app.js:1:1)';

    await expect(resolve(stack)).resolves.toEqual({
      filePath: '../src/Checkout.tsx',
      line: 1,
      column: 0,
    });
    await expect(resolve(stack)).resolves.toMatchObject({ filePath: '../src/Checkout.tsx' });
    expect(fetchText).toHaveBeenCalledTimes(2);
  });

  it('does not fetch cross-origin scripts or accept malformed map data', async () => {
    const fetchText = vi.fn(async () => response('not a source map'));
    const resolve = createSourceMapResolver({ pageUrl: 'https://app.test/', isLoadedScript: () => true, fetchText });

    await expect(resolve('at App (https://cdn.test/app.js:1:1)')).resolves.toBeUndefined();
    await expect(resolve('at App (https://app.test/app.js:1:1)')).resolves.toBeUndefined();
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it('supports inline base64 Source Maps', async () => {
    const json = JSON.stringify({ version: 3, sources: ['src/main.ts'], names: [], mappings: 'AAAA' });
    const encoded = btoa(json);
    const fetchText = vi.fn(async () => response(`//# sourceMappingURL=data:application/json;base64,${encoded}`));
    const resolve = createSourceMapResolver({ pageUrl: 'https://app.test/', isLoadedScript: () => true, fetchText });

    await expect(resolve('at App (https://app.test/app.js:1:1)')).resolves.toEqual({
      filePath: 'src/main.ts',
      line: 1,
      column: 0,
    });
  });

  it('fetches only loaded same-origin scripts and skips React instrumentation frames', async () => {
    const map = JSON.stringify({ version: 3, sources: ['src/Checkout.tsx'], mappings: 'AAAA' });
    const fetchText = vi.fn(async (url: string) =>
      url.endsWith('.map') ? response(map) : response('//# sourceMappingURL=checkout.js.map'),
    );
    const resolve = createSourceMapResolver({
      pageUrl: 'https://app.test/',
      isLoadedScript: (url: string) => url === 'https://app.test/checkout.js',
      fetchText,
    });

    await expect(resolve('at Action (https://app.test/api/items:1:1)')).resolves.toBeUndefined();
    expect(fetchText).not.toHaveBeenCalled();
    const stack = [
      'Error: react-stack-top-frame',
      '    at exports.jsxDEV (https://app.test/react.js:1:1)',
      '    at Unmapped (https://cdn.test/external.js:1:1)',
      '    at Checkout (https://app.test/checkout.js:1:1)',
      '    at react_stack_bottom_frame (https://app.test/react.js:1:1)',
    ].join('\n');
    await expect(resolve(stack)).resolves.toMatchObject({ filePath: 'src/Checkout.tsx' });
    expect(fetchText.mock.calls.map(([url]) => url)).toEqual([
      'https://app.test/checkout.js', 'https://app.test/checkout.js.map',
    ]);
  });

  it('uses anonymous fetches, rejects redirects and ignores non-map destinations', async () => {
    const fetchText = vi.fn(async (_url: string, _init: RequestInit, _maxBytes: number) =>
      response('//# sourceMappingURL=/api/profile'),
    );
    const resolve = createSourceMapResolver({
      pageUrl: 'https://app.test/',
      isLoadedScript: () => true,
      fetchText,
    });

    await expect(resolve('at Checkout (https://app.test/checkout.js:1:1)')).resolves.toBeUndefined();
    expect(fetchText).toHaveBeenCalledExactlyOnceWith('https://app.test/checkout.js', expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    }), expect.any(Number));
  });

  it('cancels reading a response body that grows past its byte budget', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('几件'));
      },
      cancel,
    });
    const result = await readSourceMapResponse(new Response(body), 5);
    await expect(result.text()).resolves.toBe('');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels pending lookups when recording stops', async () => {
    const recording = new AbortController();
    const fetchText = vi.fn(async (_url: string, init: RequestInit) => {
      recording.abort();
      expect(init.signal?.aborted).toBe(true);
      return response('//# sourceMappingURL=checkout.js.map');
    });
    const resolve = createSourceMapResolver({
      pageUrl: 'https://app.test/',
      isLoadedScript: () => true,
      signal: recording.signal,
      fetchText,
    });
    await expect(resolve('at App (https://app.test/checkout.js:1:1)')).resolves.toBeUndefined();
    await expect(resolve('at App (https://app.test/other.js:1:1)')).resolves.toBeUndefined();
    expect(fetchText).toHaveBeenCalledOnce();
  });
});

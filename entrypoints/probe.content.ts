import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  PageProbeControlSchema,
  PageProbeSourceRequestSchema,
  PageProbeSourceResponseSchema,
} from '../src/shared/protocol';
import { getFrameworkSourceHint, type ResolveSourceStack } from '../src/probe/framework-source';
import { createPageProbe, type PageProbe, type PageProbeWindowLike } from '../src/probe/page-probe';
import { createSourceMapResolver, readSourceMapResponse } from '../src/probe/source-map-resolver';
import type { SourceHint } from '../src/types/schema';

/** L4 Page Probe（MAIN world），录制期间读取组件源码线索与页面错误元数据。 */
export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    let active: {
      nonce: string;
      probe: PageProbe;
      abort: AbortController;
      resolveSourceMap: ResolveSourceStack;
    } | undefined;
    const origin = window.location.origin;
    const originalFetch = window.fetch.bind(window);
    const post = window.postMessage.bind(window);
    const getResourceEntries = performance.getEntriesByName.bind(performance);

    function detach() {
      const recording = active;
      active = undefined;
      recording?.abort.abort();
      recording?.probe.detach();
    }

    const listener = (event: MessageEvent<unknown>) => {
      // A page script can observe messages in its own window. The nonce scopes the
      // recording, and page data stays untrusted on both sides of this bridge.
      if (!event.isTrusted || event.source !== window || event.origin !== origin) return;

      const control = PageProbeControlSchema.safeParse(event.data);
      if (control.success) {
        const { nonce } = control.data;
        if (control.data.type === 'detach') {
          if (active?.nonce === nonce) detach();
        } else if (!active) {
          const abort = new AbortController();
          const resolveSourceMap = createSourceMapResolver({
            pageUrl: window.location.href,
            signal: abort.signal,
            isLoadedScript: (url) => getResourceEntries(url, 'resource').some(
              (entry) => (entry as PerformanceResourceTiming).initiatorType === 'script',
            ),
            fetchText: async (url, init, maxBytes) => readSourceMapResponse(
              await originalFetch(url, init),
              maxBytes,
            ),
          });
          const probe = createPageProbe({
            window: window as unknown as PageProbeWindowLike,
            nonce,
            startedAt: control.data.startedAt,
            now: Date.now,
            getSourceHint: async (stack): Promise<SourceHint | undefined> => {
              if (!stack) return undefined;
              const frame = await resolveSourceMap(stack);
              return frame
                ? {
                    framework: 'unknown',
                    componentStack: [],
                    filePath: frame.filePath,
                    line: frame.line,
                    column: frame.column,
                    resolutionMethod: 'debugStack_sourcemap',
                  }
                : undefined;
            },
          });
          active = { nonce, probe, abort, resolveSourceMap };
        }
        return;
      }

      const request = PageProbeSourceRequestSchema.safeParse(event.data);
      const recording = active;
      if (
        !request.success || !recording ||
        request.data.nonce !== recording.nonce || request.data.cssSelector.length > 2_048
      ) return;
      void (async () => {
        let sourceHint: SourceHint;
        try {
          const target = document.querySelector(request.data.cssSelector);
          sourceHint = target
            ? await getFrameworkSourceHint(
                target as unknown as Parameters<typeof getFrameworkSourceHint>[0],
                recording.resolveSourceMap,
              )
            : { framework: 'unknown', componentStack: [], resolutionMethod: 'fallback_dom' };
        } catch {
          sourceHint = { framework: 'unknown', componentStack: [], resolutionMethod: 'fallback_dom' };
        }
        const response = PageProbeSourceResponseSchema.safeParse({
          marker: 'wl/page-probe/v1',
          type: 'source-hint-response',
          nonce: recording.nonce,
          requestId: request.data.requestId,
          sourceHint,
        });
        if (active === recording && response.success) post(response.data, origin);
      })();
    };

    window.addEventListener('message', listener);
    window.addEventListener('pagehide', (event) => {
      if (event.isTrusted) detach();
    });
  },
});

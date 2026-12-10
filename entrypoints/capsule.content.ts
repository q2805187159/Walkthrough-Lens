import { browser } from 'wxt/browser';
import { createShadowRootUi, type ShadowRootContentScriptUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  AnnotationCaptureRequestSchema,
  AnnotationCaptureResultSchema,
  CapsuleAudioLevelEventSchema,
  CapsuleCaptionEventSchema,
  CapsuleMarkToastEventSchema,
  CapsuleStateEventSchema,
  PageProbeControlSchema,
  PageProbeSourceResponseSchema,
  PageProbeMessageSchema,
  SetMicMutedSchema,
  makeEnvelope,
  parseEnvelope,
} from '../src/shared/protocol';
import { createEventCollector, type EventCollector } from '../src/probe/event-collector';
import { CAPSULE_CSS, mountCapsuleUi, type CapsuleUiController } from '../src/probe/capsule-ui';
import { normalizeProbeMessage } from '../src/probe/event-normalizer';
import { makeCaptureId } from '../src/probe/capture-id';
import { CountdownUpdateSchema, createPageCountdown } from '../src/probe/recordingCountdown';
import type { SourceHint } from '../src/types/schema';

/**
 * L3 Content Script（ISOLATED world）—— 悬浮胶囊宿主（RFC §5.3）。
 * Stage 2：响应 SW 的视口查询（pageContext.viewport 的真实来源）。
 * Stage 3：createShadowRootUi 悬浮胶囊（px 锁死、data-wl-ignore 标记）+ 事件采集。
 * 注意 matches 收窄到 http/https，chrome:// 等受保护页面不注入（R 5.5/上游 §8.4）。
 */
export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  world: 'ISOLATED',
  main(ctx) {
    const countdown = createPageCountdown(window);
    let activeSessionId: string | undefined;
    let collector: EventCollector | undefined;
    let ui: ShadowRootContentScriptUi<CapsuleUiController> | undefined;
    let controller: CapsuleUiController | undefined;
    let creatingCapsule: Promise<void> | undefined;
    let capsuleGeneration = 0;
    let documentActive = true;
    let probeNonce: string | undefined;
    let probeStartedAt = 0;
    const sourceRequests = new Map<string, { resolve(source: SourceHint | undefined): void; timer: number }>();

    function pageMessage(message: unknown): void {
      window.postMessage(message, window.location.origin === 'null' ? '*' : window.location.origin);
    }

    function detachProbe(): void {
      if (!probeNonce) return;
      pageMessage(PageProbeControlSchema.parse({ marker: 'wl/isolate/v1', type: 'detach', nonce: probeNonce }));
      probeNonce = undefined;
    }

    function cleanupSourceRequests(): void {
      for (const [requestId, request] of sourceRequests) {
        window.clearTimeout(request.timer);
        request.resolve(undefined);
        sourceRequests.delete(requestId);
      }
    }

    function removeCapsule(): void {
      capsuleGeneration += 1;
      detachProbe();
      cleanupSourceRequests();
      collector = undefined;
      controller = undefined;
      activeSessionId = undefined;
      ui?.remove();
      ui = undefined;
    }

    async function activateCapsule(payload: unknown, initialNavigation = false): Promise<void> {
      if (!documentActive) return;
      const parsed = CapsuleStateEventSchema.safeParse(payload);
      if (!parsed.success) return;
      const state = parsed.data;
      if (state.state !== 'recording' && state.state !== 'paused') {
        if (state.sessionId === activeSessionId) removeCapsule();
        return;
      }
      if (activeSessionId && activeSessionId !== state.sessionId) removeCapsule();
      activeSessionId = state.sessionId;
      const startedAt = state.startedAt ?? Date.now();

      if (controller) {
        controller.setState(state.state, state.durationMs);
        if (state.micMuted !== undefined) controller.setMicMuted(state.micMuted);
        return;
      }
      if (creatingCapsule) {
        await creatingCapsule.catch(() => undefined);
        if (activeSessionId === state.sessionId) {
          await activateCapsule(payload, initialNavigation);
        }
        return;
      }

      const nonce = makeCaptureId();
      const eventCollector = createEventCollector({
        sessionId: state.sessionId,
        startedAt,
        document,
        window,
        now: () => Date.now(),
        initialNavigation,
        requestSourceHint: (cssSelector) => new Promise((resolve) => {
          const requestId = makeCaptureId();
          const timer = window.setTimeout(() => {
            sourceRequests.delete(requestId);
            resolve(undefined);
          }, 1350);
          sourceRequests.set(requestId, { resolve, timer });
          pageMessage({ marker: 'wl/isolate/v1', type: 'source-hint-request', nonce, requestId, cssSelector });
        }),
        onClick: (coords) => controller?.showClickRipple(coords.x, coords.y),
        sendBatch: async (events) => {
          const acknowledgement = await browser.runtime.sendMessage(
            makeEnvelope('session/*', 'events-batch', { sessionId: state.sessionId, events }),
          );
          if (acknowledgement !== true) throw new Error('录制事件未确认');
        },
      });
      collector = eventCollector;
      probeNonce = nonce;
      probeStartedAt = startedAt;
      pageMessage(PageProbeControlSchema.parse({ marker: 'wl/isolate/v1', type: 'attach', nonce, startedAt }));

      const generation = capsuleGeneration;
      const creating = (async () => {
        const createdUi = await createShadowRootUi(ctx, {
          name: 'walkthrough-lens-capsule',
          anchor: document.documentElement,
          position: 'modal',
          zIndex: 2147483647,
          css: CAPSULE_CSS,
          onMount: (container, _shadow, shadowHost) => {
            shadowHost.setAttribute('data-walkthrough-ignore', 'true');
            shadowHost.style.setProperty('pointer-events', 'none', 'important');
            container.style.setProperty('pointer-events', 'none', 'important');
            return mountCapsuleUi(container, {
              sessionId: state.sessionId,
              startedAt,
              state: state.state,
              durationMs: state.durationMs,
              micMuted: state.micMuted,
              collector: eventCollector,
              sendCommand: (type, commandPayload) =>
                browser.runtime.sendMessage(makeEnvelope('wl/panel', type, commandPayload)),
              captureAnnotation: async (timestampMs) => {
                const request = AnnotationCaptureRequestSchema.parse({ sessionId: state.sessionId, timestampMs });
                const response: unknown = await browser.runtime.sendMessage(
                  makeEnvelope('wl/capsule', 'capture-annotation', request),
                );
                const result = AnnotationCaptureResultSchema.safeParse(response);
                return result.success ? result.data : undefined;
              },
            });
          },
          onRemove: (mounted) => mounted?.destroy(),
        });
        createdUi.shadowHost.setAttribute('data-walkthrough-ignore', 'true');
        if (generation !== capsuleGeneration || activeSessionId !== state.sessionId) {
          createdUi.remove();
          return;
        }
        createdUi.mount();
        ui = createdUi;
        controller = createdUi.mounted;
      })();
      creatingCapsule = creating;
      try {
        await creating;
      } catch {
        if (generation === capsuleGeneration) removeCapsule();
      } finally {
        if (creatingCapsule === creating) creatingCapsule = undefined;
      }
    }

    const sourceMessageListener = (event: MessageEvent<unknown>) => {
      if (!event.isTrusted || event.source !== window || event.origin !== window.location.origin || !probeNonce) return;
      const observation = PageProbeMessageSchema.safeParse(event.data);
      if (observation.success && observation.data.nonce === probeNonce && observation.data.occurredAt >= probeStartedAt) {
        const normalized = normalizeProbeMessage(observation.data, probeStartedAt);
        if (normalized) collector?.recordProbe(normalized);
        return;
      }
      const response = PageProbeSourceResponseSchema.safeParse(event.data);
      if (!response.success || response.data.nonce !== probeNonce) return;
      const pending = sourceRequests.get(response.data.requestId);
      if (!pending) return;
      window.clearTimeout(pending.timer);
      sourceRequests.delete(response.data.requestId);
      pending.resolve(response.data.sourceHint);
    };

    window.addEventListener('message', sourceMessageListener);

    const listener = (raw: unknown, sender: chrome.runtime.MessageSender, sendResponse: (v: unknown) => void) => {
      let env: ReturnType<typeof parseEnvelope>;
      try {
        env = parseEnvelope(raw);
      } catch {
        return undefined;
      }
      if (env.channel !== 'wl/capsule' || sender.id !== browser.runtime.id) return undefined;
      if (env.type === 'recording-countdown') {
        const beat = CountdownUpdateSchema.safeParse(env.payload);
        if (
          beat.success &&
          (sender.url === chrome.runtime.getURL('popup.html') ||
            sender.url === chrome.runtime.getURL('background.js'))
        ) {
          sendResponse(countdown.update(beat.data));
        }
        return undefined;
      }
      if (env.type === 'get-viewport') {
        sendResponse(
          makeEnvelope('wl/capsule', 'viewport', {
            width: window.innerWidth,
            height: window.innerHeight,
          }),
        );
        return true;
      }
      if (env.type === 'set-state') {
        void activateCapsule(env.payload);
        return undefined;
      }
      if (env.type === 'audio-level') {
        const level = CapsuleAudioLevelEventSchema.safeParse(env.payload);
        if (level.success && level.data.sessionId === activeSessionId) {
          controller?.setAudioLevel(level.data.level);
        }
        return undefined;
      }
      if (env.type === 'live-caption') {
        const caption = CapsuleCaptionEventSchema.safeParse(env.payload);
        if (sender.url === chrome.runtime.getURL('background.js') && caption.success &&
            caption.data.sessionId === activeSessionId) controller?.setCaption(caption.data.text);
        return undefined;
      }
      if (env.type === 'mic-muted') {
        const muted = SetMicMutedSchema.safeParse(env.payload);
        if (muted.success && muted.data.sessionId === activeSessionId) {
          controller?.setMicMuted(muted.data.muted);
        }
        return undefined;
      }
      if (env.type === 'mark-toast') {
        const toastEvent = CapsuleMarkToastEventSchema.safeParse(env.payload);
        if (
          sender.url === chrome.runtime.getURL('background.js') &&
          toastEvent.success &&
          toastEvent.data.sessionId === activeSessionId
        ) {
          controller?.showMarkToast(toastEvent.data.text);
        }
        return undefined;
      }
      return undefined;
    };
    browser.runtime.onMessage.addListener(listener);
    function requestStatus(): void {
      const generation = capsuleGeneration;
      void browser.runtime
        .sendMessage(makeEnvelope('wl/capsule', 'get-status', {}))
        .then((status: unknown) => {
          if (generation === capsuleGeneration && !activeSessionId) void activateCapsule(status, true);
        })
        .catch(() => undefined);
    }
    function handlePageHide(event: PageTransitionEvent): void {
      if (!event.isTrusted) return;
      documentActive = false;
      countdown.hide();
      removeCapsule();
    }
    function handlePageShow(event: PageTransitionEvent): void {
      if (!event.isTrusted || !event.persisted) return;
      documentActive = true;
      requestStatus();
    }
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    requestStatus();
    ctx.onInvalidated(() => {
      countdown.hide();
      browser.runtime.onMessage.removeListener(listener);
      window.removeEventListener('message', sourceMessageListener);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      removeCapsule();
    });
  },
});

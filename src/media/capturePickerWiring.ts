import { CapturePickerEnvelopeSchema } from '../shared/capturePickerProtocol';
import { EngineControlSchema, StopSessionSchema, makeEnvelope, type StartDisplayCapture } from '../shared/protocol';
import type { OffscreenWiring } from './offscreenWiring';

export function createCapturePickerWiring(
  engine: Pick<OffscreenWiring, 'onMessage' | 'status'>,
  ticket: StartDisplayCapture,
) {
  let started = false;
  let cancelled = false;

  function status() {
    const current = engine.status();
    if (cancelled) return { ...current, state: 'cancelled' as const };
    return current.state === 'idle'
      ? { ...current, state: 'preparing' as const, sessionId: ticket.sessionId }
      : current;
  }

  return {
    status,
    start(): Promise<unknown> | undefined {
      if (started || cancelled) return undefined;
      started = true;
      return engine.onMessage(makeEnvelope('wl/media', 'start-display-capture', ticket), true);
    },
    onMessage(raw: unknown, fromBackground: boolean): Promise<unknown> | undefined {
      if (!fromBackground) return undefined;
      const parsed = CapturePickerEnvelopeSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      const { payload, type } = parsed.data;
      const control = EngineControlSchema.safeParse(payload);
      if (!control.success || control.data.sessionId !== ticket.sessionId) return undefined;
      if (type === 'get-engine-status') return Promise.resolve(status());
      if (type === 'stop-session' && StopSessionSchema.safeParse(payload).data?.reason === 'cancel') {
        cancelled = true;
      }
      return engine.onMessage({ ...parsed.data, channel: 'wl/media' }, true);
    },
  };
}

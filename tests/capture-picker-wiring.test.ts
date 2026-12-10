import { describe, expect, it, vi } from 'vitest';
import { createCapturePickerWiring } from '../src/media/capturePickerWiring';
import { CAPTURE_PICKER_CHANNEL } from '../src/shared/capturePickerProtocol';
import { makeEnvelope } from '../src/shared/protocol';

const sessionId = '0190a5e6-0000-7000-8000-000000000001';
const otherSession = '0190a5e6-0000-7000-8000-000000000002';

function harness() {
  const onMessage = vi.fn(() => Promise.resolve(true));
  const picker = createCapturePickerWiring({
    status: () => ({ state: 'idle', sessionId: null, durationMs: 0, micMuted: false }),
    onMessage,
  }, { sessionId, micDeviceId: 'chosen-mic' });
  return { picker, onMessage };
}

function control(type: string, id = sessionId) {
  return { ...makeEnvelope('wl/media', type, { sessionId: id }), channel: CAPTURE_PICKER_CHANNEL };
}

describe('capture picker assembly', () => {
  it('enters display acquisition synchronously in the first user gesture', () => {
    const { picker, onMessage } = harness();
    expect(picker.status().state).toBe('preparing');
    void picker.start();
    void picker.start();
    expect(onMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      channel: 'wl/media',
      type: 'start-display-capture',
      payload: { sessionId, micDeviceId: 'chosen-mic' },
    }), true);
  });

  it('rejects unrelated messages and controls for another session', async () => {
    const { picker, onMessage } = harness();
    expect(picker.onMessage(control('pause'), false)).toBeUndefined();
    expect(picker.onMessage(makeEnvelope('wl/media', 'pause', { sessionId }), true)).toBeUndefined();
    expect(picker.onMessage(control('pause', otherSession), true)).toBeUndefined();
    expect(picker.onMessage(control('start-display-capture'), true)).toBeUndefined();
    await expect(picker.onMessage(control('get-engine-status'), true)).resolves.toMatchObject({ state: 'preparing', sessionId });
    expect(onMessage).not.toHaveBeenCalled();
    await expect(picker.onMessage(control('pause'), true)).resolves.toBe(true);
  });

  it('disables an unused ticket when the user cancels from the launcher', async () => {
    const { picker, onMessage } = harness();
    const cancel = { ...control('stop-session'), payload: { sessionId, reason: 'cancel' } };
    await expect(picker.onMessage(cancel, true)).resolves.toBe(true);
    await picker.start();
    expect(picker.status().state).toBe('cancelled');
    expect(onMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'start-display-capture' }), true);
  });
});

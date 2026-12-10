import { z } from 'zod';
import { EnvelopeSchema, StartDisplayCaptureSchema } from './protocol';

export const CAPTURE_PICKER_PAGE = 'capture-picker.html';
export const CAPTURE_PICKER_CHANNEL = 'wl/capture-picker';
export const CAPTURE_PICKER_KEY = 'wl:capturePicker';
export const CAPTURE_PICKER_UNAVAILABLE = 'display-context-unavailable';
export const CAPTURE_PICKER_CANCELLED = 'display-selection-cancelled';
export const CapturePickerSessionSchema = StartDisplayCaptureSchema.extend({
  tabId: z.number().int().nonnegative().optional(),
});

export const CapturePickerEnvelopeSchema = EnvelopeSchema.extend({
  channel: z.literal(CAPTURE_PICKER_CHANNEL),
  type: z.enum(['get-engine-status', 'pause', 'resume', 'stop-session', 'set-mic-muted', 'capture-annotation']),
});

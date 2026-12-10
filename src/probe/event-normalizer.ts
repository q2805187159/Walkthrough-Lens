import { PageProbeMessageSchema } from '../shared/protocol';
import type { ErrorDetail, SourceHint } from '../types/schema';

export interface NormalizedProbeEvent {
  kind: 'console_error' | 'network_error';
  timestampMs: number;
  errorDetail: ErrorDetail;
  sourceHint?: SourceHint;
}

export function normalizeProbeMessage(
  raw: unknown,
  startedAt: number,
): NormalizedProbeEvent | undefined {
  const parsed = PageProbeMessageSchema.safeParse(raw);
  if (!parsed.success || !Number.isFinite(startedAt)) return undefined;
  const message = parsed.data;
  if (message.timestampMs !== message.occurredAt - startedAt) return undefined;
  return {
    kind: message.kind,
    timestampMs: message.timestampMs,
    errorDetail: message.errorDetail,
    ...(message.sourceHint ? { sourceHint: message.sourceHint } : {}),
  };
}

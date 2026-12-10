import { mapWallTimestampToMedia } from '../../src/media/keyframeExtractor';
import type { MediaChunkRecord } from '../../src/storage/db';
import type { CapturedEvent, TranscriptSegment, WalkthroughSession } from '../../src/types/schema';

type SessionClock = Pick<WalkthroughSession, 'startedAt' | 'durationMs' | 'pauses'>;
type ChunkClock = Pick<MediaChunkRecord, 'seq' | 'timestampMs'>;
type TimelineEntry = { kind: 'event'; timeMs: number; value: CapturedEvent } |
  { kind: 'transcript'; timeMs: number; value: TranscriptSegment };

export function buildTimelineEntries(
  events: CapturedEvent[],
  transcripts: TranscriptSegment[],
  session?: SessionClock,
  chunks: ChunkClock[] = [],
): TimelineEntry[] {
  return [
    ...events.map((value): TimelineEntry => ({
      kind: 'event', value,
      timeMs: session
        ? mapWallTimestampToMedia(value.timestampMs, chunks, session.startedAt, session.durationMs, session.pauses)
        : value.timestampMs,
    })),
    ...transcripts.map((value): TimelineEntry => ({ kind: 'transcript', value, timeMs: value.startMs })),
  ].sort((first, second) => first.timeMs - second.timeMs);
}

export function formatTimelineTime(timestampMs: number): string {
  const seconds = Math.floor(timestampMs / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

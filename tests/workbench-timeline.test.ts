import { describe, expect, it } from 'vitest';
import { buildTimelineEntries } from '../entrypoints/sidepanel/workbenchTimeline';
import type { CapturedEvent, TranscriptSegment } from '../src/types/schema';

describe('workbench timeline media clock', () => {
  it('aligns probe timestamps across paused recording without shifting transcripts', () => {
    const event: CapturedEvent = { id: 'click', sessionId: 'session', kind: 'click', timestampMs: 11_200 };
    const transcript: TranscriptSegment = { id: 'text', sessionId: 'session', provider: 'fixture', startMs: 7_000, endMs: 8_000, text: 'Description' };
    expect(buildTimelineEntries([event], [transcript], {
      startedAt: 1_000,
      durationMs: 12_000,
      pauses: [{ startMs: 2_000, endMs: 6_000 }],
    }, []).map(({ kind, timeMs }) => [kind, timeMs])).toEqual([['transcript', 7_000], ['event', 7_200]]);
  });
});

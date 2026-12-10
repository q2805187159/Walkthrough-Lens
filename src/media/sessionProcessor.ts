import {
  getSession,
  listEventsBySession,
  listMediaChunks,
  replaceAnalysisArtifacts,
  updateEventScreenshotLink,
  type ScreenshotRecord,
  type Storage,
} from '../storage/db';
import type { TranscriptSegment, WalkthroughSession } from '../types/schema';

export interface TranscriptionInput {
  session: WalkthroughSession;
  audio: Blob;
  track: 'mic' | 'av';
}

export interface KeyframeInput {
  session: WalkthroughSession;
  events: Awaited<ReturnType<typeof listEventsBySession>>;
  transcripts: TranscriptSegment[];
}

export interface SessionProcessingDeps {
  transcribe(input: TranscriptionInput): Promise<TranscriptSegment[]>;
  extractKeyframes(input: KeyframeInput): Promise<ScreenshotRecord[]>;
}

export interface SessionProcessingResult {
  transcripts: TranscriptSegment[];
  keyframes: ScreenshotRecord[];
  asrError?: string;
  asrWarning?: string;
}

const activeSessions = new Set<string>();

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/** 用户显式触发的会话后处理。失败不会清理或改写原始分片及上次成功结果。 */
export async function processSession(
  storage: Storage,
  sessionId: string,
  deps: SessionProcessingDeps,
  signal?: AbortSignal,
): Promise<SessionProcessingResult> {
  signal?.throwIfAborted();
  if (activeSessions.has(sessionId))
    throw new Error('[wl:processor] session is already processing');
  activeSessions.add(sessionId);
  try {
    const session = await getSession(storage, sessionId);
    if (session?.status !== 'ready')
      throw new Error('[wl:processor] session must be ready before processing');

    const micChunks = await listMediaChunks(storage, sessionId, 'mic');
    const track = micChunks.length > 0 ? 'mic' : 'av';
    const chunks =
      track === 'mic' ? micChunks : await listMediaChunks(storage, sessionId, 'av');
    if (chunks.length === 0)
      throw new Error(
        '[wl:processor] no audio or video chunks are available for transcription',
      );

    const audio = new Blob(
      chunks.map((chunk) => chunk.blob),
      {
        type: track === 'mic' ? 'audio/webm' : chunks[0]?.blob.type || 'video/webm',
      },
    );
    let transcripts: TranscriptSegment[] = [];
    let asrError: string | undefined;
    try {
      transcripts = await deps.transcribe({ session, audio, track });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      asrError = error instanceof Error ? error.message : String(error);
    }
    signal?.throwIfAborted();
    const events = await listEventsBySession(storage, sessionId);
    signal?.throwIfAborted();
    const keyframes = await deps.extractKeyframes({ session, events, transcripts });
    await replaceAnalysisArtifacts(storage, sessionId, transcripts, keyframes, signal);
    for (const frame of keyframes) {
      if (frame.eventId) {
        await updateEventScreenshotLink(storage, frame.eventId, frame.id).catch(() => undefined);
      }
    }
    return {
      transcripts,
      keyframes,
      ...(asrError ? { asrError, asrWarning: asrError } : {}),
    };
  } finally {
    activeSessions.delete(sessionId);
  }
}

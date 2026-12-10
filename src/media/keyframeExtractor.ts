import {
  getSession,
  listEventsBySession,
  listMediaChunks,
  createStorage,
  openWalkthroughDB,
  putReadySessionScreenshot,
  putScreenshot,
  updateEventScreenshotLink,
  type MediaChunkRecord,
  type ScreenshotRecord,
  type ScreenshotVisualAnchor,
  type Storage,
} from '../storage/db';
import type {
  CapturedEvent,
  RecordingPause,
  TranscriptSegment,
  WalkthroughSession,
} from '../types/schema';
import { mergeChunksToBlob } from './blobMerge';

const DEDUPE_WINDOW_MS = 1000;
const MAX_CLEAN_EDGE = 1600;
const MAX_COMPRESSED_EDGE = 1280;
const SCENE_SAMPLE_INTERVAL_MS = 1000;
const SCENE_CHANGE_THRESHOLD = 0.14;
const BLANK_FRAME_VARIANCE_THRESHOLD = 8;
const BLANK_FRAME_RETRY_OFFSET_MS = 450;
const DUPLICATE_FRAME_DIFF_THRESHOLD = 0.015;
const MEDIA_TIMESLICE_MS = 5000;
const PAUSE_GAP_TOLERANCE_MS = 1000;

export function keyframeBudgetForDuration(durationMs: number): number {
  if (durationMs <= 30_000) return 8;
  if (durationMs <= 180_000) return 16;
  return 24;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function toAnchorActionKind(
  kind: CapturedEvent['kind'],
): ScreenshotVisualAnchor['actionKind'] {
  switch (kind) {
    case 'click':
      return 'click';
    case 'input':
      return 'input';
    case 'navigation':
      return 'navigation';
    case 'manual_mark':
      return 'manual_mark';
    case 'annotation_draw':
      return 'annotation_draw';
    case 'console_error':
    case 'network_error':
      return 'error';
  }
}

export function extractVisualAnchor(
  event: CapturedEvent | undefined,
): ScreenshotVisualAnchor | undefined {
  if (!event?.coords) return undefined;
  const vw = Math.max(1, event.coords.viewportW);
  const vh = Math.max(1, event.coords.viewportH);
  const nx = event.coords.nx ?? clamp01(event.coords.x / vw);
  const ny = event.coords.ny ?? clamp01(event.coords.y / vh);
  const rawBox = event.target?.boundingBox;
  const box =
    rawBox?.norm ??
    (rawBox
      ? {
        x: clamp01(rawBox.x / vw),
        y: clamp01(rawBox.y / vh),
        w: clamp01(rawBox.width / vw),
        h: clamp01(rawBox.height / vh),
      }
      : undefined);
  const label = event.target?.textSnippet?.trim().slice(0, 40) || undefined;
  const actionKind = toAnchorActionKind(event.kind);
  return {
    nx,
    ny,
    ...(box ? { box } : {}),
    ...(label ? { label } : {}),
    ...(actionKind ? { actionKind } : {}),
  };
}

export function grayscaleVariance(pixels: ArrayLike<number>): number {
  const pixelCount = Math.floor(pixels.length / 4);
  if (pixelCount === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    sum += 0.299 * pixels[i]! + 0.587 * pixels[i + 1]! + 0.114 * pixels[i + 2]!;
  }
  const mean = sum / pixelCount;
  let varianceSum = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const lum = 0.299 * pixels[i]! + 0.587 * pixels[i + 1]! + 0.114 * pixels[i + 2]!;
    const delta = lum - mean;
    varianceSum += delta * delta;
  }
  return varianceSum / pixelCount;
}

export interface KeyframeSelectionInput {
  durationMs: number;
  mode: WalkthroughSession['mode'];
  events: CapturedEvent[];
  segments: Pick<TranscriptSegment, 'startMs' | 'endMs' | 'text'>[];
  sceneChangeTimestampsMs?: number[];
}

interface Candidate {
  timestampMs: number;
  priority: number;
}

export function selectKeyframeTimestamps(input: KeyframeSelectionInput): number[] {
  const candidates: Candidate[] = [];
  const { durationMs, events, segments } = input;

  for (const event of events) {
    const isManual = event.kind === 'manual_mark' || event.kind === 'annotation_draw';
    const isError = event.kind === 'console_error' || event.kind === 'network_error';
    if (isManual || isError) {
      candidates.push({ timestampMs: event.timestampMs, priority: isManual ? 0 : 1 });
      continue;
    }

    const isCoreInteraction =
      event.kind === 'click' ||
      event.kind === 'navigation' ||
      (event.kind === 'input' && (Boolean(event.value?.trim()) || Boolean(event.target)));
    if (isCoreInteraction) {
      candidates.push({ timestampMs: event.timestampMs, priority: 2 });
    }
  }

  for (const timestampMs of input.sceneChangeTimestampsMs ?? []) {
    candidates.push({ timestampMs, priority: 3 });
  }
  for (const segment of segments) {
    candidates.push({
      timestampMs: Math.round((segment.startMs + segment.endMs) / 2),
      priority: 4,
    });
  }

  const valid = candidates
    .filter(
      ({ timestampMs }) =>
        Number.isFinite(timestampMs) && timestampMs >= 0 && timestampMs <= durationMs,
    )
    .sort((a, b) => a.priority - b.priority || a.timestampMs - b.timestampMs);
  const deduplicated: Candidate[] = [];

  for (const candidate of valid) {
    const overlaps = deduplicated.some(
      (kept) => Math.abs(kept.timestampMs - candidate.timestampMs) < DEDUPE_WINDOW_MS,
    );
    if (!overlaps) deduplicated.push(candidate);
  }

  const required = deduplicated.filter(({ priority }) => priority === 0);
  const selected = [...required];
  const targetCount = Math.max(
    1,
    required.length,
    keyframeBudgetForDuration(durationMs),
  );
  for (const priority of [1, 2, 3, 4]) {
    const group = deduplicated.filter((item) => item.priority === priority);
    const slots = Math.min(group.length, targetCount - selected.length);
    if (slots === 1) selected.push(group[Math.floor(group.length / 2)]!);
    for (let index = 0; slots > 1 && index < slots; index += 1) {
      selected.push(
        group[Math.round((index * (group.length - 1)) / (slots - 1))]!,
      );
    }
  }
  return selected.map(({ timestampMs }) => timestampMs).sort((a, b) => a - b);
}

export function frameDifferenceRatio(
  previous: ArrayLike<number>,
  current: ArrayLike<number>,
  channelDelta = 32,
): number {
  if (previous.length !== current.length) return 1;
  const pixelCount = Math.floor(previous.length / 4);
  if (pixelCount === 0) return 0;
  let changedPixels = 0;

  for (let offset = 0; offset < pixelCount * 4; offset += 4) {
    if (
      Math.abs(previous[offset]! - current[offset]!) >= channelDelta ||
      Math.abs(previous[offset + 1]! - current[offset + 1]!) >= channelDelta ||
      Math.abs(previous[offset + 2]! - current[offset + 2]!) >= channelDelta
    ) {
      changedPixels += 1;
    }
  }
  return changedPixels / pixelCount;
}

export function isSceneChange(
  previous: ArrayLike<number>,
  current: ArrayLike<number>,
  threshold = SCENE_CHANGE_THRESHOLD,
): boolean {
  return frameDifferenceRatio(previous, current) >= threshold;
}

export function mapWallTimestampToMedia(
  wallTimestampMs: number,
  chunks: Pick<MediaChunkRecord, 'seq' | 'timestampMs'>[],
  recordingStartedAt: number,
  mediaDurationMs: number,
  pauses?: RecordingPause[],
): number {
  if (pauses) {
    const elapsedPauseMs = pauses.reduce(
      (total, { startMs, endMs }) =>
        total + Math.max(0, Math.min(wallTimestampMs, endMs) - startMs),
      0,
    );
    return Math.min(mediaDurationMs, Math.max(0, wallTimestampMs - elapsedPauseMs));
  }
  const sorted = [...chunks].sort((a, b) => a.seq - b.seq);
  let removedPauseMs = 0;
  const wallOffsetMs = Math.max(0, wallTimestampMs);

  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    const expectedIntervalMs = (current.seq - previous.seq) * MEDIA_TIMESLICE_MS;
    const actualIntervalMs = current.timestampMs - previous.timestampMs;
    const rawGapMs = actualIntervalMs - expectedIntervalMs;
    const gapMs = rawGapMs > PAUSE_GAP_TOLERANCE_MS ? rawGapMs : 0;
    if (gapMs === 0) continue;

    const pauseStartMs = Math.max(0, previous.timestampMs - recordingStartedAt);
    if (wallOffsetMs <= pauseStartMs) break;
    const elapsedPauseMs = Math.min(gapMs, wallOffsetMs - pauseStartMs);
    removedPauseMs += elapsedPauseMs;
    if (elapsedPauseMs < gapMs) break;
  }

  return Math.min(mediaDurationMs, Math.max(0, wallOffsetMs - removedPauseMs));
}

type CanvasSurface = HTMLCanvasElement | OffscreenCanvas;
type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface ExtractedFrameSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

export interface VideoFrameReader {
  durationMs: number;
  readAt(timestampMs: number): Promise<ExtractedFrameSource>;
  close(): void;
}

export interface KeyframeExtractionAdapters {
  signal?: AbortSignal;
  createReader?(blob: Blob, fallbackDurationMs: number): Promise<VideoFrameReader>;
  renderFrame?(
    frame: ExtractedFrameSource,
    timestampMs: number,
    frameNumber: number,
    events: CapturedEvent[],
    sessionId: string,
  ): Promise<ScreenshotRecord & { frameNumber: number }>;
}

function createCanvas(width: number, height: number): CanvasSurface {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('[wl:keyframe] Canvas 不可用');
}

function canvasContext(canvas: CanvasSurface): Canvas2D {
  const context = canvas.getContext('2d') as Canvas2D | null;
  if (!context) throw new Error('[wl:keyframe] 无法创建 2D Canvas 上下文');
  return context;
}

function canvasToBlob(
  canvas: CanvasSurface,
  type: string,
  quality?: number,
): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('[wl:keyframe] Canvas 图片编码失败')),
      type,
      quality,
    );
  });
}

function waitForVideoEvent(
  video: HTMLVideoElement,
  eventName: 'loadedmetadata' | 'loadeddata' | 'seeked',
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => finish(new Error('视频解码超时')), 10_000);
    const onSuccess = (): void => finish();
    const onError = (): void => finish(new Error(video.error?.message ?? '视频解码失败'));
    const onAbort = (): void => finish(signal?.reason ?? new DOMException('已停止抽帧', 'AbortError'));
    const finish = (error?: unknown): void => {
      window.clearTimeout(timeoutId);
      video.removeEventListener(eventName, onSuccess);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      if (error !== undefined) reject(error);
      else resolve();
    };
    video.addEventListener(eventName, onSuccess, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function createVideoFrameReader(
  blob: Blob,
  fallbackDurationMs: number,
  signal?: AbortSignal,
): Promise<VideoFrameReader> {
  signal?.throwIfAborted();
  if (typeof document === 'undefined')
    throw new Error('[wl:keyframe] 视频解码需要 Offscreen Document');
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  const metadata = waitForVideoEvent(video, 'loadedmetadata', signal);
  video.src = url;
  video.load();
  try {
    await metadata;
  } catch (error) {
    URL.revokeObjectURL(url);
    video.removeAttribute('src');
    video.load();
    throw error;
  }

  return {
    durationMs:
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration * 1000
        : fallbackDurationMs,
    async readAt(timestampMs) {
      signal?.throwIfAborted();
      const durationMs =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration * 1000
          : fallbackDurationMs;
      const safeTimestampMs = Math.min(
        Math.max(0, timestampMs),
        Math.max(0, durationMs - 20),
      );
      const seconds = safeTimestampMs / 1000;
      if (Math.abs(video.currentTime - seconds) > 0.001) {
        const seek = waitForVideoEvent(video, 'seeked', signal);
        video.currentTime = seconds;
        await seek;
      } else if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await waitForVideoEvent(video, 'loadeddata', signal);
      }
      if (!video.videoWidth || !video.videoHeight)
        throw new Error('[wl:keyframe] 视频没有可解码画面');
      return { source: video, width: video.videoWidth, height: video.videoHeight };
    },
    close() {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    },
  };
}

function hasCanvasSupport(): boolean {
  return typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined';
}

function sampleFramePixels(frame: ExtractedFrameSource): Uint8ClampedArray | null {
  if (!hasCanvasSupport()) return null;
  try {
    const sampleCanvas = createCanvas(96, 54);
    const context = canvasContext(sampleCanvas);
    context.drawImage(frame.source, 0, 0, sampleCanvas.width, sampleCanvas.height);
    return context.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height).data;
  } catch {
    return null;
  }
}

async function detectSceneChanges(reader: VideoFrameReader, signal?: AbortSignal): Promise<number[]> {
  if (!hasCanvasSupport()) return [];
  let previous: Uint8ClampedArray | undefined;
  const changes: number[] = [];
  let sampleCanvas: CanvasSurface;
  let context: Canvas2D;
  try {
    sampleCanvas = createCanvas(96, 54);
    context = canvasContext(sampleCanvas);
  } catch {
    return [];
  }
  for (
    let timestampMs = 0;
    timestampMs < reader.durationMs;
    timestampMs += SCENE_SAMPLE_INTERVAL_MS
  ) {
    signal?.throwIfAborted();
    const frame = await reader.readAt(timestampMs);
    signal?.throwIfAborted();
    let pixels: Uint8ClampedArray;
    try {
      context.drawImage(frame.source, 0, 0, sampleCanvas.width, sampleCanvas.height);
      pixels = context.getImageData(
        0,
        0,
        sampleCanvas.width,
        sampleCanvas.height,
      ).data;
    } catch {
      return [];
    }
    if (previous && isSceneChange(previous, pixels)) changes.push(timestampMs);
    previous = pixels;
  }
  return changes;
}

function eventPriority(kind: CapturedEvent['kind']): number {
  if (kind === 'manual_mark' || kind === 'annotation_draw') return 0;
  if (kind === 'console_error' || kind === 'network_error') return 1;
  if (kind === 'click' || kind === 'input' || kind === 'navigation') return 2;
  return 3;
}

function relatedEvents(events: CapturedEvent[], timestampMs: number): CapturedEvent[] {
  return events
    .filter((event) => Math.abs(event.timestampMs - timestampMs) <= DEDUPE_WINDOW_MS)
    .sort(
      (a, b) =>
        eventPriority(a.kind) - eventPriority(b.kind) ||
        Math.abs(a.timestampMs - timestampMs) - Math.abs(b.timestampMs - timestampMs),
    );
}

function pickPrimaryEvent(events: CapturedEvent[]): CapturedEvent | undefined {
  return events[0];
}

async function encodeScaledWebp(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxEdge: number,
  quality: number,
): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = createCanvas(width, height);
  const context = canvasContext(canvas);
  context.drawImage(source, 0, 0, width, height);
  return canvasToBlob(canvas, 'image/webp', quality);
}

async function renderScreenshot(
  frame: ExtractedFrameSource,
  timestampMs: number,
  frameNumber: number,
  events: CapturedEvent[],
  sessionId: string,
): Promise<ScreenshotRecord & { frameNumber: number }> {
  const originalCanvas = createCanvas(frame.width, frame.height);
  canvasContext(originalCanvas).drawImage(frame.source, 0, 0, frame.width, frame.height);
  const original = await canvasToBlob(originalCanvas, 'image/png');
  const cleanWebp = await encodeScaledWebp(
    frame.source,
    frame.width,
    frame.height,
    MAX_CLEAN_EDGE,
    0.86,
  );
  const compressed = await encodeScaledWebp(
    frame.source,
    frame.width,
    frame.height,
    MAX_COMPRESSED_EDGE,
    0.80,
  );
  const primaryEvent = pickPrimaryEvent(events);
  const visualAnchor = extractVisualAnchor(primaryEvent);

  return {
    id: crypto.randomUUID(),
    sessionId,
    timestampMs,
    original,
    cleanWebp,
    compressed,
    width: frame.width,
    height: frame.height,
    mimeType: 'image/png',
    frameNumber,
    generatedKeyframe: true,
    ...(primaryEvent ? { eventId: primaryEvent.id } : {}),
    ...(visualAnchor ? { visualAnchor } : {}),
  };
}

async function enrichExistingManualShot(
  storage: Storage,
  existingShot: ScreenshotRecord,
  event: CapturedEvent,
): Promise<void> {
  const visualAnchor = existingShot.visualAnchor ?? extractVisualAnchor(event);
  let cleanWebp = existingShot.cleanWebp;
  let compressed = existingShot.compressed;
  if ((!cleanWebp || !compressed) && typeof createImageBitmap === 'function' && hasCanvasSupport()) {
    try {
      const bitmap = await createImageBitmap(existingShot.original);
      try {
        cleanWebp ??= await encodeScaledWebp(bitmap, bitmap.width, bitmap.height, MAX_CLEAN_EDGE, 0.86);
        compressed ??= await encodeScaledWebp(bitmap, bitmap.width, bitmap.height, MAX_COMPRESSED_EDGE, 0.80);
      } finally {
        bitmap.close();
      }
    } catch {
      // Keep original blob if image bitmap decoding is unavailable in test environment.
    }
  }
  const updated: ScreenshotRecord = {
    ...existingShot,
    ...(cleanWebp ? { cleanWebp } : {}),
    ...(compressed ? { compressed } : {}),
    eventId: existingShot.eventId ?? event.id,
    ...(visualAnchor ? { visualAnchor } : {}),
  };
  await putScreenshot(storage, updated).catch(() => undefined);
}

async function extractFrames(
  session: WalkthroughSession,
  reader: VideoFrameReader,
  timestamps: number[],
  events: CapturedEvent[],
  firstFrameNumber = 1,
  renderFrame = renderScreenshot,
  signal?: AbortSignal,
): Promise<Array<ScreenshotRecord & { frameNumber: number }>> {
  const boundedTimestamps = timestamps.filter(
    (timestampMs) => timestampMs <= reader.durationMs,
  );
  const records: Array<ScreenshotRecord & { frameNumber: number }> = [];
  let prevSample: Uint8ClampedArray | null = null;
  let nextFrameNumber = firstFrameNumber;

  for (const timestampMs of boundedTimestamps) {
    signal?.throwIfAborted();
    const matchedEvents = relatedEvents(events, timestampMs);
    const primaryEvent = pickPrimaryEvent(matchedEvents);
    const isManual =
      primaryEvent?.kind === 'manual_mark' || primaryEvent?.kind === 'annotation_draw';

    let effectiveTimestampMs = timestampMs;
    let frame = await reader.readAt(effectiveTimestampMs);
    signal?.throwIfAborted();
    let sample = sampleFramePixels(frame);

    if (sample && grayscaleVariance(sample) < BLANK_FRAME_VARIANCE_THRESHOLD) {
      const retryTimestampMs = effectiveTimestampMs + BLANK_FRAME_RETRY_OFFSET_MS;
      if (retryTimestampMs <= reader.durationMs) {
        effectiveTimestampMs = retryTimestampMs;
        frame = await reader.readAt(effectiveTimestampMs);
        signal?.throwIfAborted();
        sample = sampleFramePixels(frame);
      }
      if (sample && grayscaleVariance(sample) < BLANK_FRAME_VARIANCE_THRESHOLD) {
        continue;
      }
    }

    if (
      sample &&
      prevSample &&
      !isManual &&
      frameDifferenceRatio(prevSample, sample) < DUPLICATE_FRAME_DIFF_THRESHOLD
    ) {
      continue;
    }

    const screenshot = await renderFrame(
      frame,
      effectiveTimestampMs,
      nextFrameNumber,
      matchedEvents,
      session.id,
    );
    signal?.throwIfAborted();
    records.push(screenshot);
    nextFrameNumber += 1;
    if (sample) prevSample = sample;
  }
  return records;
}

async function loadExistingManualScreenshots(
  storage: Storage,
  sessionId: string,
): Promise<Map<string, ScreenshotRecord>> {
  const map = new Map<string, ScreenshotRecord>();
  try {
    const raw = await storage.db.getAllFromIndex('screenshots', 'by-session', sessionId);
    for (const item of raw) {
      if (
        item &&
        typeof item === 'object' &&
        'id' in item &&
        'original' in item &&
        item.original instanceof Blob &&
        !item.generatedKeyframe
      ) {
        map.set(item.id, item);
      }
    }
  } catch {
    // Minimal storage mocks in unit tests may not have a screenshots store.
  }
  return map;
}

export async function extractSessionKeyframes(
  storage: Storage,
  session: WalkthroughSession,
  events: CapturedEvent[],
  segments: Pick<TranscriptSegment, 'startMs' | 'endMs' | 'text'>[],
  adapters: KeyframeExtractionAdapters = {},
): Promise<ScreenshotRecord[]> {
  const { signal } = adapters;
  signal?.throwIfAborted();
  const chunks = await listMediaChunks(storage, session.id, 'av');
  if (chunks.length === 0) return [];
  const createReader = adapters.createReader ??
    ((blob, durationMs) => createVideoFrameReader(blob, durationMs, signal));
  const reader = await createReader(
    mergeChunksToBlob(chunks).blob,
    session.durationMs,
  );
  try {
    const sceneChangeTimestampsMs = await detectSceneChanges(reader, signal);
    const alignedEvents = events.map((event) => ({
      ...event,
      timestampMs: mapWallTimestampToMedia(
        event.timestampMs,
        chunks,
        session.startedAt,
        session.durationMs,
        session.pauses,
      ),
    }));
    const existingManualShots = await loadExistingManualScreenshots(storage, session.id);
    const coveredManualTimestamps: number[] = [];
    for (const event of alignedEvents) {
      if (
        (event.kind === 'manual_mark' || event.kind === 'annotation_draw') &&
        event.screenshotId
      ) {
        const existingShot = existingManualShots.get(event.screenshotId);
        if (existingShot) {
          await enrichExistingManualShot(storage, existingShot, event);
          coveredManualTimestamps.push(event.timestampMs);
        }
      }
    }
    const timestamps = selectKeyframeTimestamps({
      durationMs: Math.min(session.durationMs, reader.durationMs),
      mode: session.mode,
      events: alignedEvents,
      segments,
      sceneChangeTimestampsMs,
    }).filter(
      (ts) =>
        !coveredManualTimestamps.some(
          (covered) => Math.abs(covered - ts) < DEDUPE_WINDOW_MS,
        ),
    );
    return await extractFrames(
      session,
      reader,
      timestamps,
      alignedEvents,
      1,
      adapters.renderFrame,
      signal,
    );
  } finally {
    reader.close();
  }
}

/** 批量处理与按需补帧共用同源锁，编号和派生结果一次只由一个任务更新。 */
export function sessionArtifactLock(sessionId: string): string {
  return `walkthrough-lens:artifacts:${sessionId}`;
}

/** 在 Offscreen Document 中按媒体时间补帧，供 request_extra_frame 调用。 */
export async function extractFrameAt(
  sessionId: string,
  timestampMs: number,
): Promise<ScreenshotRecord | undefined> {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    throw new Error('[wl:keyframe] timestampMs 必须是非负整数');
  }
  return navigator.locks.request(sessionArtifactLock(sessionId), () =>
    extractAndSaveFrame(sessionId, timestampMs),
  );
}

async function extractAndSaveFrame(
  sessionId: string,
  timestampMs: number,
): Promise<ScreenshotRecord | undefined> {
  const storage = createStorage(await openWalkthroughDB());
  try {
    const session = await getSession(storage, sessionId);
    if (session?.status !== 'ready')
      throw new Error('[wl:keyframe] 只能从已完成的录制中补帧');
    const [events, chunks, existing] = await Promise.all([
      listEventsBySession(storage, sessionId),
      listMediaChunks(storage, sessionId, 'av'),
      storage.db.getAllFromIndex('screenshots', 'by-session', sessionId),
    ]);
    const cached = existing.find(
      (frame) => frame.generatedKeyframe && frame.timestampMs === timestampMs,
    );
    if (cached) return cached;
    if (chunks.length === 0) return undefined;
    const reader = await createVideoFrameReader(
      mergeChunksToBlob(chunks).blob,
      session.durationMs,
    );
    try {
      if (timestampMs > reader.durationMs) {
        throw new Error('[wl:keyframe] timestampMs 超出录制时长');
      }
      const lastFrameNumber = existing.reduce(
        (maximum, record) => Math.max(maximum, record.frameNumber ?? 0),
        0,
      );
      const alignedEvents = events.map((event) => ({
        ...event,
        timestampMs: mapWallTimestampToMedia(
          event.timestampMs,
          chunks,
          session.startedAt,
          session.durationMs,
          session.pauses,
        ),
      }));
      const frames = await extractFrames(
        session,
        reader,
        [timestampMs],
        alignedEvents,
        lastFrameNumber + 1,
      );
      const frame = frames[0];
      if (frame && !(await putReadySessionScreenshot(storage, frame))) return undefined;
      if (frame?.eventId) {
        await updateEventScreenshotLink(storage, frame.eventId, frame.id).catch(() => undefined);
      }
      return frame;
    } finally {
      reader.close();
    }
  } finally {
    storage.db.close();
  }
}

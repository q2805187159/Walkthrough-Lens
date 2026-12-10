/**
 * 分片合并回放（用户 Stage 2 验收 §2：Side Panel 播放合并后的回放视频）。
 *
 * WebM 分片是同容器的流片段，直接 concat 即可被 <video> 顺序播放
 * （MediaRecorder timeslice 分片的行业惯例做法）。按 seq 排序后拼接。
 */

export type MediaTrackKind = 'av' | 'mic';

export interface MergeChunk {
  sessionId: string;
  track: MediaTrackKind;
  seq: number;
  blob: Blob;
  timestampMs: number;
}

export function mergeChunksToBlob(chunks: MergeChunk[]): { blob: Blob; mimeType: string } {
  if (chunks.length === 0) return { blob: new Blob([]), mimeType: 'video/webm' };
  const sorted = [...chunks].sort((a, b) => a.seq - b.seq);
  const isAudioOnly = sorted.every((c) => c.track === 'mic');
  const mimeType = isAudioOnly ? 'audio/webm' : 'video/webm';
  const blob = new Blob(
    sorted.map((c) => c.blob),
    { type: mimeType },
  );
  return { blob, mimeType };
}

/**
 * 顺序分片写入队列（用户 Stage 2 指令 §2：ondataavailable 立即异步写 IndexedDB）。
 *
 * - push 不 await（MediaRecorder ondataavailable 回调里同步调用）；
 *   内部一条 Promise 链保证顺序 + 背压（写库慢于到达时不丢不乱序）。
 * - 每轨独立 seq 递增（av/mic 分轨）。
 * - 写失败：链终止并置错误态，flush 上抛 [wl:chunk] 前缀错误，之后停止接收
 *   （引擎据此 emit engine-error，上层决定 fail/salvage）。
 */
import type { MediaTrackKind, MergeChunk } from './blobMerge';

export interface ChunkSink {
  writeChunk(chunk: MergeChunk): Promise<void>;
  deleteAll(sessionId: string): Promise<void>;
}

export interface ChunkWriter {
  push(track: MediaTrackKind, blob: Blob, timestampMs: number): void;
  flush(): Promise<void>;
  purge(): Promise<void>;
  setOnWriteError?(handler: (error: Error) => void): void;
}

export interface ChunkWriterOptions {
  onWriteError?: (error: Error) => void;
}

export function createChunkWriter(
  sink: ChunkSink,
  sessionId: string,
  options?: ChunkWriterOptions | ((error: Error) => void),
): ChunkWriter {
  const initialHandler = typeof options === 'function' ? options : options?.onWriteError;
  const errorHandlers = new Set<(error: Error) => void>(initialHandler ? [initialHandler] : []);
  const seqByTrack = new Map<MediaTrackKind, number>();
  let queue: Promise<void> = Promise.resolve();
  let failed: Error | null = null;
  let accepted = 0;
  let settled = 0;

  return {
    setOnWriteError(handler) {
      errorHandlers.add(handler);
    },

    push(track, blob, timestampMs) {
      if (failed) return; // 失败后停止接收（上层会走 engine-error/cancel）
      const seq = seqByTrack.get(track) ?? 0;
      seqByTrack.set(track, seq + 1);
      accepted += 1;
      queue = queue.then(async () => {
        if (failed) return;
        try {
          await sink.writeChunk({ sessionId, track, seq, blob, timestampMs });
          settled += 1;
        } catch (err) {
          failed = new Error(
            `[wl:chunk] 分片写入失败（sessionId=${sessionId} ${track}:${seq}）：${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          );
          for (const handler of errorHandlers) {
            try {
              handler(failed);
            } catch {
              // Avoid swallowing write failure state if listener throws.
            }
          }
        }
      });
    },

    flush() {
      return queue.then(() => {
        if (failed) throw failed;
        if (accepted !== settled) {
          throw new Error(
            `[wl:chunk] flush 不完整：接收 ${accepted} 条，落库 ${settled} 条（sessionId=${sessionId}）`,
          );
        }
      });
    },

    async purge() {
      // 先等队列里尚未落库的分片写完，再整体删除——否则 recorder.stop() 触发的
      // 收尾帧会在 purge 之后才落库，导致取消后分片残留（装配层 e2e 抓到的真 bug）。
      await queue.catch(() => undefined);
      await sink.deleteAll(sessionId);
      seqByTrack.clear();
      queue = Promise.resolve();
      failed = null;
      accepted = 0;
      settled = 0;
    },
  };
}

import { describe, expect, it, vi } from 'vitest';
import { buildBrowserAudioGraph } from '../src/media/audioPipeline';
import { createChunkWriter, type ChunkSink } from '../src/media/chunkWriter';
import { levelFromDb, rmsToDb } from '../src/media/rms';
import { mergeChunksToBlob, type MergeChunk } from '../src/media/blobMerge';

const sid = '0190a5e6-0000-7000-8000-000000000001';

it('retains the microphone and display video when desktop sharing supplies no system audio', () => {
  const video = { kind: 'video' };
  const audio = { kind: 'audio' };
  class Stream {
    constructor(private readonly tracks: Array<{ kind: string }>) {}
    getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
    getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
  }
  const connect = vi.fn();
  const createMediaStreamSource = vi.fn((stream: Stream) => {
    if (stream.getAudioTracks().length === 0) throw new Error('MediaStream has no audio track');
    return { connect };
  });
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('AudioContext', class {
    createMediaStreamSource = createMediaStreamSource;
    createMediaStreamDestination() { return { stream: new Stream([audio]) }; }
    createAnalyser() { return { fftSize: 0 }; }
  });
  try {
    const displayStream = new Stream([video]) as unknown as MediaStream;
    const micStream = new Stream([audio]) as unknown as MediaStream;
    const graph = buildBrowserAudioGraph({ displayStream, micStream });
    expect(createMediaStreamSource).toHaveBeenCalledExactlyOnceWith(micStream);
    expect(graph.mixedStream.getVideoTracks()).toEqual([video]);
    expect(graph.micOnlyStream?.getAudioTracks()).toEqual([audio]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('rmsToDb / levelFromDb', () => {
  it('满刻度 ≈ 0 dBFS', () => {
    const full = new Float32Array(1000).fill(1);
    expect(rmsToDb(full)).toBeCloseTo(0, 0);
  });

  it('静音返回 -60 下限', () => {
    expect(rmsToDb(new Float32Array(1000))).toBe(-60);
  });

  it('-Infinity 钳位到 -60', () => {
    // 极小信号 dBFS 会算出 -Infinity
    const tiny = new Float32Array(1000).fill(1e-30);
    expect(rmsToDb(tiny)).toBe(-60);
  });

  it('半幅正弦：RMS=0.5/√2 → ≈ -9.03 dBFS（数值表）', () => {
    const n = 4000;
    const sine = new Float32Array(n);
    for (let i = 0; i < n; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * i) / 100);
    expect(rmsToDb(sine)).toBeCloseTo(-9.03, 1);
  });

  it('levelFromDb 映射：-60→0、0→1、-30→0.5（线性钳位）', () => {
    expect(levelFromDb(-60)).toBeCloseTo(0);
    expect(levelFromDb(0)).toBeCloseTo(1);
    expect(levelFromDb(-30)).toBeCloseTo(0.5);
    expect(levelFromDb(-70)).toBe(0); // 下界钳位
    expect(levelFromDb(2)).toBe(1); // 上界钳位
  });
});

describe('mergeChunksToBlob', () => {
  it('av 轨按序 concat 为 video/webm', () => {
    const chunks: MergeChunk[] = [
      { sessionId: sid, track: 'av', seq: 0, blob: new Blob(['aa']), timestampMs: 0 },
      { sessionId: sid, track: 'av', seq: 1, blob: new Blob(['bb']), timestampMs: 5000 },
    ];
    const { blob, mimeType } = mergeChunksToBlob(chunks);
    expect(mimeType).toBe('video/webm');
    expect(blob.size).toBe(4);
  });

  it('mic 轨 → audio/webm；空数组 → 空 Blob', () => {
    expect(mergeChunksToBlob([
      { sessionId: sid, track: 'mic', seq: 0, blob: new Blob(['x']), timestampMs: 0 },
    ]).mimeType).toBe('audio/webm');
    const empty = mergeChunksToBlob([]);
    expect(empty.blob.size).toBe(0);
  });

  it('乱序输入按 seq 排序后合并', async () => {
    const chunks: MergeChunk[] = [
      { sessionId: sid, track: 'av', seq: 2, blob: new Blob(['c']), timestampMs: 10 },
      { sessionId: sid, track: 'av', seq: 0, blob: new Blob(['a']), timestampMs: 0 },
      { sessionId: sid, track: 'av', seq: 1, blob: new Blob(['b']), timestampMs: 5 },
    ];
    const text = await mergeChunksToBlob(chunks).blob.text();
    expect(text).toBe('abc');
  });
});

describe('ChunkWriter（顺序队列 + 背压 + 错误传播）', () => {
  /** 慢速 sink：可控制延迟，记录写入顺序。 */
  function slowSink(delayMs: number): ChunkSink & { written: string[] } {
    const written: string[] = [];
    return {
      written,
      async writeChunk(c) {
        await new Promise((r) => setTimeout(r, delayMs));
        written.push(`${c.track}:${c.seq}`);
      },
      async deleteAll() {
        written.length = 0;
      },
    };
  }

  it('连发 push 零丢失且按序写库（写库慢于到达）', async () => {
    const sink = slowSink(20);
    const w = createChunkWriter(sink, sid);
    for (let i = 0; i < 10; i++) w.push('av', new Blob([String(i)]), i * 5000);
    await w.flush();
    expect(sink.written).toEqual(
      Array.from({ length: 10 }, (_, i) => `av:${i}`),
    );
  });

  it('双轨独立 seq 递增', async () => {
    const sink = slowSink(0);
    const w = createChunkWriter(sink, sid);
    w.push('av', new Blob(['a']), 0);
    w.push('av', new Blob(['a']), 1000);
    w.push('mic', new Blob(['m']), 0);
    w.push('mic', new Blob(['m']), 1000);
    w.push('mic', new Blob(['m']), 2000);
    await w.flush();
    expect(sink.written.sort()).toEqual(['av:0', 'av:1', 'mic:0', 'mic:1', 'mic:2']);
  });

  it('写库失败 → flush 上抛可辨识错误且停止接收', async () => {
    const sink: ChunkSink = {
      async writeChunk(c) {
        if (c.seq === 1) throw new Error('quota exceeded');
      },
      async deleteAll() {},
    };
    const w = createChunkWriter(sink, sid);
    w.push('av', new Blob(['0']), 0);
    w.push('av', new Blob(['1']), 5000); // 该条写失败
    await expect(w.flush()).rejects.toThrow(/\[wl:chunk\]/);
    // 失败后停止接收
    w.push('av', new Blob(['2']), 10_000);
    await expect(w.flush()).rejects.toThrow(/\[wl:chunk\]/);
  });

  it('purge 删除该会话全部分片', async () => {
    const sink = slowSink(0);
    const w = createChunkWriter(sink, sid);
    w.push('av', new Blob(['a']), 0);
    await w.flush();
    await w.purge();
    expect(sink.written).toEqual([]);
  });
});

/**
 * AudioContext 音频管线（用户 Stage 2 指令 §2 浏览器薄层——无单测，手动验收）。
 *
 * 数据流（模式 A）：
 *   tabStream(音频) ──┬─→ destination（用户照常听到网页声音，不静音）
 *                     └─→ mixedDestination ┐
 *   micStream ─────────────────────────────┴─→ MediaStreamAudioDestinationNode
 *                                             （混合流 → av MediaRecorder）
 *   micStream ──→ micOnlyDestination（独立纯净麦克风轨 → mic MediaRecorder，供 ASR）
 *
 * 模式 B：displayStream(音频，可选) 替代 tabStream 的位置；无声时仅麦克风混音。
 * AnalyserNode：从 micOnly 源采样 RMS dBFS（100ms 轮询由引擎调度）。
 */

export interface AudioGraph {
  /** 混合音视频流（视频轨来自 tab/display，音频轨为 tab+mic 混音） */
  mixedStream: MediaStream;
  /** 独立纯净麦克风流（供 ASR 高精度转写；无麦克风时为 null） */
  micOnlyStream: MediaStream | null;
  /** 采样 RMS dBFS（引擎每 100ms 调用一次） */
  analyserSampler: () => number;
  close(): void;
}

export function buildBrowserAudioGraph(
  input: {
    tabStream?: MediaStream;
    micStream?: MediaStream;
    displayStream?: MediaStream;
    monitorWebAudio?: boolean;
  },
  options?: { monitorWebAudio: boolean },
): AudioGraph {
  const ctx = new AudioContext();
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  const mixedDestination = ctx.createMediaStreamDestination();
  const micOnlyDestination = ctx.createMediaStreamDestination();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;

  // 网页音（tab 或 display 的音频轨）：仅在显式 monitorWebAudio=true（tab 模式）时直通扬声器，
  // screen 模式严禁接 ctx.destination 以彻底消除桌面回声。
  const monitorWebAudio =
    options?.monitorWebAudio ??
    input.monitorWebAudio ??
    Boolean(input.tabStream && !input.displayStream);
  const webStream = input.tabStream ?? input.displayStream ?? null;
  const webAudioTracks = webStream?.getAudioTracks() ?? [];
  if (webAudioTracks.length > 0) {
    const webSource = ctx.createMediaStreamSource(new MediaStream(webAudioTracks));
    if (monitorWebAudio) {
      webSource.connect(ctx.destination); // tab 模式用户照常听声
    }
    webSource.connect(mixedDestination); // 进混合录制轨
  }

  // 麦克风：进混音 + 独立纯净轨 + 分析器。
  let micOnlyStream: MediaStream | null = null;
  if (input.micStream) {
    const micSource = ctx.createMediaStreamSource(input.micStream);
    micSource.connect(mixedDestination);
    micSource.connect(micOnlyDestination);
    micSource.connect(analyser);
    micOnlyStream = micOnlyDestination.stream;
  }

  // 混合流：视频轨来自网页流（tab/display），音频轨为混音输出。
  const videoTracks = (webStream?.getVideoTracks() ?? []).slice();
  const mixedStream = new MediaStream([
    ...videoTracks,
    ...mixedDestination.stream.getAudioTracks(),
  ]);

  const sampleBuffer = new Float32Array(analyser.fftSize);
  const analyserSampler = (): number => {
    analyser.getFloatTimeDomainData(sampleBuffer);
    let sum = 0;
    for (let i = 0; i < sampleBuffer.length; i++) {
      const v = sampleBuffer[i]!;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / sampleBuffer.length);
    if (rms <= 0) return -60;
    return Math.max(20 * Math.log10(rms), -60);
  };

  return {
    mixedStream,
    micOnlyStream,
    analyserSampler,
    close() {
      for (const node of [mixedDestination, micOnlyDestination, analyser]) {
        try { node.disconnect(); } catch { /* 已断开 */ }
      }
      void ctx.close();
    },
  };
}

export const createAudioPipeline = buildBrowserAudioGraph;

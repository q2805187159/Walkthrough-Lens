const TARGET_SAMPLE_RATE = 16_000;

/** Finds voiced regions in the microphone track so Whisper can detect language per turn. */
export function findSpeechRegions(
  samples: Float32Array,
): Array<{ start: number; end: number }> {
  const frameSize = 320;
  const frameCount = Math.ceil(samples.length / frameSize);
  const rms = new Float32Array(frameCount);
  let peak = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let energy = 0;
    const start = frame * frameSize;
    const end = Math.min(start + frameSize, samples.length);
    for (let index = start; index < end; index += 1) energy += samples[index]! ** 2;
    rms[frame] = Math.sqrt(energy / (end - start));
    peak = Math.max(peak, rms[frame]!);
  }
  const threshold = Math.max(0.0015, Math.min(0.012, peak * 0.05));
  const paddingFrames = 6;
  const pauseFrames = 35;
  const maxSamples = TARGET_SAMPLE_RATE * 24;
  const regions: Array<{ start: number; end: number }> = [];
  let first = -1;
  let last = -1;
  for (let frame = 0; frame <= frameCount; frame += 1) {
    if (frame === frameCount || (last >= 0 && frame - last > pauseFrames)) {
      if (first >= 0 && last - first >= 5) {
        const end = Math.min((last + 1 + paddingFrames) * frameSize, samples.length);
        for (
          let start = Math.max(0, (first - paddingFrames) * frameSize);
          start < end;
          start += maxSamples
        ) {
          regions.push({ start, end: Math.min(start + maxSamples, end) });
        }
      }
      first = -1;
      last = -1;
    }
    if ((rms[frame] ?? 0) >= threshold) {
      if (first < 0) first = frame;
      last = frame;
    }
  }
  return regions;
}

export function downmixAndResampleTo16k(
  channels: Float32Array[],
  sampleRate: number,
): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error('[wl:asr] sample rate must be a positive finite number');
  }
  if (channels.length === 0 || channels[0]?.length === 0) {
    throw new Error('[wl:asr] audio channels must not be empty');
  }
  const sampleCount = channels[0]!.length;
  if (channels.some((channel) => channel.length !== sampleCount)) {
    throw new Error('[wl:asr] audio channels must have matching sample counts');
  }

  const mono = new Float32Array(sampleCount);
  for (const channel of channels) {
    for (let index = 0; index < sampleCount; index += 1) {
      mono[index] = mono[index]! + channel[index]! / channels.length;
    }
  }

  if (sampleRate === TARGET_SAMPLE_RATE) return mono;
  const outputLength = Math.max(
    1,
    Math.floor((sampleCount * TARGET_SAMPLE_RATE) / sampleRate),
  );
  const output = new Float32Array(outputLength);
  const samplesPerOutput = sampleRate / TARGET_SAMPLE_RATE;

  for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
    const start = outputIndex * samplesPerOutput;
    const end = Math.min(sampleCount, start + samplesPerOutput);
    let weightedSum = 0;
    let weightTotal = 0;
    for (let inputIndex = Math.floor(start); inputIndex < end; inputIndex += 1) {
      const overlap = Math.min(end, inputIndex + 1) - Math.max(start, inputIndex);
      weightedSum += mono[inputIndex]! * overlap;
      weightTotal += overlap;
    }
    output[outputIndex] = weightTotal > 0 ? weightedSum / weightTotal : 0;
  }

  return output;
}

export async function decodeAudioBlobTo16kMono(
  blob: Blob,
  createContext: () => AudioContext = () => new AudioContext(),
): Promise<Float32Array> {
  const context = createContext();
  try {
    const audioBuffer = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, index) =>
      audioBuffer.getChannelData(index),
    );
    return downmixAndResampleTo16k(channels, audioBuffer.sampleRate);
  } finally {
    await context.close().catch(() => undefined);
  }
}

export function splitPcmAsWav(samples: Float32Array, maxDurationMs: number) {
  const maxSamples = Math.floor((maxDurationMs * TARGET_SAMPLE_RATE) / 1000);
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 1)
    throw new Error('WAV 分片时长无效');
  const parts: Array<{ blob: Blob; startMs: number; durationMs: number }> = [];
  for (let start = 0; start < samples.length; start += maxSamples) {
    const end = Math.min(start + maxSamples, samples.length);
    const byteLength = (end - start) * 2;
    const buffer = new ArrayBuffer(44 + byteLength);
    const view = new DataView(buffer);
    view.setUint32(0, 0x52494646); // RIFF
    view.setUint32(4, 36 + byteLength, true);
    view.setUint32(8, 0x57415645); // WAVE
    view.setUint32(12, 0x666d7420); // fmt
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, TARGET_SAMPLE_RATE, true);
    view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    view.setUint32(36, 0x64617461); // data
    view.setUint32(40, byteLength, true);
    for (let index = start; index < end; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index]!));
      view.setInt16(
        44 + (index - start) * 2,
        Math.round(sample * (sample < 0 ? 32768 : 32767)),
        true,
      );
    }
    parts.push({
      blob: new Blob([buffer], { type: 'audio/wav' }),
      startMs: Math.round((start * 1000) / TARGET_SAMPLE_RATE),
      durationMs: Math.ceil(((end - start) * 1000) / TARGET_SAMPLE_RATE),
    });
  }
  return parts;
}

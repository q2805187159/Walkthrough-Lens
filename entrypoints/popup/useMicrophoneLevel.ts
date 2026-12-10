import { useEffect, useState } from 'react';

export function useMicrophoneLevel(active: boolean, micDeviceId: string): number {
  const [micLevel, setMicLevel] = useState(0);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let frame = 0;
    let context: AudioContext | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let stopped = false;
    if (active) {
      void navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, ...(micDeviceId ? { deviceId: { exact: micDeviceId } } : {}) },
      }).then((result) => {
        if (stopped) { result.getTracks().forEach((track) => track.stop()); return; }
        stream = result;
        context = new AudioContext();
        source = context.createMediaStreamSource(result);
        analyser = context.createAnalyser();
        source.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (!analyser || stopped) return;
          analyser.getByteTimeDomainData(samples);
          const rms = Math.sqrt(samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / samples.length);
          setMicLevel(Math.min(1, rms * 4));
          frame = requestAnimationFrame(tick);
        };
        tick();
      }).catch(() => setMicLevel(0));
    }
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      source?.disconnect();
      analyser?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close();

    };
  }, [active, micDeviceId]);
  return active ? micLevel : 0;
}

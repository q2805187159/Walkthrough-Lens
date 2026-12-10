import { buildBrowserAudioGraph } from './audioPipeline';
import { grabRecordingFrame } from './grabFrame';
import type { OffscreenBinding } from './offscreenWiring';
import type { RecorderLike } from './recordingEngine';
import { addMediaChunk, deleteMediaChunksBySession, putActiveSessionScreenshot, type Storage } from '../storage/db';
import { getSettings } from '../storage/settings';
import { browserLocalCaptionRecognizer, startLocalCaptionRecognition } from './localCaptions';

export function createBrowserRecordingBinding(
  storage: Storage,
  emit: OffscreenBinding['emit'],
): OffscreenBinding {
  return {
    redeemTabStream: async (streamId) => {
      const audioSource = {
        mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
      } as MediaTrackConstraints;
      const videoSource = {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFrameRate: 30,
        },
      } as MediaTrackConstraints;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioSource, video: videoSource });
      return { tabStream: stream };
    },
    getMicStream: async (deviceId) => {
      const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true };
      try {
        return {
          stream: await navigator.mediaDevices.getUserMedia({
            audio: { ...audio, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
          }),
          fellBack: false,
        };
      } catch (error) {
        if (!deviceId || !(error instanceof DOMException) ||
            !['NotFoundError', 'OverconstrainedError'].includes(error.name)) throw error;
        return { stream: await navigator.mediaDevices.getUserMedia({ audio }), fellBack: true };
      }
    },
    getDisplayStream: () => {
      const displayOptions: DisplayMediaStreamOptions & { selfBrowserSurface?: 'include' | 'exclude' } = {
        video: { frameRate: 15, displaySurface: 'window' },
        audio: true,
        selfBrowserSurface: 'exclude',
      };
      return navigator.mediaDevices.getDisplayMedia(displayOptions);
    },
    buildGraph: buildBrowserAudioGraph,
    createRecorder: makeRecorder,
    now: () => Date.now(),
    makeTimer: () => ({
      set: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clear: (id) => window.clearTimeout(id ?? undefined),
    }),
    emit,
    startCaption(sessionId, track) {
      let cancelled = false;
      let stop: (() => void) | undefined;
      void getSettings().then(({ liveCaptionEnabled }) => {
        if (cancelled || !liveCaptionEnabled) return;
        stop = startLocalCaptionRecognition(browserLocalCaptionRecognizer(window), track, navigator.language,
          (text) => emit('live-caption', { sessionId, text }));
      }).catch(() => undefined);
      return () => { cancelled = true; stop?.(); };
    },
    grabFrame: grabRecordingFrame,
    saveScreenshot: (frame) => putActiveSessionScreenshot(storage, frame),
    chunkSink: {
      writeChunk: (chunk) => addMediaChunk(storage, chunk),
      deleteAll: (sessionId) => deleteMediaChunksBySession(storage, sessionId),
    },
  };
}

function makeRecorder(stream: MediaStream, track: 'av' | 'mic'): RecorderLike {
  const mimeType = track === 'av' ? 'video/webm;codecs=vp9,opus' : 'audio/webm;codecs=opus';
  const mediaRecorder = MediaRecorder.isTypeSupported(mimeType)
    ? new MediaRecorder(stream, { mimeType })
    : new MediaRecorder(stream);
  const recorder: RecorderLike = {
    stream,
    start: (timeslice) => mediaRecorder.start(timeslice),
    pause() {
      if (mediaRecorder.state === 'recording') mediaRecorder.pause();
    },
    resume() {
      if (mediaRecorder.state === 'paused') mediaRecorder.resume();
    },
    stop() {
      if (mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    },
    stopAndWait(timeoutMs = 2500): Promise<void> {
      if (mediaRecorder.state === 'inactive') return Promise.resolve();
      return new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(finish, timeoutMs);
        mediaRecorder.addEventListener('stop', finish, { once: true });
        try {
          mediaRecorder.stop();
        } catch {
          finish();
        }
      });
    },
    ondataavailable: null,
    onerror: null,
  };
  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) recorder.ondataavailable?.(event.data);
  };
  mediaRecorder.onerror = (event) => {
    const rawError = (event as Event & { error?: unknown }).error;
    const error = rawError instanceof Error ? rawError : new Error('MediaRecorder 录制错误');
    recorder.onerror?.(error);
  };
  return recorder;
}

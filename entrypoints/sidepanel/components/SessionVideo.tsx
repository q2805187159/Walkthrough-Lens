import { Camera, Download, FastForward, Rewind, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatTimelineTime } from '../workbenchTimeline';

export interface PlaybackRequest {
  sequence: number;
  timestampMs: number;
  play?: boolean;
}

const SPEEDS = [1, 1.5, 2] as const;

export function SessionVideo({
  url,
  blob,
  loading,
  durationMs,
  seek,
  active,
  fileName = 'walkthrough-recording.webm',
  onTimeChange,
  onCapture,
  onClose,
  onStatus,
}: {
  url?: string;
  blob?: Blob;
  loading: boolean;
  durationMs?: number;
  seek?: PlaybackRequest;
  active?: boolean;
  fileName?: string;
  onTimeChange?: (timeMs: number) => void;
  onCapture?: (timestampMs: number) => void;
  onClose?: () => void;
  onStatus: (value: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const lastSequence = useRef<number | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [timeMs, setTimeMs] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);

  const playbackRate = SPEEDS[speedIndex]!;

  useEffect(() => {
    const player = video.current;
    if (!player) return;
    player.playbackRate = playbackRate;
  }, [playbackRate, ready]);

  useEffect(() => {
    if (active === false && video.current && !video.current.paused) {
      video.current.pause();
    }
  }, [active]);

  useEffect(() => {
    const player = video.current;
    if (!player || !ready || !seek || lastSequence.current === seek.sequence) return;
    lastSequence.current = seek.sequence;
    player.currentTime = Math.max(0, seek.timestampMs / 1000);
    if (seek.play) {
      void player.play().catch(() => onStatus('请点击播放器播放本段录制'));
    }
  }, [ready, seek, onStatus]);

  function nudge(deltaSec: number) {
    const player = video.current;
    if (!player || !ready) return;
    const maxSec = Number.isFinite(player.duration) ? player.duration : Number.POSITIVE_INFINITY;
    player.currentTime = Math.max(0, Math.min(maxSec, player.currentTime + deltaSec));
    const nextMs = Math.round(player.currentTime * 1000);
    setTimeMs(nextMs);
    onTimeChange?.(nextMs);
  }

  function downloadVideo() {
    if (!blob && !url) return;
    const href = blob ? URL.createObjectURL(blob) : url!;
    const link = window.document.createElement('a');
    link.href = href;
    link.download = fileName;
    link.click();
    if (blob) window.setTimeout(() => URL.revokeObjectURL(href), 1_000);
    onStatus(`已开始下载 ${fileName}`);
  }

  return (
    <section
      className="session-video-sticky space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-1)] p-2.5 shadow-xs"
      aria-label="录制播放器"
    >
      {url && (
        <video
          ref={video}
          src={url}
          aria-label="录制回放"
          className="aspect-video w-full rounded-lg bg-[#0b0e14]"
          controls
          preload="metadata"
          onLoadedMetadata={() => setReady(true)}
          onTimeUpdate={(event) => {
            const nextMs = Math.round(event.currentTarget.currentTime * 1000);
            setTimeMs(nextMs);
            onTimeChange?.(nextMs);
          }}
          onError={() => onStatus('无法播放此录制')}
        />
      )}
      {!url && (
        <p className="py-3 text-center text-xs text-[var(--text-secondary)]">
          {loading ? '正在加载录制视频…' : '这个会话没有可回放的视频'}
        </p>
      )}
      {url && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <time className="font-mono text-[11.5px] text-[var(--text-secondary)]">
            {formatTimelineTime(timeMs)}
            {durationMs ? ` / ${formatTimelineTime(durationMs)}` : ''}
          </time>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={!ready}
              className="btn btn-secondary btn-xs"
              title="后退 0.5 秒"
              onClick={() => nudge(-0.5)}
            >
              <Rewind size={11} aria-hidden />
              −0.5s
            </button>
            <button
              type="button"
              disabled={!ready}
              className="btn btn-secondary btn-xs"
              title="前进 0.5 秒"
              onClick={() => nudge(0.5)}
            >
              +0.5s
              <FastForward size={11} aria-hidden />
            </button>
            <button
              type="button"
              disabled={!ready}
              className="btn btn-secondary btn-xs font-mono"
              aria-label="切换播放倍速"
              title="切换播放倍速（1x / 1.5x / 2x）"
              onClick={() => setSpeedIndex((prev) => (prev + 1) % SPEEDS.length)}
            >
              {playbackRate}x
            </button>
            {onCapture && (
              <button
                type="button"
                disabled={!ready}
                className="btn btn-secondary btn-xs"
                onClick={() => {
                  if (video.current) onCapture(Math.round(video.current.currentTime * 1000));
                }}
              >
                <Camera size={12} aria-hidden />
                截当前帧
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              title="下载原视频 (.webm)"
              aria-label="下载原视频"
              onClick={downloadVideo}
            >
              <Download size={12} aria-hidden />
              .webm
            </button>
            {onClose && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={onClose}
              >
                <X size={12} aria-hidden />
                关闭
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

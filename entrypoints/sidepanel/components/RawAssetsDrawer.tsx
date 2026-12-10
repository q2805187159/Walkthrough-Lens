import { Camera, Film, Image, Mic, Pencil, Play, Sliders, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { clearLocalWhisperCache } from '../../../src/asr/whisperCache';
import { collectReportScreenshotIds, parseReportDocument } from '../../../src/report/schema';
import { AnalysisResultSchema, endpointOriginPattern, type AsrProgress } from '../../../src/shared/analysisProtocol';
import { makeEnvelope } from '../../../src/shared/protocol';
import { resolveScreenshotPresentation } from '../../../src/shared/screenshotPresentation';
import type { ScreenshotRecord } from '../../../src/storage/db';
import type { GeneratedDocument, WalkthroughSession } from '../../../src/types/schema';
import {
  buildAnalysisRequest,
  canStartAsrProcessing,
  getLocalWhisperProgressPresentation,
  requiresAsrOriginPermission,
} from '../analysisRequest';
import type { useAnalysisSources } from '../hooks/useAnalysisSources';
import type { SessionArtifacts } from '../hooks/useWorkbenchSession';
import { formatTimelineTime } from '../workbenchTimeline';
import { AnalysisForm } from './AnalysisForm';
import { ScreenshotImage } from './ScreenshotImage';
import { SessionVideo, type PlaybackRequest } from './SessionVideo';
import { TimelineView } from './TimelineView';

export interface RawAssetsDrawerProps {
  open: boolean;
  sessionId: string;
  session?: WalkthroughSession;
  document?: GeneratedDocument;
  artifacts: SessionArtifacts;
  frames: ScreenshotRecord[];
  playback: {
    url?: string;
    blob?: Blob;
    loading: boolean;
    recording?: { clock?: Parameters<typeof TimelineView>[0]['clock'] };
  };
  externalSeek?: { sequence: number; timestampMs: number };
  asr: ReturnType<typeof useAnalysisSources>;
  asrProgress?: AsrProgress;
  reprocess: boolean;
  onReprocessChange: (value: boolean) => void;
  busy: boolean;
  onClose: () => void;
  onOpenFrame: (frame: ScreenshotRecord) => void;
  onAddFrame: (timestampMs: number) => void;
  onDeleteFrame: (screenshotId: string) => void;
  onUpdateTranscript: (segmentId: string, text: string) => Promise<void> | void;
  onAnalysisStart?: () => void;
  onAnalysisProcessed?: () => void;
  onStatus: (status: string) => void;
  onStandaloneAsrBusy: (busy: boolean) => void;
}

type DrawerSection = 'frames' | 'timeline' | 'asr';

export function RawAssetsDrawer({
  open,
  sessionId,
  session,
  document,
  artifacts,
  frames,
  playback,
  externalSeek,
  asr,
  asrProgress,
  reprocess,
  onReprocessChange,
  busy,
  onClose,
  onOpenFrame,
  onAddFrame,
  onDeleteFrame,
  onUpdateTranscript,
  onAnalysisStart,
  onAnalysisProcessed,
  onStatus,
  onStandaloneAsrBusy,
}: RawAssetsDrawerProps) {
  const [section, setSection] = useState<DrawerSection>('frames');
  const [seek, setSeek] = useState<PlaybackRequest>();
  const [seekSeq, setSeekSeq] = useState(0);
  const [videoTimeMs, setVideoTimeMs] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();

  // Tab 3 pure ASR re-run state (with Stop/Cancel support & auto-reset reprocess)
  const [asrBusy, setAsrBusy] = useState(false);
  const [asrStatus, setAsrStatus] = useState('');
  const [asrError, setAsrError] = useState('');
  const asrAbortedRef = useRef(false);
  const lastExternalSeq = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Avoid closing drawer when a nested modal dialog (e.g. ScreenshotEditorModal) is open
      if (window.document.querySelector('dialog[open]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!externalSeek || externalSeek.sequence === lastExternalSeq.current) return;
    lastExternalSeq.current = externalSeek.sequence;
    setSection('timeline');
    setSeekSeq((prev) => {
      const next = prev + 1;
      setSeek({ sequence: next, timestampMs: externalSeek.timestampMs, play: true });
      return next;
    });
  }, [externalSeek]);

  const displayFrames = useMemo(
    () => resolveScreenshotPresentation(frames).map(({ record }) => record),
    [frames],
  );

  const referencedFrameIds = useMemo(() => {
    const ids = new Set<string>();
    const parsed = parseReportDocument(document?.reportJson);
    if (parsed) {
      for (const id of collectReportScreenshotIds(parsed)) ids.add(id);
    }
    return ids;
  }, [document?.reportJson]);

  const manualMarkFrameIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ev of artifacts.events) {
      if ((ev.kind === 'manual_mark' || ev.kind === 'annotation_draw') && ev.screenshotId) {
        ids.add(ev.screenshotId);
      }
    }
    return ids;
  }, [artifacts.events]);

  function jumpToVideo(timestampMs: number) {
    const next = seekSeq + 1;
    setSeekSeq(next);
    setSection('timeline');
    setSeek({ sequence: next, timestampMs, play: true });
  }

  async function startAsrRerun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canStartAsrProcessing(asr.settingsReady, asr.sourceReady)) {
      setAsrError('正在读取转写设置，请稍后重试');
      return;
    }
    const request = buildAnalysisRequest({
      sessionId,
      source: asr.source,
      redact: asr.redact,
      provider: asr.provider,
      baseUrl: asr.baseUrl,
      modelId: asr.modelId,
      profileId: asr.profileId,
      apiKey: asr.apiKey,
    });
    if (!request.success) {
      setAsrError('请填写有效的 Base URL 和模型 ID，或选择一个主模型配置');
      return;
    }
    asrAbortedRef.current = false;
    setAsrBusy(true);
    onStandaloneAsrBusy(true);
    setAsrStatus(asr.source === 'local' ? '正在准备本地 Whisper 转写…' : '等待云端域名授权…');
    setAsrError('');
    let keepalive: number | undefined;
    try {
      if (requiresAsrOriginPermission(request.data.source)) {
        const origin = endpointOriginPattern(
          asr.source === 'profile' ? (asr.profile?.baseUrl ?? '') : asr.baseUrl,
        );
        if (!(await chrome.permissions.request({ origins: [origin] }))) {
          throw new Error('请授权访问所选 ASR 服务的域名后重试');
        }
      }
      if (asrAbortedRef.current) throw new Error('已停止转写');
      onAnalysisStart?.();
      setAsrStatus('正在重新转写音频并提取关键帧…');
      keepalive = window.setInterval(() => {
        void chrome.runtime
          .sendMessage(makeEnvelope('wl/panel', 'analysis-keepalive', {}))
          .catch(() => undefined);
      }, 20_000);
      const raw: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'process-session', request.data),
      );
      if (asrAbortedRef.current) return;
      const result = AnalysisResultSchema.safeParse(raw);
      if (!result.success) throw new Error('转写连接已中断，请重试');
      if (!result.data.ok) throw new Error(result.data.error);
      setAsrStatus('转写已完成');
      onReprocessChange(false);
      onAnalysisProcessed?.();
      onStatus('语音重新转写完成');
    } catch (caught) {
      if (!asrAbortedRef.current) {
        setAsrError(caught instanceof Error ? caught.message : '转写失败，请重试');
      }
      setAsrStatus('');
    } finally {
      window.clearInterval(keepalive);
      setAsrBusy(false);
      onStandaloneAsrBusy(false);
    }
  }

  function stopAsrRerun() {
    asrAbortedRef.current = true;
    setAsrBusy(false);
    onStandaloneAsrBusy(false);
    setAsrStatus('已停止转写');
    onStatus('已停止当前转写');
  }

  async function clearWhisperCache() {
    try {
      setAsrError('');
      const cleared = await clearLocalWhisperCache();
      setAsrStatus(cleared ? 'Whisper 模型缓存已清空' : '尚无 Whisper 模型缓存');
    } catch {
      setAsrError('无法清空 Whisper 模型缓存');
    }
  }

  const localProgress =
    asrBusy && asr.source === 'local'
      ? getLocalWhisperProgressPresentation(asrProgress)
      : undefined;

  return (
    <div
      className="raw-drawer-backdrop"
      role="presentation"
      hidden={!open}
      style={open ? undefined : { display: 'none' }}
      onClick={onClose}
    >
      <aside
        className="raw-drawer"
        aria-label="原始录屏与素材"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="raw-drawer-header">
          <div className="raw-drawer-title">
            <Film size={15} aria-hidden />
            <h2>原始录屏与素材</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="关闭素材抽屉"
            onClick={onClose}
          >
            <X size={15} aria-hidden />
          </button>
        </header>

        <div className="px-3 pt-2.5">
          <div className="raw-drawer-tabs" role="tablist" aria-label="素材分类">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'frames'}
              className="raw-drawer-tab"
              onClick={() => setSection('frames')}
            >
              <Image size={13} aria-hidden />
              关键帧与标注 ({displayFrames.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'timeline'}
              className="raw-drawer-tab"
              onClick={() => setSection('timeline')}
            >
              <Mic size={13} aria-hidden />
              视频与时间轴
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'asr'}
              className="raw-drawer-tab"
              onClick={() => setSection('asr')}
            >
              <Sliders size={13} aria-hidden />
              语音转写配置
            </button>
          </div>
        </div>

        <div className="raw-drawer-body">
          {section === 'frames' && (
            <div className="raw-drawer-section">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="raw-drawer-hint flex-1">
                  点击截图即可打码/标注；保存后同步更新报告与导出。
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs shrink-0"
                  disabled={busy || !playback.url}
                  onClick={() => onAddFrame(videoTimeMs)}
                >
                  <Camera size={12} aria-hidden />
                  从当前视频时刻补截 1 帧
                </button>
              </div>

              {displayFrames.length === 0 ? (
                <p className="raw-drawer-empty">
                  暂无关键帧，可切到「视频与时间轴」播放并截取画面。
                </p>
              ) : (
                <div className="raw-frames-grid">
                  {displayFrames.map((frame, index) => {
                    const frameLabel = `截图 ${frame.frameNumber ?? index + 1}`;
                    const isAnnotated = Boolean(frame.annotated || frame.annotationOps?.length);
                    const isReferenced = referencedFrameIds.has(frame.id);
                    const isManual =
                      manualMarkFrameIds.has(frame.id) || frame.generatedKeyframe === false;
                    return (
                      <div key={frame.id} className="raw-frame-card-wrap">
                        <button
                          type="button"
                          className="raw-frame-thumb-btn"
                          aria-label={`${frameLabel} · ${formatTimelineTime(frame.timestampMs)}`}
                          onClick={() => onOpenFrame(frame)}
                        >
                          <ScreenshotImage
                            frame={frame}
                            className="aspect-video w-full object-cover"
                            alt={frameLabel}
                          />
                          <div className="raw-frame-badges">
                            {isAnnotated && <span className="badge badge-warning">已标注</span>}
                            {isReferenced && <span className="badge badge-brand">报告已引用</span>}
                            {isManual && !isAnnotated && (
                              <span className="badge badge-neutral">手动打点</span>
                            )}
                          </div>
                        </button>

                        <div className="raw-frame-meta">
                          <span>{frameLabel}</span>
                          <time>{formatTimelineTime(frame.timestampMs)}</time>
                        </div>

                        <div className="raw-frame-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            title="标注/打码"
                            aria-label={`标注或打码 ${frameLabel}`}
                            onClick={() => onOpenFrame(frame)}
                          >
                            <Pencil size={11} aria-hidden />
                            标注
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            title="跳到视频此处"
                            aria-label={`跳到视频 ${formatTimelineTime(frame.timestampMs)}`}
                            onClick={() => jumpToVideo(frame.timestampMs)}
                          >
                            <Play size={11} aria-hidden />
                            视频
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs ml-auto text-[var(--danger-text)]"
                            title="删除此帧"
                            aria-label={`删除 ${frameLabel}`}
                            onClick={() => setConfirmDeleteId(frame.id)}
                          >
                            <Trash2 size={11} aria-hidden />
                          </button>
                        </div>

                        {confirmDeleteId === frame.id && (
                          <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--danger-bg)] px-2 py-1.5 text-[11px] text-[var(--danger-text)]">
                            <span>删除此帧？</span>
                            <div className="flex gap-1">
                              <button
                                type="button"
                                className="btn btn-danger btn-xs"
                                onClick={() => {
                                  setConfirmDeleteId(undefined);
                                  onDeleteFrame(frame.id);
                                }}
                              >
                                删除
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-xs"
                                onClick={() => setConfirmDeleteId(undefined)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div
            className="raw-drawer-section"
            hidden={section !== 'timeline'}
            style={section === 'timeline' ? undefined : { display: 'none' }}
          >
            <SessionVideo
              key={sessionId}
              url={playback.url}
              blob={playback.blob}
              loading={playback.loading}
              seek={seek}
              active={open && section === 'timeline'}
              durationMs={session?.durationMs}
              fileName={`${(session?.title || 'walkthrough').slice(0, 32)}.webm`}
              onTimeChange={setVideoTimeMs}
              onStatus={onStatus}
              onCapture={onAddFrame}
            />
            <TimelineView
              artifacts={artifacts}
              session={session}
              clock={playback.recording?.clock}
              onSeek={jumpToVideo}
              onUpdateTranscript={onUpdateTranscript}
            />
          </div>

          {section === 'asr' && (
            <div className="raw-drawer-section space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-1)] p-3">
              <AnalysisForm
                settings={asr}
                busy={busy || asrBusy}
                start={startAsrRerun}
                stop={asrBusy ? stopAsrRerun : undefined}
                clearCache={clearWhisperCache}
                submitLabel="重新转写"
              />
              {localProgress?.percent !== undefined && asrBusy && asr.source === 'local' && (
                <progress
                  aria-label="下载本地 Whisper 模型进度"
                  className="h-2 w-full accent-[var(--brand)]"
                  max={100}
                  value={localProgress.percent}
                />
              )}
              {(localProgress?.label || asrStatus) && (
                <p role="status" className="break-words text-xs text-[var(--text-secondary)]">
                  {localProgress?.label ?? asrStatus}
                </p>
              )}
              {asrError && (
                <p role="alert" className="break-words text-xs text-[var(--danger-text)]">
                  {asrError}
                </p>
              )}
              <label className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={reprocess}
                  onChange={(event) => onReprocessChange(event.target.checked)}
                />
                下次生成报告时重新转写并抽取关键帧
              </label>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

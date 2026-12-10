import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sliceActiveContextWindow } from '../../src/ai/contextCompactor';
import { computeEffectiveInputBudget, estimateMessagesTokens } from '../../src/ai/tokenEstimator';
import { prepareReportScreenshots } from '../../src/export/images';
import { resolveSessionReport } from '../../src/report/fromLegacy';
import type { ReportScreenshotAsset } from '../../src/report/renderHtmlReport';
import { getHeroBlock } from '../../src/report/schema';
import type { AsrProgress } from '../../src/shared/analysisProtocol';
import { humanizeError } from '../../src/shared/humanizeToolUi';
import type { ScreenshotRecord } from '../../src/storage/db';
import { updateSettings } from '../../src/storage/settings';
import { openReportViewerTab, type ExportActionKind } from './ExportControls';
import { getLocalWhisperProgressPresentation, prepareWorkbenchAsrDraft } from './analysisRequest';
import { CopilotView, type ContextMeterInfo, type ReportCardSummary } from './components/CopilotView';
import { RawAssetsDrawer } from './components/RawAssetsDrawer';
import { ReportPreview } from './components/ReportPreview';
import { ScreenshotEditorModal } from './components/ScreenshotEditorModal';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { materialSummary } from './components/agentTranscriptModel';
import { useAgentTranscript } from './hooks/useAgentTranscript';
import { useAnalysisSources } from './hooks/useAnalysisSources';
import { useSessionRecording } from './hooks/useSessionRecording';
import { useWorkbenchModel } from './hooks/useWorkbenchModel';
import { useWorkbenchSession } from './hooks/useWorkbenchSession';
import type { View } from './workbenchTypes';
import './workbench.css';

type ToastTone = 'info' | 'success' | 'warning' | 'error';

interface WorkbenchToast {
  text: string;
  tone: ToastTone;
}

function inferToastTone(text: string): ToastTone {
  if (/失败|错误|无法|无效|异常|超时|上限/.test(text)) return 'error';
  if (/停止|取消|警告|未配置|请先|授权|敏感/.test(text)) return 'warning';
  if (/完成|已更新|已保存|已复制|已撤回|已恢复|已删除|已打开|已导出|已在新标签|已开始下载|已截取/.test(text)) {
    return 'success';
  }
  return 'info';
}

function framesSignature(frames: ReadonlyArray<ScreenshotRecord>): string {
  return frames
    .map(
      (f) =>
        `${f.id}:${f.annotationSavedAt ?? 0}:${f.annotated?.size ?? 0}:${f.cleanWebp?.size ?? 0}:${f.original.size}`,
    )
    .join('|');
}

export function Workbench({
  sessionId,
  title,
  onBack,
  onRename,
  onAnalysisStart,
  onAnalysisProcessed,
  asrProgress,
  handoff,
}: {
  sessionId: string;
  title?: string;
  onBack?: () => void;
  onRename?: (title: string) => void;
  onAnalysisStart?(): void;
  onAnalysisProcessed?(): void;
  asrProgress?: AsrProgress;
  handoff?: boolean;
}) {
  const [toast, setToast] = useState<WorkbenchToast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback((value: string, explicitTone?: ToastTone) => {
    window.clearTimeout(toastTimer.current);
    const trimmed = value.trim();
    if (!trimmed) {
      setToast(null);
      return;
    }
    const tone = explicitTone ?? inferToastTone(trimmed);
    setToast({ text: trimmed, tone });
    if (tone === 'info' || tone === 'success') {
      toastTimer.current = window.setTimeout(() => setToast(null), 3200);
    }
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const data = useWorkbenchSession(sessionId, notify);
  const model = useWorkbenchModel(
    sessionId,
    data.refresh,
    notify,
    data.session?.outputTemplateId,
    data.session?.outputTemplateSnapshot,
    data,
  );
  const { progress, clearStream } = model;
  const settledRequest = progress.active ? '' : (progress.requestId ?? '');
  const transcriptReloadKey = `${data.document?.currentVersion ?? 0}:${settledRequest}:${model.compactionSeq}`;
  const agentTranscript = useAgentTranscript(sessionId, transcriptReloadKey);
  const asr = useAnalysisSources(sessionId, notify);

  // 原子交接：run 结束且对应 reloadKey 的持久化 agentTranscript 加载完成后立刻清空 liveRun，杜绝双结论
  useEffect(() => {
    if (
      !progress.active &&
      progress.requestId &&
      progress.stopReason !== 'aborted' &&
      agentTranscript.loaded &&
      agentTranscript.loadedKey === transcriptReloadKey
    ) {
      clearStream();
    }
  }, [
    progress.active,
    progress.requestId,
    progress.stopReason,
    agentTranscript.loaded,
    agentTranscript.loadedKey,
    transcriptReloadKey,
    clearStream,
  ]);

  const [tab, setTab] = useState<View>('chat');
  const [chatInput, setChatInput] = useState('');
  const [rawDrawerOpen, setRawDrawerOpen] = useState(false);
  const [externalSeek, setExternalSeek] = useState<{ sequence: number; timestampMs: number }>();
  const [frame, setFrame] = useState<ScreenshotRecord>();
  const [reprocess, setReprocess] = useState(false);
  const [standaloneAsrBusy, setStandaloneAsrBusy] = useState(false);
  const [seenReportVersion, setSeenReportVersion] = useState<number>();
  const [selectedVersion, setSelectedVersion] = useState<number>();
  const [exportTrigger, setExportTrigger] = useState<{ kind: ExportActionKind; seq: number }>();

  // 按 frames 签名缓存 WebP dataUrl，切换 Chat ↔ Report 瞬间 0 闪烁渲染全部截图
  const frameSig = useMemo(() => framesSignature(data.frames), [data.frames]);
  const [cachedAssets, setCachedAssets] = useState<{
    signature: string;
    assets: ReportScreenshotAsset[];
  }>({ signature: '', assets: [] });

  useEffect(() => {
    if (data.frames.length === 0) return;
    if (cachedAssets.signature === frameSig) return;
    let alive = true;
    void prepareReportScreenshots(data.frames, { format: 'webp', includeDataUrl: true })
      .then((prepared) => {
        if (alive) setCachedAssets({ signature: frameSig, assets: prepared });
      })
      .catch(() => {
        if (alive) setCachedAssets({ signature: frameSig, assets: [] });
      });
    return () => {
      alive = false;
    };
  }, [data.frames, frameSig, cachedAssets.signature]);

  const reportAssets = data.frames.length === 0 ? [] : cachedAssets.assets;

  const busy =
    model.progress.active ||
    model.pipeline.active ||
    model.authorizingAsr ||
    model.compacting ||
    standaloneAsrBusy ||
    data.busy ||
    Boolean(model.pendingInstruction);

  const activeProfile = useMemo(
    () => model.profiles.find((item) => item.id === model.profileId),
    [model.profiles, model.profileId],
  );

  const contextMeter: ContextMeterInfo | undefined = useMemo(() => {
    if (!activeProfile) return undefined;
    const hasHistory = agentTranscript.messages.some(
      (msg) => msg.role === 'user' || msg.role === 'assistant',
    );
    const liveUsage = progress.liveRun?.contextUsage ?? progress.contextUsage;
    if (liveUsage && progress.active) {
      return {
        usedTokens: liveUsage.usedTokens,
        budgetTokens: liveUsage.budgetTokens,
        contextWindow: liveUsage.contextWindow,
        ratio: liveUsage.ratio,
        imageCount: liveUsage.imageCount,
        cacheReadTokens: liveUsage.cacheReadTokens,
        canCompact: hasHistory,
        compacting: model.compacting,
      };
    }
    const budget = computeEffectiveInputBudget(activeProfile);
    const { systemMessages, activeMessages } = sliceActiveContextWindow(agentTranscript.messages);
    const stats = estimateMessagesTokens([...systemMessages, ...activeMessages], activeProfile.protocol);
    return {
      usedTokens: stats.totalTokens,
      budgetTokens: budget.effectiveInputBudget,
      contextWindow: budget.contextWindow,
      ratio: budget.effectiveInputBudget > 0 ? stats.totalTokens / budget.effectiveInputBudget : 0,
      imageCount: stats.imageCount,
      cacheReadTokens: liveUsage?.cacheReadTokens ?? 0,
      canCompact: hasHistory,
      compacting: model.compacting,
    };
  }, [
    activeProfile,
    agentTranscript.messages,
    progress.active,
    progress.contextUsage,
    progress.liveRun?.contextUsage,
    model.compacting,
  ]);

  const playback = useSessionRecording(sessionId, rawDrawerOpen);
  const root = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const autoStarted = useRef(false);

  const localSource = asr.draftChanged
    ? asr.source === 'local'
    : model.settings?.asrDefaults.mode === 'local_whisper';
  const localDownload =
    model.pipeline.active && model.pipeline.stage === 'transcribe' && localSource
      ? getLocalWhisperProgressPresentation(asrProgress)
      : undefined;

  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  const currentDocVersion = data.document?.currentVersion;
  const hasReport = Boolean(data.document || data.items.length > 0);
  const hasNewReport =
    tab !== 'report' &&
    currentDocVersion !== undefined &&
    seenReportVersion !== undefined &&
    currentDocVersion > seenReportVersion;

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    element.classList.remove('workbench-panel-enter');
    void element.offsetWidth;
    element.classList.add('workbench-panel-enter');
  }, [tab]);

  useEffect(() => {
    if (
      !handoff ||
      autoStarted.current ||
      model.settings?.autoProcessOnFinish !== 'auto' ||
      !model.profileId ||
      !data.session
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      setSeenReportVersion(data.document?.currentVersion ?? 0);
      setTab('chat');
      void model.startPipeline('', { nativeVideoPreferred: false });
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, model.settings?.autoProcessOnFinish, model.profileId, data.session?.id]);

  const reportCard: ReportCardSummary | undefined = useMemo(() => {
    if (!data.session || !data.document) return undefined;
    const report = resolveSessionReport({
      session: data.session,
      document: data.document,
      items: data.items,
    });
    const hero = getHeroBlock(report);
    return {
      title: hero.title,
      subtitle: hero.subtitle,
      version: data.document.currentVersion,
      blockCount: report.blocks.length,
    };
  }, [data.session, data.document, data.items]);

  function switchTab(next: View) {
    setTab(next);
    if (next === 'report' && currentDocVersion !== undefined) {
      setSeenReportVersion(currentDocVersion);
    }
  }

  function triggerExport(kind: ExportActionKind) {
    setExportTrigger((prev) => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
  }

  function handleSeekVideoFromReport(timestampMs: number) {
    setRawDrawerOpen(true);
    setExternalSeek((prev) => ({ sequence: (prev?.sequence ?? 0) + 1, timestampMs }));
  }

  function startGenerate(skillId?: string) {
    if (skillId && skillId !== model.templateId) {
      model.setTemplateId(skillId);
    }
    const draft = prepareWorkbenchAsrDraft(
      { sessionId, ...asr },
      asr.draftChanged,
      asr.settingsReady && asr.sourceReady,
      asr.profile?.baseUrl,
    );
    if (!draft.ok) {
      notify(draft.error, 'warning');
      setRawDrawerOpen(true);
      return;
    }
    onAnalysisStart?.();
    setSeenReportVersion(currentDocVersion ?? 0);
    setSelectedVersion(undefined);
    setTab('chat');
    void model.startPipeline('', { nativeVideoPreferred: false, reprocess }, draft, skillId);
  }

  function sendChat() {
    const current = chatInput.trim();
    if (busy || !current) return;
    setChatInput('');
    const mode = data.document ? 'chat' : 'pipeline';
    if (mode === 'pipeline') {
      const draft = prepareWorkbenchAsrDraft(
        { sessionId, ...asr },
        asr.draftChanged,
        asr.settingsReady && asr.sourceReady,
        asr.profile?.baseUrl,
      );
      if (!draft.ok) {
        notify(draft.error, 'warning');
        setChatInput(current);
        setRawDrawerOpen(true);
        return;
      }
      onAnalysisStart?.();
      setSeenReportVersion(currentDocVersion ?? 0);
      setSelectedVersion(undefined);
      void model.startPipeline(current, { nativeVideoPreferred: false, reprocess }, draft);
      return;
    }
    setSeenReportVersion(currentDocVersion ?? 0);
    setSelectedVersion(undefined);
    void model.request('chat', current).catch((error: unknown) => {
      setChatInput(current);
      const msg = humanizeError(error instanceof Error ? error.message : '对话发送失败');
      notify(msg, /停止|取消/.test(msg) ? 'warning' : 'error');
    });
  }

  function chooseTemplate(id: string) {
    model.setTemplateId(id);
    void updateSettings({ defaultOutputTemplateId: id }).catch(() =>
      notify('默认 Skill 保存失败', 'error'),
    );
  }

  const processingText = model.authorizingAsr
    ? '正在等待语音转写授权…'
    : model.pipeline.active
      ? model.pipeline.message || '正在分析录屏语音与关键画面…'
      : standaloneAsrBusy
        ? '正在重新转写语音…'
        : undefined;

  return (
    <section
      ref={root}
      tabIndex={0}
      className="workbench-shell flex min-h-0 flex-1 flex-col"
      aria-label="工作台"
    >
      <WorkbenchHeader
        sessionId={sessionId}
        title={data.session?.title ?? title}
        onBack={onBack}
        onRename={onRename}
        view={tab}
        storage={data.storage}
        documentVersion={data.document?.currentVersion}
        selectedVersion={selectedVersion}
        hasReport={hasReport}
        agentRunning={progress.active || model.pipeline.active}
        hasNewReport={hasNewReport}
        rawDrawerOpen={rawDrawerOpen}
        exportTrigger={exportTrigger}
        onToggleRawDrawer={() => setRawDrawerOpen((open) => !open)}
        onView={switchTab}
        onStatus={notify}
      />

      {localDownload && (
        <div className="workbench-whisper-bar">
          <span role="status">{localDownload.label}</span>
          <progress
            className="w-full"
            aria-label="本地 Whisper 模型下载进度"
            max={100}
            value={localDownload.percent}
          />
          <button
            type="button"
            className="btn btn-ghost btn-xs justify-self-start underline"
            onClick={() =>
              void chrome.tabs.create({ url: chrome.runtime.getURL('options.html') + '#asr' })
            }
          >
            改用云端转写
          </button>
        </div>
      )}

      {toast && (
        <div className="workbench-toast" data-tone={toast.tone} role="status" aria-live="polite">
          <span>{toast.text}</span>
          <button
            type="button"
            className="workbench-toast-close"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}

      <div
        ref={panel}
        role="tabpanel"
        id={`workbench-panel-${sessionId}`}
        aria-labelledby={`workbench-tab-${sessionId}-${tab}`}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {tab === 'chat' ? (
          <CopilotView
            messages={agentTranscript.messages}
            legacy={data.messages}
            tools={progress.tools}
            live={progress}
            value={chatInput}
            onChange={setChatInput}
            onSend={sendChat}
            onQuickGenerate={startGenerate}
            onSteer={model.steer}
            onFollowUp={model.followUp}
            onStop={model.stop}
            onUndo={model.undoRemote}
            onCompactContext={(focus) => void model.compactContext(focus)}
            contextMeter={contextMeter}
            recoverableRun={model.recovery.recoverableRun}
            checkpoints={model.recovery.checkpoints}
            onResumeRun={(runId) => void model.resumeRun(runId)}
            onDiscardRun={(runId) => void model.discardRun(runId)}
            onRewindCheckpoint={(cpId) => void model.rewindToCheckpoint(cpId)}
            onEditAndResend={(cpId, text) => {
              void model.rewindToCheckpoint(cpId).then((ok) => {
                if (ok) setChatInput(text);
              });
            }}
            onRetryLastFailed={
              model.lastFailed
                ? () => {
                    const failed = model.lastFailed!;
                    if (failed.mode === 'chat' && data.document) {
                      void model.request('chat', failed.instruction).catch((error: unknown) => {
                        const msg = humanizeError(error instanceof Error ? error.message : '重试失败');
                        notify(msg, 'error');
                      });
                    } else {
                      startGenerate();
                    }
                  }
                : undefined
            }
            onJump={switchTab}
            onOpenFullscreen={() => triggerExport('fullscreen')}
            onCopyAiHandoff={() => triggerExport('ai-handoff')}
            onDownloadHtml={() => triggerExport('html')}
            busy={busy}
            readyToGenerate={Boolean(model.profileId && data.storage)}
            materialText={materialSummary({
              durationMs: data.session?.durationMs,
              transcripts: data.transcripts.length,
              frames: data.frames.length,
              events: data.events.length,
              transcribed: data.transcripts.length > 0,
            })}
            processingText={processingText}
            reportCard={reportCard}
            model={{
              id: model.profileId,
              options: model.profiles
                .filter(({ builtIn }) => !builtIn)
                .map(({ id, profileName }) => ({ id, label: profileName })),
              onChange: model.setProfileId,
            }}
            template={{
              id: model.templateId,
              options: model.templates.map(({ id, name }) => ({ id, label: name })),
              onChange: chooseTemplate,
            }}
          />
        ) : (
          <ReportPreview
            session={data.session}
            document={data.document}
            items={data.items}
            events={data.events}
            assets={reportAssets}
            selectedVersion={selectedVersion}
            onSelectVersion={setSelectedVersion}
            onRestoreVersion={(ver) => {
              void data.restoreVersion(ver).then(() => setSelectedVersion(undefined));
            }}
            onGoToChat={() => switchTab('chat')}
            onOpenFullscreen={(version, theme) => {
              openReportViewerTab(sessionId, { version, theme });
              notify('已在新标签页全屏打开报告', 'success');
            }}
            onCopyAiHandoff={() => triggerExport('ai-handoff')}
            onDownloadHtml={() => triggerExport('html')}
            onSeekVideo={handleSeekVideoFromReport}
          />
        )}
      </div>

      <RawAssetsDrawer
        open={rawDrawerOpen}
        sessionId={sessionId}
        session={data.session}
        document={data.document}
        artifacts={data}
        frames={data.frames}
        playback={playback}
        externalSeek={externalSeek}
        asr={asr}
        asrProgress={asrProgress}
        reprocess={reprocess}
        onReprocessChange={setReprocess}
        busy={busy}
        onClose={() => setRawDrawerOpen(false)}
        onOpenFrame={setFrame}
        onAddFrame={(time) => void data.addFrame(time)}
        onDeleteFrame={(id) => void data.removeFrame(id)}
        onUpdateTranscript={(id, text) => data.editTranscript(id, text)}
        onAnalysisStart={onAnalysisStart}
        onAnalysisProcessed={() => {
          void data.refresh();
          onAnalysisProcessed?.();
        }}
        onStatus={notify}
        onStandaloneAsrBusy={setStandaloneAsrBusy}
      />

      {frame && data.storage && (
        <ScreenshotEditorModal
          key={frame.id}
          frame={frame}
          storage={data.storage}
          onClose={() => setFrame(undefined)}
          onSaved={(updated) => {
            setFrame(updated);
            void data.refresh();
          }}
        />
      )}
    </section>
  );
}

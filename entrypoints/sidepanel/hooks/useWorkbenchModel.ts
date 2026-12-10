import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_OUTPUT_TEMPLATE_ID,
  listOutputTemplates,
} from '../../../src/ai/outputTemplates';
import {
  ModelProfilesResultSchema,
  WorkbenchCompactResponseSchema,
  WorkbenchRecoveryStateSchema,
  WorkbenchResponseSchema,
  type ModelProfileSummary,
  type WorkbenchRecoveryState,
} from '../../../src/shared/analysisProtocol';
import { humanizeError } from '../../../src/shared/humanizeToolUi';
import { makeEnvelope } from '../../../src/shared/protocol';
import type { WorkbenchPipelineRequest } from '../../../src/shared/workbenchStreamProtocol';
import { getSettings, selectModelProfileId, type Settings } from '../../../src/storage/settings';
import type {
  GeneratedDocument,
  OutputTemplatePreset,
  StructuredItem,
} from '../../../src/types/schema';
import type { WorkbenchAsrDraft } from '../analysisRequest';
import { useWorkbenchStream } from './useWorkbenchStream';

const undoStorageKey = (sessionId: string) => `wl:workbenchUndo:${sessionId}`;

export function workbenchTemplateSelection(
  templates: OutputTemplatePreset[],
  preference?: string,
  explicit?: string,
  recorded?: { id: string; snapshot?: OutputTemplatePreset },
) {
  const snapshot = recorded?.snapshot;
  const options = snapshot
    ? [...templates.filter(({ id }) => id !== snapshot.id), snapshot]
    : templates;
  const selectedId =
    [explicit, recorded?.id, preference].find(
      (candidate) => candidate && options.some(({ id }) => id === candidate),
    ) ??
    options[0]?.id ??
    DEFAULT_OUTPUT_TEMPLATE_ID;
  return { selectedId, options };
}

export function useWorkbenchModel(
  sessionId: string,
  refresh: () => Promise<{ items: StructuredItem[]; document?: GeneratedDocument } | undefined>,
  onStatus: (value: string, tone?: 'info' | 'success' | 'warning' | 'error') => void,
  recordedTemplateId?: string,
  recordedTemplate?: OutputTemplatePreset,
  before?: { items: StructuredItem[]; document?: GeneratedDocument },
) {
  // 不在中途 records_changed 时反复全量查未落库的 IDB，仅在 done 落盘后精准刷新 1 次
  const stream = useWorkbenchStream(sessionId);
  const [profiles, setProfiles] = useState<ModelProfileSummary[]>([]);
  const [registry, setTemplates] = useState<OutputTemplatePreset[]>([]);
  const [settings, setSettings] = useState<Settings>();
  const [profileId, setProfileId] = useState('');
  const [explicitTemplateId, setTemplateId] = useState<string>();
  const [pendingInstruction, setPendingInstruction] = useState('');
  const [canUndo, setCanUndo] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compactionSeq, setCompactionSeq] = useState(0);
  const [recovery, setRecovery] = useState<WorkbenchRecoveryState>({ checkpoints: [] });
  const [lastFailed, setLastFailed] = useState<{ mode: 'chat' | 'pipeline'; instruction: string }>();
  const [pipelineComplete, setPipelineComplete] = useState(false);
  const [authorizingAsr, setAuthorizingAsr] = useState(false);
  const requestLock = useRef(false);
  const pendingAsrPermission = useRef<AbortController | undefined>(undefined);

  const { selectedId: templateId, options: templates } = useMemo(
    () =>
      workbenchTemplateSelection(
        registry,
        settings?.defaultOutputTemplateId,
        explicitTemplateId,
        recordedTemplateId ? { id: recordedTemplateId, snapshot: recordedTemplate } : undefined,
      ),
    [
      registry,
      settings?.defaultOutputTemplateId,
      explicitTemplateId,
      recordedTemplateId,
      recordedTemplate,
    ],
  );

  const refreshRecovery = useRef(async () => {
    try {
      const raw = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'get-workbench-recovery', { sessionId }),
      );
      const parsed = WorkbenchRecoveryStateSchema.safeParse(raw);
      if (parsed.success) setRecovery(parsed.data);
    } catch {
      // ignore if recovery endpoint unavailable
    }
  });

  useEffect(() => {
    let alive = true;
    refreshRecovery.current = async () => {
      try {
        const raw = await chrome.runtime.sendMessage(
          makeEnvelope('wl/panel', 'get-workbench-recovery', { sessionId }),
        );
        const parsed = WorkbenchRecoveryStateSchema.safeParse(raw);
        if (alive && parsed.success) setRecovery(parsed.data);
      } catch {
        // ignore
      }
    };
    void refreshRecovery.current();
    // Auto-reattach if an Agent run was kept alive in Background during Side Panel close/reopen
    void stream.attach().then((res) => {
      if (!alive || !res) return;
      if (res.ok) {
        void refresh();
        onStatus('已重新接管并完成后台任务', 'success');
      } else {
        onStatus(humanizeError(res.error), 'error');
      }
      void refreshRecovery.current();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 初始化及切换会话时，从 chrome.storage.session 恢复 canUndo 状态
  useEffect(() => {
    let active = true;
    const key = undoStorageKey(sessionId);
    const readSessionUndo = async () => {
      try {
        const stored = await chrome.storage?.session?.get?.(key);
        if (active) setCanUndo(Boolean(stored && stored[key]));
      } catch {
        if (active) setCanUndo(false);
      }
    };
    void readSessionUndo();
    return () => {
      active = false;
    };
  }, [sessionId]);

  useEffect(() => {
    let current = true;
    const refreshSettings = () => {
      void Promise.all([
        chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'list-model-profiles', {})),
        listOutputTemplates(),
        getSettings(),
      ])
        .then(([result, storeTemplates, storeSettings]) => {
          if (!current) return;
          const parsed = ModelProfilesResultSchema.safeParse(result);
          const nextProfiles = parsed.success ? parsed.data : [];
          setProfiles(nextProfiles);
          setProfileId((choice) =>
            selectModelProfileId(nextProfiles, storeSettings.defaultModelProfileId, choice),
          );
          setTemplates(storeTemplates);
          setSettings(storeSettings);
        })
        .catch(() => {
          if (current) onStatus('无法读取模型与 Skill 配置', 'error');
        });
    };
    refreshSettings();
    window.addEventListener('focus', refreshSettings);
    return () => {
      current = false;
      window.removeEventListener('focus', refreshSettings);
    };
  }, [onStatus]);

  useEffect(
    () => () => {
      pendingAsrPermission.current?.abort(new Error('已停止生成'));
    },
    [sessionId],
  );

  async function request(
    mode: 'organize' | 'chat' | 'pipeline',
    instruction: string,
    media?: Pick<
      WorkbenchPipelineRequest,
      'nativeVideoPreferred' | 'publicVideoUrl' | 'reprocess' | 'asrSource' | 'asrRedact'
    >,
    asrOrigin?: string,
    overrideTemplateId?: string,
  ) {
    if (requestLock.current) return;
    if (!profileId) throw new Error('请先在设置中配置模型连接');
    requestLock.current = true;
    if (mode === 'chat') setPendingInstruction(instruction);
    try {
      if (asrOrigin) {
        const permission = new AbortController();
        pendingAsrPermission.current = permission;
        setAuthorizingAsr(true);
        const allowed = await chrome.permissions.request({ origins: [asrOrigin] });
        permission.signal.throwIfAborted();
        pendingAsrPermission.current = undefined;
        setAuthorizingAsr(false);
        if (!allowed) throw new Error('请授权访问转写服务域名后重试');
      }
      const requestId = crypto.randomUUID();
      const chosenTemplate = overrideTemplateId || templateId;
      const chosenTemplateName =
        templates.find((item) => item.id === chosenTemplate)?.name ?? '智能识别';
      const cleanInstruction = instruction.trim();
      const optimisticUserDisplay =
        cleanInstruction || `生成「${chosenTemplateName}」报告`;
      const payload = {
        sessionId,
        profileId,
        templateId: chosenTemplate,
        instruction: cleanInstruction,
        ...media,
      };
      const response = await stream.start(
        { type: 'start', mode, requestId, payload },
        optimisticUserDisplay,
      );
      if (!response.ok) {
        setLastFailed({ mode: mode === 'chat' ? 'chat' : 'pipeline', instruction: cleanInstruction });
        throw new Error(response.error);
      }
      setLastFailed(undefined);
      const after = await refresh();
      setCanUndo(response.undoAvailable === true);
      const docUpdated =
        after?.document?.currentVersion !== before?.document?.currentVersion;
      onStatus(
        docUpdated ? '报告已更新' : mode === 'chat' ? '回复已保存' : '报告生成完成',
        'success',
      );
    } finally {
      requestLock.current = false;
      pendingAsrPermission.current = undefined;
      setPendingInstruction('');
      setAuthorizingAsr(false);
      void refreshRecovery.current();
    }
  }

  async function startPipeline(
    instruction: string,
    media: { nativeVideoPreferred: boolean; publicVideoUrl?: string; reprocess?: boolean },
    draft?: WorkbenchAsrDraft,
    overrideTemplateId?: string,
  ) {
    if (stream.progress.active || requestLock.current) return;
    setPipelineComplete(false);
    try {
      if (draft && !draft.ok) throw new Error(draft.error);
      await request(
        'pipeline',
        instruction,
        {
          ...media,
          asrSource: draft?.source,
          asrRedact: draft?.redact,
        },
        draft?.origin,
        overrideTemplateId,
      );
      setPipelineComplete(true);
    } catch (error) {
      const msg = humanizeError(error instanceof Error ? error.message : '报告生成失败');
      const tone = /停止|取消/.test(msg) ? 'warning' : 'error';
      onStatus(msg, tone);
    }
  }

  const pipeline = {
    active: stream.progress.active && Boolean(stream.progress.stage),
    message: stream.progress.stage ? stream.progress.message : '',
    stage: stream.progress.stage,
    complete: pipelineComplete,
  };

  function stop() {
    pendingAsrPermission.current?.abort(new Error('已停止生成'));
    stream.stop();
  }

  async function undoRemote() {
    try {
      const raw = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'undo-workbench', { sessionId }),
      );
      const result = WorkbenchResponseSchema.safeParse(raw);
      if (!result.success || !result.data.ok) {
        throw new Error(result.success && !result.data.ok ? result.data.error : '撤销失败');
      }
      setCanUndo(false);
      stream.clear();
      await refresh();
      onStatus('已撤回本轮修改', 'success');
    } catch (error) {
      onStatus(humanizeError(error instanceof Error ? error.message : '撤销失败'), 'error');
    }
  }

  async function compactContext(focusInstruction?: string) {
    if (compacting || stream.progress.active || requestLock.current) return;
    if (!profileId) {
      onStatus('请先配置模型连接后再压缩上下文', 'warning');
      return;
    }
    setCompacting(true);
    try {
      const raw = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'compact-workbench-context', {
          sessionId,
          profileId,
          ...(focusInstruction?.trim() ? { focusInstruction: focusInstruction.trim() } : {}),
        }),
      );
      const parsed = WorkbenchCompactResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ok) {
        throw new Error(parsed.success && !parsed.data.ok ? parsed.data.error : '上下文压缩失败');
      }
      setCompactionSeq((seq) => seq + 1);
      const savedK =
        parsed.data.savedTokens >= 1_000
          ? `${(parsed.data.savedTokens / 1_000).toFixed(1)}K`
          : `${parsed.data.savedTokens}`;
      onStatus(
        `已完成上下文压缩（折叠 ${parsed.data.compactedCount} 条消息，节省约 ${savedK} tokens）`,
        'success',
      );
    } catch (error) {
      onStatus(humanizeError(error instanceof Error ? error.message : '上下文压缩失败'), 'error');
    } finally {
      setCompacting(false);
    }
  }

  async function resumeRun(runId: string) {
    if (requestLock.current || stream.progress.active) return;
    requestLock.current = true;
    try {
      const requestId = crypto.randomUUID();
      const response = await stream.start(
        {
          type: 'start',
          mode: 'resume',
          requestId,
          payload: { sessionId, runId, ...(profileId ? { profileId } : {}) },
        },
        '从上次断点继续执行',
      );
      if (!response.ok) throw new Error(response.error);
      setLastFailed(undefined);
      await refresh();
      setCanUndo(response.undoAvailable === true);
      onStatus('已从断点恢复并完成构建', 'success');
    } catch (error) {
      const msg = humanizeError(error instanceof Error ? error.message : '断点恢复失败');
      onStatus(msg, /停止|取消/.test(msg) ? 'warning' : 'error');
    } finally {
      requestLock.current = false;
      void refreshRecovery.current();
    }
  }

  async function discardRun(runId: string) {
    try {
      await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'discard-workbench-run', { sessionId, runId }),
      );
      setLastFailed(undefined);
      await refreshRecovery.current();
      onStatus('已丢弃未完成的草稿断点', 'info');
    } catch {
      onStatus('丢弃断点失败，请重试', 'error');
    }
  }

  async function rewindToCheckpoint(checkpointId: string): Promise<boolean> {
    if (requestLock.current || stream.progress.active) return false;
    try {
      const raw = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'rewind-workbench-checkpoint', { sessionId, checkpointId }),
      );
      const parsed = WorkbenchResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ok) {
        throw new Error(parsed.success && !parsed.data.ok ? parsed.data.error : '回溯失败');
      }
      setCanUndo(false);
      setLastFailed(undefined);
      stream.clear();
      setCompactionSeq((seq) => seq + 1);
      await refresh();
      await refreshRecovery.current();
      onStatus('已回溯至所选历史检查点（对话与报告已同步恢复）', 'success');
      return true;
    } catch (error) {
      onStatus(humanizeError(error instanceof Error ? error.message : '回溯失败'), 'error');
      return false;
    }
  }

  return {
    settings,
    profiles,
    templates,
    profileId,
    templateId,
    setProfileId,
    setTemplateId,
    progress: stream.progress,
    pipeline,
    authorizingAsr,
    pendingInstruction,
    compacting,
    compactionSeq,
    recovery,
    lastFailed,
    request,
    startPipeline,
    stop,
    steer: (message: string) => stream.steer(message),
    followUp: (message: string) => stream.followUp(message),
    clearStream: stream.clear,
    compactContext,
    resumeRun,
    discardRun,
    rewindToCheckpoint,
    undoRemote: canUndo ? undoRemote : undefined,
  };
}

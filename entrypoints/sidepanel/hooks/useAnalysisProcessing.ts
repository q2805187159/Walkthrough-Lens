import { useEffect, useState, type FormEvent } from 'react';
import { clearLocalWhisperCache } from '../../../src/asr/whisperCache';
import { createContactSheets } from '../../../src/media/contactSheet';
import { AnalysisResultSchema, endpointOriginPattern } from '../../../src/shared/analysisProtocol';
import { makeEnvelope } from '../../../src/shared/protocol';
import { getPresentationBlob } from '../../../src/shared/screenshotPresentation';
import {
  createStorage, listScreenshotsBySession, listTranscriptsBySession, openWalkthroughDB,
  type ScreenshotRecord,
} from '../../../src/storage/db';
import type { TranscriptSegment } from '../../../src/types/schema';
import { buildAnalysisRequest, canStartAsrProcessing, requiresAsrOriginPermission } from '../analysisRequest';
import type { useAnalysisSources } from './useAnalysisSources';

async function loadArtifacts(sessionId: string) {
  const storage = createStorage(await openWalkthroughDB());
  try {
    const [segments, allFrames] = await Promise.all([
      listTranscriptsBySession(storage, sessionId),
      listScreenshotsBySession(storage, sessionId),
    ]);
    const frames = allFrames.filter(
      (frame) => frame.generatedKeyframe && frame.compressed,
    );
    return { segments, frames };
  } finally {
    storage.db.close();
  }
}

const EMPTY_ARTIFACTS: { segments: TranscriptSegment[]; frames: ScreenshotRecord[] } = {
  segments: [],
  frames: [],
};

export function useAnalysisProcessing(
  sessionId: string,
  settings: ReturnType<typeof useAnalysisSources>,
  onStart: () => void,
  onProcessed: () => void,
  onBusyChange?: (value: boolean) => void,
) {
  const [busy, setBusy] = useState(false);
  const [processingStep, setProcessingStep] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [artifacts, setArtifacts] = useState(EMPTY_ARTIFACTS);
  const [columns, setColumns] = useState<2 | 3>(2);
  const [storyboards, setStoryboards] = useState<Blob[]>([]);
  const { source, provider, profileId, profile, baseUrl, modelId, apiKey, redact, settingsReady, sourceReady } = settings;

  useEffect(() => {
    let mounted = true;
    void loadArtifacts(sessionId).then(
      (result) => {
        if (mounted) setArtifacts(result);
      },
      () => {
        if (mounted) setError('无法读取处理结果');
      },
    );
    return () => { mounted = false; };
  }, [sessionId]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canStartAsrProcessing(settingsReady, sourceReady)) {
      setError('正在读取转写设置，请稍后重试');
      return;
    }
    const request = buildAnalysisRequest({
      sessionId,
      source,
      redact,
      provider,
      baseUrl,
      modelId,
      profileId,
      apiKey,
    });
    if (!request.success) {
      setError('请填写有效的 Base URL 和模型 ID，或选择一个主模型配置');
      return;
    }
    setBusy(true);
    onBusyChange?.(true);
    setProcessingStep(1);
    setStatus(source === 'local' ? '正在准备本地音频…' : '等待云端授权…');
    setError('');
    let keepalive: number | undefined;
    try {
      if (requiresAsrOriginPermission(request.data.source)) {
        const origin = endpointOriginPattern(
          source === 'profile' ? (profile?.baseUrl ?? '') : baseUrl,
        );
        if (!(await chrome.permissions.request({ origins: [origin] }))) {
          throw new Error('请授权访问所选 ASR 服务的域名后重试');
        }
      }
      onStart();
      setProcessingStep(2);
      keepalive = window.setInterval(() => {
        void chrome.runtime
          .sendMessage(makeEnvelope('wl/panel', 'analysis-keepalive', {}))
          .catch(() => undefined);
      }, 20_000);
      const raw: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'process-session', request.data),
      );
      setProcessingStep(3);
      const result = AnalysisResultSchema.safeParse(raw);
      if (!result.success) throw new Error('处理连接已中断，请重试');
      if (!result.data.ok) throw new Error(result.data.error);
      setArtifacts(await loadArtifacts(sessionId));
      setStoryboards([]);
      setStatus('处理完成');
      setProcessingStep(4);
      onProcessed();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '处理失败，请重试');
      setStatus('');
    } finally {
      window.clearInterval(keepalive);
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  async function clearCache() {
    try {
      setError('');
      setStatus(
        (await clearLocalWhisperCache())
          ? 'Whisper 模型缓存已清空'
          : '尚无 Whisper 模型缓存',
      );
    } catch {
      setError('无法清空 Whisper 模型缓存');
    }
  }

  async function generateStoryboards() {
    setBusy(true);
    setError('');
    const frames = artifacts.frames.flatMap((frame) =>
      frame.compressed && frame.frameNumber !== undefined
        ? [{ ...frame, image: getPresentationBlob(frame), frameNumber: frame.frameNumber }]
        : [],
    );
    try {
      setStoryboards(await createContactSheets(frames, columns));
    } catch {
      setError('生成故事板失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return {
    settings, start, clearCache, generateStoryboards, setColumns,
    busy, processingStep, status, error, artifacts, columns, storyboards,
  };
}

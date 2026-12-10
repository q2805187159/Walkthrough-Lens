import { AnalysisRequestSchema, endpointOriginPattern, type AnalysisRequest, type AsrProgress } from '../../src/shared/analysisProtocol';
import type { AsrPreset } from '../../src/asr/presets';

export type AsrSource = 'independent' | 'profile' | 'local';
type AsrRequestInput = {
  sessionId: string;
  source: AsrSource;
  redact: boolean;
  provider: AsrPreset;
  baseUrl: string;
  modelId: string;
  profileId: string;
  apiKey: string;
};

export function sourceForStoredAsrMode(mode: 'cloud' | 'reuse_profile' | 'local_whisper'): AsrSource {
  if (mode === 'reuse_profile') return 'profile';
  if (mode === 'local_whisper') return 'local';
  return 'independent';
}

export function buildAnalysisRequest(input: AsrRequestInput) {
  return AnalysisRequestSchema.safeParse({
    sessionId: input.sessionId,
    redact: input.redact,
    source:
      input.source === 'local'
        ? { kind: 'local' }
        : input.source === 'profile'
          ? { kind: 'profile', profileId: input.profileId, modelId: input.modelId }
          : {
              kind: 'independent',
              baseUrl: input.baseUrl,
              modelId: input.modelId,
              apiKey: input.apiKey.trim() || undefined,
              protocol: input.provider === 'gemini' ? 'google_gemini' : 'openai_compatible',
            },
  });
}

export function requiresAsrOriginPermission(source: AnalysisRequest['source']): boolean {
  return source.kind !== 'local';
}

export type WorkbenchAsrDraft =
  | { ok: true; source?: AnalysisRequest['source']; origin?: string; redact?: boolean }
  | { ok: false; error: string };

export function prepareWorkbenchAsrDraft(
  input: AsrRequestInput,
  changed: boolean,
  ready: boolean,
  profileBaseUrl?: string,
): WorkbenchAsrDraft {
  if (!changed) return { ok: true };
  if (!ready) return { ok: false, error: '正在读取转写设置，请稍后重试' };
  const request = buildAnalysisRequest(input);
  if (!request.success) return { ok: false, error: '请填写有效的转写服务地址与模型 ID，或选择已保存的连接' };
  const { source, redact } = request.data;
  if (source.kind === 'local') return { ok: true, source, redact };
  try {
    const origin = endpointOriginPattern(source.kind === 'profile' ? profileBaseUrl ?? '' : source.baseUrl);
    return { ok: true, origin, source, redact };
  } catch {
    return { ok: false, error: '所选转写连接的服务地址无效，请重新选择' };
  }
}

export function getLocalWhisperProgressPresentation(
  progress?: Pick<AsrProgress, 'progress' | 'file' | 'phase'>,
): { label: string; percent?: number } {
  const transcribing = progress?.phase === 'transcribing';
  if (progress?.progress !== undefined && Number.isFinite(progress.progress)) {
    const percent = Math.max(0, Math.min(100, Math.round(progress.progress)));
    return { label: `${transcribing ? '正在本地转写' : '正在下载本地 Whisper 模型'} · ${percent}%`, percent };
  }
  if (transcribing) return { label: '正在本地转写…' };
  if (progress?.file) return { label: '正在读取本地 Whisper 模型文件…' };
  return { label: '正在准备本地 Whisper 模型…' };
}

export function canStartAsrProcessing(settingsReady: boolean, sourceReady: boolean): boolean {
  return settingsReady && sourceReady;
}

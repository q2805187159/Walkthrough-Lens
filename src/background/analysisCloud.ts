import { transcribeCloud } from '../asr/cloud';
import type { CloudAsrConfig } from '../asr/types';
import { ASR_PRESETS, defaultReuseAsrModelId } from '../asr/presets';
import {
  endpointOriginPattern,
  type AnalysisRequest,
  type PreparedAudio,
} from '../shared/analysisProtocol';
import { mergeChunksToBlob } from '../media/blobMerge';
import { listMediaChunks, type Storage } from '../storage/db';
import { getModelRoleAssignments, getModelRolesEnabled, listModelProfiles } from '../storage/modelProfiles';
import { getSettings } from '../storage/settings';
import type { TranscriptSegment, WalkthroughSession } from '../types/schema';

type CloudSource = Exclude<AnalysisRequest['source'], { kind: 'local' }>;
// Chrome can stop an extension service worker after 30 s waiting for fetch response headers.
const SW_ASR_REQUEST_TIMEOUT = { timeoutMs: 25_000 };

export async function resolveAsrDefaults(): Promise<Pick<AnalysisRequest, 'source' | 'redact'>> {
  const settings = await getSettings();
  const asr = settings.asrDefaults;
  let source: AnalysisRequest['source'] = { kind: 'local' };
  if (asr.mode === 'cloud') {
    source = {
      kind: 'independent', protocol: asr.preset === 'custom' ? 'openai_compatible' : ASR_PRESETS[asr.preset].protocol,
      baseUrl: asr.baseUrl, apiKey: asr.apiKey, modelId: asr.modelId,
    };
  } else if (asr.mode === 'reuse_profile') {
    const roleId = await getModelRolesEnabled() ? (await getModelRoleAssignments()).asr : undefined;
    const profileId = asr.profileId ?? roleId ?? settings.defaultModelProfileId;
    if (!profileId) throw new Error('请在设置中选择用于转写的模型连接');
    const profile = (await listModelProfiles()).find(({ id, builtIn }) => id === profileId && !builtIn);
    if (!profile) throw new Error('已保存的转写模型连接不存在，请在设置中重新选择');
    const presetModelId = asr.preset === 'custom' ? undefined : ASR_PRESETS[asr.preset].modelId;
    const legacyCustomModel = asr.modelId && asr.modelId !== presetModelId ? asr.modelId : undefined;
    const modelId = asr.reuseModelId?.trim() || legacyCustomModel || defaultReuseAsrModelId(profile);
    source = { kind: 'profile', modelId, profileId };
  }
  return { redact: settings.privacyRedactionEnabled, source };
}

export async function transcribeCloudSession(
  storage: Storage,
  session: WalkthroughSession,
  request: AnalysisRequest & { source: CloudSource },
  hasPermission: (origin: string) => Promise<boolean>,
  prepareWav: (maxDurationMs: number) => Promise<PreparedAudio>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const network = {
    ...SW_ASR_REQUEST_TIMEOUT,
    fetch: (url: RequestInfo | URL, init?: RequestInit) => {
      signal?.throwIfAborted();
      const requestSignal = signal && init?.signal ? AbortSignal.any([signal, init.signal]) : signal ?? init?.signal;
      return fetch(url, { ...init, signal: requestSignal });
    },
  };
  let config: CloudAsrConfig;
  if (request.source.kind === 'independent') {
    config = request.source;
  } else {
    const { profileId, modelId } = request.source;
    const profile = (await listModelProfiles()).find(({ id }) => id === profileId);
    if (!profile) throw new Error('所选主模型配置已不存在');
    config = {
      protocol:
        profile.protocol === 'google_gemini' ? 'google_gemini' : 'openai_compatible',
      baseUrl: profile.baseUrl,
      modelId,
      apiKey: profile.apiKey,
      customHeaders: profile.customHeaders,
    };
  }
  if (!(await hasPermission(endpointOriginPattern(config.baseUrl)))) {
    throw new Error('请先授权访问所选 ASR 服务的域名');
  }
  const chunks = await listMediaChunks(storage, session.id, 'mic');
  if (chunks.length === 0) throw new Error('这段录制没有独立麦克风轨。请选择本地转写。');
  const input = {
    sessionId: session.id,
    prompt: session.userGoalPrompt,
    redact: request.redact,
  };
  const glm = /^glm-asr(?:-|$)/i.test(config.modelId);
  if (config.protocol !== 'google_gemini' && !glm) {
    return transcribeCloud(
      config,
      {
        ...input,
        audio: mergeChunksToBlob(chunks).blob,
        durationMs: session.durationMs,
      },
      network,
    );
  }

  // GLM accepts up to 30 s. Bound Gemini audio length to keep generation latency manageable.
  const maxDurationMs = glm ? 29_000 : 60_000;
  const segments: TranscriptSegment[] = [];
  for (const part of await prepareWav(maxDurationMs)) {
    const wav = await fetch(part.url, { signal });
    if (!wav.ok) throw new Error('无法读取转换后的 WAV');
    const result = await transcribeCloud(
      config,
      {
        ...input,
        audio: await wav.blob(),
        durationMs: part.durationMs,
      },
      network,
    );
    segments.push(
      ...result.map((segment) => ({
        ...segment,
        startMs: segment.startMs + part.startMs,
        endMs: segment.endMs + part.startMs,
        words: segment.words?.map((word) => ({
          ...word,
          startMs: word.startMs + part.startMs,
          endMs: word.endMs + part.startMs,
        })),
      })),
    );
  }
  return segments;
}

export async function listAsrProfiles() {
  return (await listModelProfiles()).map(
    ({ id, profileName, baseUrl, protocol, modelId }) => ({
      id,
      profileName,
      baseUrl,
      protocol,
      modelId,
    }),
  );
}

import { z } from 'zod';
import { transcribeCloud } from '../asr/cloud';
import type { CloudAsrConfig } from '../asr/types';
import { listModelProfiles } from '../storage/modelProfiles';
import { AnalysisRequestSchema, endpointOriginPattern } from '../shared/analysisProtocol';
import { redactSensitiveText } from '../privacy/redactor';

const SourceSchema = z.union([
  AnalysisRequestSchema.shape.source.options[1],
  AnalysisRequestSchema.shape.source.options[2],
]);
export const SettingsAsrTestRequestSchema = z.object({
  source: SourceSchema,
  audioData: z.base64().max(150_000),
  mimeType: z.literal('audio/wav'),
});

interface SettingsAsrTestDeps {
  hasPermission(origin: string): Promise<boolean>;
  profiles?: typeof listModelProfiles;
  fetch?: typeof fetch;
}

function decodeWav(data: string) {
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const wav = new DataView(bytes.buffer);
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let rate = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const length = wav.getUint32(offset + 4, true);
    if (offset + 8 + length > bytes.length) return undefined;
    if (tag(offset) === 'fmt ' && length >= 16) {
      if (wav.getUint16(offset + 8, true) !== 1) return undefined;
      rate = wav.getUint32(offset + 16, true);
    }
    if (tag(offset) === 'data' && rate > 0 && length > 0) {
      const durationMs = Math.round(length / rate * 1000);
      if (durationMs > 0 && durationMs <= 10_000) return { bytes, durationMs };
      return undefined;
    }
    offset += 8 + length + length % 2;
  }
}

async function resolveConfig(
  source: z.infer<typeof SourceSchema>,
  profiles: typeof listModelProfiles,
): Promise<CloudAsrConfig> {
  if (source.kind === 'independent') return source;
  const profile = (await profiles()).find(({ id }) => id === source.profileId);
  if (!profile || profile.builtIn) throw new Error('请先选择一条已保存的转写模型连接。');
  return {
    baseUrl: profile.baseUrl,
    protocol: profile.protocol === 'google_gemini' ? 'google_gemini' : 'openai_compatible',
    modelId: source.modelId,
    apiKey: profile.apiKey,
    customHeaders: profile.customHeaders,
  };
}

export function createSettingsAsrTest(deps: SettingsAsrTestDeps) {
  return async (raw: unknown) => {
    const started = Date.now();
    const request = SettingsAsrTestRequestSchema.safeParse(raw);
    if (!request.success) return { ok: false, error: '语音转写测试配置无效。' };
    const decoded = decodeWav(request.data.audioData);
    if (!decoded) return { ok: false, error: '语音转写测试需要有效的短 WAV 音频。' };
    try {
      const config = await resolveConfig(request.data.source, deps.profiles ?? listModelProfiles);
      if (!await deps.hasPermission(endpointOriginPattern(config.baseUrl))) {
        return { ok: false, error: '请先授权访问所选 ASR 服务的域名。' };
      }
      const segments = await transcribeCloud(config, {
        sessionId: crypto.randomUUID(),
        audio: new Blob([decoded.bytes], { type: request.data.mimeType }),
        durationMs: decoded.durationMs,
        redact: true,
      }, { fetch: deps.fetch, timeoutMs: 20_000, retryDelaysMs: [] });
      let transcript = redactSensitiveText(segments.map(({ text }) => text).join(' ').trim(), true);
      for (const secret of [config.apiKey, ...Object.values(config.customHeaders ?? {})]) {
        if (secret) transcript = transcript.replaceAll(secret, '[已脱敏]');
      }
      if (!transcript) return { ok: false, error: '服务未返回语音文字，请核对模型的音频支持。' };
      return { ok: true, transcript: transcript.slice(0, 500), latencyMs: Date.now() - started };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const detailed = message.match(/HTTP (\d{3})：(.+)）$/);
      if (detailed) {
        return { ok: false, error: `语音转写请求失败（HTTP ${detailed[1]}：${detailed[2]!.slice(0, 200)}）` };
      }
      const status = message.match(/HTTP (\d{3})/)?.[1];
      return { ok: false, error: status ? `语音转写请求失败（HTTP ${status}），请核对服务地址、密钥和模型。` : '语音转写测试失败，请核对连接和模型。' };
    }
  };
}

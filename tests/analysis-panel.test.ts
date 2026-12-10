import { describe, expect, it } from 'vitest';
import {
  buildAnalysisRequest,
  canStartAsrProcessing,
  getLocalWhisperProgressPresentation,
  prepareWorkbenchAsrDraft,
  requiresAsrOriginPermission,
  sourceForStoredAsrMode,
} from '../entrypoints/sidepanel/analysisRequest';

describe('ASR panel source and download progress', () => {
  const input = {
    sessionId: '0190a5e6-0000-7000-8000-000000000001',
    source: 'independent' as const, redact: false, provider: 'gemini' as const,
    baseUrl: 'https://asr.example.test/v1', modelId: 'gemini-fixture', profileId: '', apiKey: 'draft-key',
  };

  it('keeps default routing implicit until the session draft is changed', () => {
    expect(prepareWorkbenchAsrDraft(input, false, true)).toEqual({ ok: true });
  });

  it('validates and authorizes just the explicitly changed ASR route', () => {
    expect(prepareWorkbenchAsrDraft(input, true, true)).toEqual({
      ok: true, origin: 'https://asr.example.test/*',
      source: { kind: 'independent', protocol: 'google_gemini', baseUrl: input.baseUrl, modelId: 'gemini-fixture', apiKey: 'draft-key' },
      redact: false,
    });
    expect(prepareWorkbenchAsrDraft({ ...input, source: 'local' }, true, true)).toEqual({ ok: true, source: { kind: 'local' }, redact: false });
    expect(prepareWorkbenchAsrDraft({ ...input, source: 'profile', profileId: 'saved' }, true, true, 'https://models.example.test/api')).toMatchObject({
      ok: true, origin: 'https://models.example.test/*', source: { kind: 'profile', profileId: 'saved' },
    });
  });

  it('keeps invalid or incomplete drafts from starting a request', () => {
    expect(prepareWorkbenchAsrDraft(input, true, false)).toMatchObject({ ok: false });
    expect(prepareWorkbenchAsrDraft({ ...input, baseUrl: 'javascript:void(0)' }, true, true)).toMatchObject({ ok: false });
    expect(prepareWorkbenchAsrDraft({ ...input, source: 'profile', profileId: 'missing' }, true, true)).toMatchObject({ ok: false });
  });
  it('does not enable processing until persisted mode and selected route resolve', () => {
    expect(canStartAsrProcessing(false, false)).toBe(false);
    expect(canStartAsrProcessing(true, false)).toBe(false);
    expect(canStartAsrProcessing(true, true)).toBe(true);
  });
  it.each([
    ['cloud', 'independent'],
    ['reuse_profile', 'profile'],
    ['local_whisper', 'local'],
  ] as const)('restores %s settings as the %s route', (mode, expectedSource) => {
    expect(sourceForStoredAsrMode(mode)).toBe(expectedSource);
  });

  it('keeps local transcription local and does not ask for a provider origin', () => {
    const request = buildAnalysisRequest({
      sessionId: '0190a5e6-0000-7000-8000-000000000001',
      source: 'local',
      redact: true,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'whisper-1',
      profileId: '',
      apiKey: '',
    });
    expect(request.success).toBe(true);
    if (!request.success) return;
    expect(request.data.source).toEqual({ kind: 'local' });
    expect(requiresAsrOriginPermission(request.data.source)).toBe(false);
  });

  it('requires provider permission only for explicit cloud and saved-profile routes', () => {
    expect(requiresAsrOriginPermission({
      kind: 'independent',
      protocol: 'openai_compatible',
      baseUrl: 'https://asr.example.test/v1',
      modelId: 'whisper-test',
    })).toBe(true);
    expect(requiresAsrOriginPermission({
      kind: 'profile',
      profileId: 'saved-asr-profile',
      modelId: 'whisper-test',
    })).toBe(true);
  });

  it('shows a bounded percentage while the local model downloads', () => {
    expect(getLocalWhisperProgressPresentation({ progress: 43.2 })).toEqual({
      label: '正在下载本地 Whisper 模型 · 43%',
      percent: 43,
    });
    expect(getLocalWhisperProgressPresentation({ progress: 140 })).toEqual({
      label: '正在下载本地 Whisper 模型 · 100%',
      percent: 100,
    });
    expect(getLocalWhisperProgressPresentation(undefined)).toEqual({
      label: '正在准备本地 Whisper 模型…',
    });
    expect(getLocalWhisperProgressPresentation({ file: 'onnx/model.onnx' })).toEqual({
      label: '正在读取本地 Whisper 模型文件…',
    });
    expect(getLocalWhisperProgressPresentation({ phase: 'transcribing', progress: 25 })).toEqual({
      label: '正在本地转写 · 25%',
      percent: 25,
    });
  });
});

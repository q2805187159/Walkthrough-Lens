import { describe, expect, it } from 'vitest';
import {
  AnalysisRequestSchema,
  endpointOriginPattern,
  ListModelsDraftRequestSchema,
  ProbeModelDraftRequestSchema,
} from '../src/shared/analysisProtocol';

describe('Stage 4 processing protocol', () => {
  it.each([
    'file:///recording',
    'http://example.com/v1',
    'https://user:secret@example.com/v1',
    'https://example.com/v1?key=secret',
    'https://example.com/v1#fragment',
  ])('rejects unsafe or unsupported ASR base URLs (%s)', (url) =>
    expect(() => endpointOriginPattern(url)).toThrow(),
  );

  it('requests only the configured hostname and supports loopback port mappings', () => {
    expect(endpointOriginPattern('http://127.0.0.1:4312/v1')).toBe('http://127.0.0.1/*');
    expect(endpointOriginPattern('https://example.com:9000/v1')).toBe(
      'https://example.com/*',
    );
  });


  it('allows draft discovery without a model ID and requires one for a draft probe', () => {
    const draft = {
      profileName: 'Temporary model',
      protocol: 'openai_compatible',
      baseUrl: 'https://models.example.test/v1',
      modelId: '',
      capabilities: {},
    };
    expect(ListModelsDraftRequestSchema.safeParse({ draft }).success).toBe(true);
    expect(ProbeModelDraftRequestSchema.safeParse({ draft }).success).toBe(false);
    expect(ProbeModelDraftRequestSchema.safeParse({ draft: { ...draft, modelId: 'vision-model' } }).success).toBe(true);
  });
  it('rejects unrecognized provider selections and validates session ownership keys', () => {
    expect(
      AnalysisRequestSchema.safeParse({
        sessionId: 'malformed',
        source: { kind: 'local' },
        redact: true,
      }).success,
    ).toBe(false);
    expect(
      AnalysisRequestSchema.safeParse({
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        source: { kind: 'profile', profileId: 'profile', modelId: 'whisper-1' },
        redact: true,
      }).success,
    ).toBe(true);
  });
});

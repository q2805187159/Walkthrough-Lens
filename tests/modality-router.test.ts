import { describe, expect, it } from 'vitest';
import type { ModelProfile } from '../src/types/schema';
import {
  buildRoutePlan,
  getFallbackRoutePlan,
  splitIntoFiveMinuteWindows,
  type KeyframeInput,
  type VideoInput,
} from '../src/ai/modalityRouter';
import {
  getStructuredOutputMode,
  getStructuredOutputFallback,
} from '../src/ai/structuredOutput';

const video: VideoInput = {
  durationMs: 120_000,
  sizeBytes: 8 * 1024 * 1024,
  mimeType: 'video/mp4',
};

const frames: KeyframeInput[] = Array.from({ length: 4 }, (_, index) => ({
  timestampMs: index * 30_000,
  mimeType: 'image/webp',
}));

function profile(capabilities: Partial<ModelProfile['capabilities']>): ModelProfile {
  return {
    id: 'test:profile',
    profileName: 'Test profile',
    protocol: 'openai_compatible',
    baseUrl: 'https://example.test/v1',
    modelId: 'test-model',
    apiKey: 'secret',
    customHeaders: {},
    extraBody: {},
    builtIn: false,
    capabilities: {
      supportsNativeVideo: 'none',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 0,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'prompt_fallback',
      supportsToolCalling: false,
      maxPayloadMB: 20,
      ...capabilities,
    },
  };
}

describe('modality router', () => {
  it('routes Gemini to Tier 1a when native video is explicitly preferred', () => {
    const plan = buildRoutePlan({
      profile: profile({ supportsNativeVideo: 'gemini_files_api', maxPayloadMB: 2000 }),
      video,
      keyframes: frames,
      nativeVideoPreferred: true,
    });

    expect(plan.tier).toBe('1a');
    expect(plan.media).toBe('native-video');
    expect(plan.videoTransport).toBe('files-api');
    expect(plan.windows).toHaveLength(1);
  });

  it('routes eligible GLM video to Tier 1b and excludes images', () => {
    const plan = buildRoutePlan({
      profile: profile({ supportsNativeVideo: 'public_video_url', maxPayloadMB: 200 }),
      video: { ...video, publicVideoUrl: 'https://cdn.example.test/recording.mp4' },
      keyframes: frames,
      nativeVideoPreferred: true,
    });

    expect(plan.tier).toBe('1b');
    expect(plan.videoTransport).toBe('public-url');
    expect(plan.glmVideoImageExclusive).toBe(true);
    expect(plan.media).toBe('native-video');
    expect(plan.includeVideo).toBe(true);
    expect(plan.includeKeyframes).toBe(false);
    expect(plan.includeTranscript).toBe(true);
  });

  it.each([
    ['missing public URL', { publicVideoUrl: undefined }],
    ['unsupported format', { mimeType: 'video/webm', publicVideoUrl: 'https://cdn.test/a.webm' }],
    ['too large', { sizeBytes: 201 * 1024 * 1024, publicVideoUrl: 'https://cdn.test/a.mp4' }],
    ['too long', { durationMs: 181_000, publicVideoUrl: 'https://cdn.test/a.mp4' }],
  ])('falls back from GLM Tier 1b for %s', (_reason, override) => {
    const plan = buildRoutePlan({
      profile: profile({ supportsNativeVideo: 'public_video_url', maxImagesPerTurn: 8, supportsMultiImage: true }),
      video: { ...video, ...override },
      keyframes: frames,
      nativeVideoPreferred: true,
    });

    expect(plan.tier).toBe('2');
    expect(plan.reason).toMatch(/Tier 1b|GLM|降级|fallback/i);
  });

  it('selects Tier 2, Tier 3, and Tier 4 by image capacity', () => {
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: true }), video, keyframes: frames }).tier).toBe('2');
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 4 }), video, keyframes: frames }).tier).toBe('3');
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 0 }), video, keyframes: frames }).tier).toBe('4');
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: false }), video, keyframes: frames }).tier).toBe('4');
  });

  it('uses a contact sheet when Tier 2 image capacity is exceeded', () => {
    const plan = buildRoutePlan({
      profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: true }),
      video,
      keyframes: Array.from({ length: 9 }, (_, index) => ({ timestampMs: index * 10_000, mimeType: 'image/webp' })),
    });

    expect(plan.tier).toBe('3');
    expect(plan.media).toBe('contact-sheet');
  });

  it('splits long sessions into contiguous five minute windows', () => {
    expect(splitIntoFiveMinuteWindows(0)).toEqual([]);
    expect(splitIntoFiveMinuteWindows(300_000)).toEqual([{ index: 0, startMs: 0, endMs: 300_000 }]);
    expect(splitIntoFiveMinuteWindows(650_000)).toEqual([
      { index: 0, startMs: 0, endMs: 300_000 },
      { index: 1, startMs: 285_000, endMs: 585_000 },
      { index: 2, startMs: 570_000, endMs: 650_000 },
    ]);
  });

  it('requires multi-image support and checks image capacity independently in each window', () => {
    const manyFrames = Array.from({ length: 9 }, (_, index) => ({ timestampMs: index * 10_000, mimeType: 'image/webp' }));
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: false }), video, keyframes: frames }).tier).toBe('4');
    expect(buildRoutePlan({ profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: true }), video, keyframes: manyFrames }).tier).toBe('3');
  });

  it('falls back along the same profile without changing provider identity', () => {
    const first = buildRoutePlan({ profile: profile({ maxImagesPerTurn: 8, supportsMultiImage: true }), video, keyframes: frames });
    const fallback = getFallbackRoutePlan(first, 'request timed out');
    expect(fallback?.tier).toBe('3');
    expect(fallback?.profileId).toBe(first.profileId);
    expect(getFallbackRoutePlan(fallback!, 'still failed')?.tier).toBe('4');
    expect(getFallbackRoutePlan(getFallbackRoutePlan(fallback!, 'still failed')!, 'failed')).toBeUndefined();
  });
});

describe('structured output routing', () => {
  it.each([
    ['json_schema', 'json_schema'],
    ['json_object', 'json_object'],
    ['prompt_fallback', 'prompt_fallback'],
  ] as const)('uses the profile structured mode %s', (capability, expected) => {
    expect(getStructuredOutputMode(profile({ supportsStructuredOutput: capability }))).toBe(expected);
  });

  it('degrades structured output modes without changing the profile', () => {
    expect(getStructuredOutputFallback(profile({ supportsStructuredOutput: 'json_schema' }))).toBe('json_object');
    expect(getStructuredOutputFallback(profile({ supportsStructuredOutput: 'json_object' }))).toBe('prompt_fallback');
    expect(getStructuredOutputFallback(profile({ supportsStructuredOutput: 'prompt_fallback' }))).toBeUndefined();
  });
});

import type { ModelProfile } from '../types/schema';
import { getStructuredOutputMode, type StructuredOutputMode } from './structuredOutput';

export type RouteTier = '1a' | '1b' | '2' | '3' | '4';
export type RouteMedia = 'native-video' | 'keyframes' | 'contact-sheet' | 'transcript';
export type VideoTransport = 'files-api' | 'public-url' | undefined;

export interface VideoInput {
  durationMs: number;
  sizeBytes: number;
  mimeType: string;
  publicVideoUrl?: string;
}

export interface KeyframeInput {
  timestampMs: number;
  mimeType: string;
  sizeBytes?: number;
}

export interface RouteWindow {
  index: number;
  startMs: number;
  endMs: number;
}

export interface ModalityRouteInput {
  profile: ModelProfile;
  video: VideoInput;
  keyframes: KeyframeInput[];
  nativeVideoPreferred?: boolean;
}

export interface RoutePlan {
  profileId: string;
  tier: RouteTier;
  media: RouteMedia;
  reason: string;
  windows: RouteWindow[];
  videoTransport?: Exclude<VideoTransport, undefined>;
  glmVideoImageExclusive: boolean;
  includeVideo: boolean;
  includeKeyframes: boolean;
  includeTranscript: boolean;
  structuredOutputMode: StructuredOutputMode;
  fallbackTier?: RouteTier;
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const WINDOW_OVERLAP_MS = 15 * 1000;
const GLM_MAX_BYTES = 200 * 1024 * 1024;
const GLM_MAX_DURATION_MS = 3 * 60 * 1000;
const GEMINI_MAX_DURATION_MS = 60 * 60 * 1000;

export function splitIntoFiveMinuteWindows(durationMs: number): RouteWindow[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const windows: RouteWindow[] = [];
  for (let startMs = 0, index = 0; startMs < durationMs; startMs += FIVE_MINUTES_MS - WINDOW_OVERLAP_MS, index += 1) {
    const endMs = Math.min(startMs + FIVE_MINUTES_MS, durationMs);
    windows.push({ index, startMs, endMs });
    if (endMs === durationMs) break;
  }
  return windows;
}

export function buildRoutePlan(input: ModalityRouteInput): RoutePlan {
  const { profile, video, keyframes } = input;
  const windows = splitIntoFiveMinuteWindows(video.durationMs);
  const structuredOutputMode = getStructuredOutputMode(profile);
  const capabilities = profile.capabilities;

  if (input.nativeVideoPreferred && capabilities.supportsNativeVideo === 'gemini_files_api' && geminiVideoFits(video, capabilities.maxPayloadMB)) {
    return makePlan({
      profile,
      tier: '1a',
      media: 'native-video',
      reason: '原生视频优先，Gemini Files API 支持该录屏体积与时长',
      windows,
      videoTransport: 'files-api',
      structuredOutputMode,
      fallbackTier: fallbackTierForImages(capabilities, keyframes.length),
    });
  }

  if (input.nativeVideoPreferred && capabilities.supportsNativeVideo === 'public_video_url') {
    if (glmVideoFits(video)) {
      return makePlan({
        profile,
        tier: '1b',
        media: 'native-video',
        reason: '原生视频优先，GLM 使用用户提供的公网视频 URL',
        windows,
        videoTransport: 'public-url',
        structuredOutputMode,
        glmVideoImageExclusive: true,
        fallbackTier: fallbackTierForImages(capabilities, keyframes.length),
      });
    }
  }

  return buildImageOrTextPlan({ profile, keyframes, windows, structuredOutputMode, reason: nativeFallbackReason(profile, video, input.nativeVideoPreferred) });
}

export function getFallbackRoutePlan(plan: RoutePlan, failureReason: string): RoutePlan | undefined {
  if (!plan.fallbackTier) return undefined;
  const tier = plan.fallbackTier;
  const nextFallback: RouteTier | undefined = tier === '1a' || tier === '1b' ? '2' : tier === '2' ? '3' : tier === '3' ? '4' : undefined;
  const media: RouteMedia = tier === '2' ? 'keyframes' : tier === '3' ? 'contact-sheet' : 'transcript';
  return {
    ...plan,
    tier,
    media,
    reason: `上一路由失败（${failureReason}），沿同一 Profile 降级至 Tier ${tier}`,
    videoTransport: undefined,
    glmVideoImageExclusive: false,
    includeVideo: false,
    includeKeyframes: tier === '2' || tier === '3',
    includeTranscript: true,
    fallbackTier: tier === '2' && !plan.includeKeyframes ? '4' : nextFallback,
  };
}

function makePlan(options: Omit<RoutePlan, 'profileId' | 'glmVideoImageExclusive' | 'includeVideo' | 'includeKeyframes' | 'includeTranscript'> & { profile: ModelProfile; glmVideoImageExclusive?: boolean }): RoutePlan {
  const includeVideo = options.media === 'native-video';
  const includeKeyframes = options.media === 'keyframes' || options.media === 'contact-sheet';
  return {
    profileId: options.profile.id,
    tier: options.tier,
    media: options.media,
    reason: options.reason,
    windows: options.windows,
    videoTransport: options.videoTransport,
    glmVideoImageExclusive: options.glmVideoImageExclusive ?? false,
    includeVideo,
    includeKeyframes,
    includeTranscript: true,
    structuredOutputMode: options.structuredOutputMode,
    fallbackTier: options.fallbackTier,
  };
}

function buildImageOrTextPlan(options: {
  profile: ModelProfile;
  keyframes: KeyframeInput[];
  windows: RouteWindow[];
  structuredOutputMode: StructuredOutputMode;
  reason: string;
}): RoutePlan {
  const capacity = options.profile.capabilities.maxImagesPerTurn;
  let tier: RouteTier;
  let media: RouteMedia;
  if (capacity === 0 || !options.profile.capabilities.supportsMultiImage) {
    tier = '4';
    media = 'transcript';
  } else if (capacity >= 8 && options.profile.capabilities.supportsMultiImage && framesFitEveryWindow(options.keyframes, options.windows, capacity)) {
    tier = '2';
    media = 'keyframes';
  } else {
    tier = '3';
    media = 'contact-sheet';
  }

  return makePlan({
    profile: options.profile,
    tier,
    media,
    reason: options.reason || `根据每轮图片容量选择 Tier ${tier}`,
    windows: options.windows,
    structuredOutputMode: options.structuredOutputMode,
    fallbackTier: tier === '2' ? '3' : tier === '3' ? '4' : undefined,
  });
}

function geminiVideoFits(video: VideoInput, maxPayloadMB: number): boolean {
  return video.durationMs > 0
    && video.durationMs <= GEMINI_MAX_DURATION_MS
    && video.sizeBytes > 0
    && video.sizeBytes <= maxPayloadMB * 1024 * 1024
    && isGeminiVideoFormat(video.mimeType);
}

function isGeminiVideoFormat(mimeType: string): boolean {
  return /^video\/[a-z0-9.+-]+$/i.test(mimeType.trim());
}

function framesFitEveryWindow(frames: KeyframeInput[], windows: RouteWindow[], capacity: number): boolean {
  return windows.every((window) => frames.filter((frame) => frame.timestampMs >= window.startMs && frame.timestampMs <= window.endMs).length <= capacity);
}

function fallbackTierForImages(capabilities: ModelProfile['capabilities'], count: number): RouteTier {
  return capabilities.maxImagesPerTurn >= 8 && capabilities.supportsMultiImage && count > 0 ? '2' : capabilities.maxImagesPerTurn > 0 ? '3' : '4';
}

function glmVideoFits(video: VideoInput): boolean {
  return video.durationMs > 0
    && video.durationMs <= GLM_MAX_DURATION_MS
    && video.sizeBytes > 0
    && video.sizeBytes <= GLM_MAX_BYTES
    && isSupportedGlmFormat(video.mimeType)
    && isPublicVideoUrl(video.publicVideoUrl);
}

function isSupportedGlmFormat(mimeType: string): boolean {
  return ['video/mp4', 'video/mkv', 'video/x-matroska', 'video/quicktime', 'video/3gpp'].includes(mimeType.trim().toLowerCase());
}

function isPublicVideoUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && !host.endsWith('.local');
  } catch {
    return false;
  }
}

function nativeFallbackReason(profile: ModelProfile, video: VideoInput, preferred: boolean | undefined): string {
  if (!preferred || profile.capabilities.supportsNativeVideo === 'none') return '默认使用关键帧与时间对齐剧本，原生视频未启用';
  if (profile.capabilities.supportsNativeVideo === 'public_video_url') return `Tier 1b 条件不满足（需要 HTTPS 公网 URL、MP4/MKV/MOV、≤200MB 且 ≤3分钟），自动降级`;
  if (video.durationMs > GEMINI_MAX_DURATION_MS) return 'Gemini 原生视频超过时长限制，自动降级';
  return '原生视频条件不满足，自动降级';
}


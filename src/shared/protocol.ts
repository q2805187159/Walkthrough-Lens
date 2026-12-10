/**
 * 跨上下文消息协议（RFC §5.7 + M15 债务兑现：所有 runtime message 走 zod 信封）。
 *
 * 信封（Envelope）是唯一的消息形态；channel/type 分发，payload 在各命令
 * schema 处二次校验。parseEnvelope 是入站第一道闸（防宿主页面伪造）。
 */
import { z } from 'zod';
import { CapturedEventSchema, ErrorDetailSchema, RecordingPauseSchema, SourceHintSchema } from '../types/schema';

export const CHANNELS = ['wl/media', 'wl/capture-picker', 'wl/capsule', 'wl/probe', 'wl/panel', 'session/*'] as const;
export type Channel = (typeof CHANNELS)[number];

const Uuid = z.uuid();
const NonEmpty = z.string().min(1);

export const EnvelopeSchema = z.object({
  v: z.literal(1),
  channel: z.enum(CHANNELS),
  type: NonEmpty,
  payload: z.unknown(),
  requestId: NonEmpty,
  ts: z.number().int().nonnegative(),
});
export type Envelope = z.infer<typeof EnvelopeSchema>;

/** 入站闸：不合法即抛 [wl:protocol] 前缀错误（调用方 catch 后丢弃并记 warn）。 */
export function parseEnvelope(raw: unknown): Envelope {
  const r = EnvelopeSchema.safeParse(raw);
  if (!r.success) {
    throw new Error(`[wl:protocol] 非法信封：${r.error.message}`);
  }
  return r.data;
}

export function makeEnvelope(
  channel: Channel,
  type: string,
  payload: unknown,
  requestId?: string,
): Envelope {
  return {
    v: 1,
    channel,
    type,
    payload,
    requestId: requestId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    ts: Date.now(),
  };
}

/* ------------------------------ 命令 payload schema ------------------------------ */

/** SW → offscreen：模式 A 启动（tabCapture streamId 兑换）。 */
export const StartTabCaptureSchema = z.object({
  sessionId: Uuid,
  streamId: NonEmpty,
  micDeviceId: NonEmpty.optional(),
  micMutedOrDisabled: z.boolean().optional(),
  allowSilentFallback: z.boolean().optional(),
});
export type StartTabCapture = z.infer<typeof StartTabCaptureSchema>;

/** SW → offscreen：模式 B 启动（offscreen 内 getDisplayMedia）。 */
export const StartDisplayCaptureSchema = z.object({
  sessionId: Uuid,
  micDeviceId: NonEmpty.optional(),
  micMutedOrDisabled: z.boolean().optional(),
  allowSilentFallback: z.boolean().optional(),
});
export type StartDisplayCapture = z.infer<typeof StartDisplayCaptureSchema>;

/** 引擎控制（pause/resume/get-engine-status，type 区分）。 */
export const EngineControlSchema = z.object({
  sessionId: Uuid,
});
export type EngineControl = z.infer<typeof EngineControlSchema>;

export const SetMicMutedSchema = z.object({
  sessionId: Uuid,
  muted: z.boolean(),
});
export type SetMicMuted = z.infer<typeof SetMicMutedSchema>;

export const CapsuleStateEventSchema = z.object({
  sessionId: Uuid,
  state: z.enum(['recording', 'paused', 'finished', 'failed']),
  startedAt: z.number().int().nonnegative().optional(),
  micMuted: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  detail: z.string().optional(),
});
export type CapsuleStateEvent = z.infer<typeof CapsuleStateEventSchema>;

export const CapsuleAudioLevelEventSchema = z.object({
  sessionId: Uuid,
  level: z.number().min(0).max(1),
});

export const CapsuleCaptionEventSchema = z.object({
  sessionId: Uuid,
  text: z.string().max(280),
});

export const CapsuleMarkToastEventSchema = z.object({
  sessionId: Uuid,
  text: z.string().min(1).max(120),
});

export const ManualMarkCommandSchema = z.object({
  sessionId: Uuid,
  tag: z.string().max(32).optional(),
});

export const AnnotationCaptureRequestSchema = z.object({
  sessionId: Uuid,
  timestampMs: z.number().int().nonnegative().optional(),
});
export type AnnotationCaptureRequest = z.infer<typeof AnnotationCaptureRequestSchema>;

export const AnnotationCaptureResultSchema = z.object({
  screenshotId: Uuid,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type AnnotationCaptureResult = z.infer<typeof AnnotationCaptureResultSchema>;

/** 结束会话（finish：收尾保留；cancel：彻底清理）。 */
export const StopSessionSchema = z.object({
  sessionId: Uuid,
  reason: z.enum(['finish', 'cancel']),
});
export type StopSession = z.infer<typeof StopSessionSchema>;

/** panel → SW：启动会话。
 *
 * 模式 A（tab）必须由 **popup 在按钮点击手势内**先调 tabCapture.getMediaStreamId，
 * 再把 streamId 随命令传入——activeTab 只对「用户点击图标打开的 popup 内的手势」有效，
 * SW 经消息转发调用时已脱离手势上下文，Chrome 报
 * 「Extension has not been invoked for the current page」。
 * 模式 B（screen）的 getDisplayMedia 在 offscreen 内由用户选屏触发，不需要 streamId。 */
export const StartSessionSchema = z.object({
  mode: z.enum(['tab', 'screen']),
  targetTabId: z.number().int().nonnegative().optional(),
  outputTemplateId: NonEmpty,
  userGoalPrompt: z.string().optional(),
  /** 模式 A 必填：popup 在手势内取得的 tabCapture streamId */
  streamId: NonEmpty.optional(),
  micDeviceId: NonEmpty.optional(),
  countdownSeconds: z.number().int().min(0).max(3).optional(),
  silent: z.boolean().optional(),
});
export type StartSession = z.infer<typeof StartSessionSchema>;

/** 权限引导页 → SW：麦克风授权结果。 */
export const MicPermissionResultSchema = z.object({
  granted: z.boolean(),
  error: z.string().optional(),
});
export type MicPermissionResult = z.infer<typeof MicPermissionResultSchema>;

/* ------------------------------ 引擎事件（offscreen → SW） ------------------------------ */

export const AudioLevelEventSchema = z.object({
  sessionId: Uuid,
  /** 0..1 UI 电平（RMS dBFS 映射，见 src/media/rms.ts） */
  level: z.number().min(0).max(1),
});
export type AudioLevelEvent = z.infer<typeof AudioLevelEventSchema>;

export const ChunkSavedEventSchema = z.object({
  sessionId: Uuid,
  track: z.enum(['av', 'mic']),
  seq: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  timestampMs: z.number().int().nonnegative(),
});
export type ChunkSavedEvent = z.infer<typeof ChunkSavedEventSchema>;

export const RecordingFinishedEventSchema = z.object({
  sessionId: Uuid,
  /** 有效录制时长（暂停段不计，引擎累计） */
  durationMs: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  pauses: z.array(RecordingPauseSchema).optional(),
});
export type RecordingFinishedEvent = z.infer<typeof RecordingFinishedEventSchema>;

export const SessionIdEventSchema = z.object({ sessionId: Uuid });
export type SessionIdEvent = z.infer<typeof SessionIdEventSchema>;
export const RecordingStartedEventSchema = SessionIdEventSchema.extend({
  startedAt: z.number().int().nonnegative().optional(),
});

/** Content scripts → Background：有界事件批次，且每条事件必须属于同一录制会话。 */
export const EventsBatchSchema = z
  .object({
    sessionId: Uuid,
    events: z.array(CapturedEventSchema).min(1).max(100),
  })
  .superRefine((batch, ctx) => {
    batch.events.forEach((event, index) => {
      if (event.sessionId !== batch.sessionId) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'sessionId'],
          message: '事件 sessionId 必须与批次一致',
        });
      }
    });
  });
export type EventsBatch = z.infer<typeof EventsBatchSchema>;

/** MAIN world → ISOLATED world：只发送错误元数据，不含请求/响应 body。 */
export const PageProbeMessageSchema = z.object({
  marker: z.literal('wl/page-probe/v1'),
  nonce: Uuid,
  kind: z.enum(['console_error', 'network_error']),
  occurredAt: z.number().int().nonnegative(),
  timestampMs: z.number().int().nonnegative(),
  errorDetail: ErrorDetailSchema,
  sourceHint: SourceHintSchema.optional(),
});
export type PageProbeMessage = z.infer<typeof PageProbeMessageSchema>;

export const PageProbeControlSchema = z.discriminatedUnion('type', [
  z.object({
    marker: z.literal('wl/isolate/v1'),
    type: z.literal('attach'),
    nonce: Uuid,
    startedAt: z.number().int().nonnegative(),
  }),
  z.object({
    marker: z.literal('wl/isolate/v1'),
    type: z.literal('detach'),
    nonce: Uuid,
  }),
]);
export type PageProbeControl = z.infer<typeof PageProbeControlSchema>;

export const PageProbeSourceRequestSchema = z.object({
  marker: z.literal('wl/isolate/v1'),
  type: z.literal('source-hint-request'),
  nonce: Uuid,
  requestId: NonEmpty,
  cssSelector: NonEmpty,
});
export type PageProbeSourceRequest = z.infer<typeof PageProbeSourceRequestSchema>;

export const PageProbeSourceResponseSchema = z.object({
  marker: z.literal('wl/page-probe/v1'),
  type: z.literal('source-hint-response'),
  nonce: Uuid,
  requestId: NonEmpty,
  sourceHint: SourceHintSchema,
});
export type PageProbeSourceResponse = z.infer<typeof PageProbeSourceResponseSchema>;

export const EngineErrorEventSchema = z.object({
  sessionId: Uuid,
  code: NonEmpty,
  message: z.string(),
});
export type EngineErrorEvent = z.infer<typeof EngineErrorEventSchema>;

/** 引擎事件 type → payload schema 映射（wl/media 通道回程）。 */
export const ENGINE_EVENT_SCHEMAS: Record<string, z.ZodType> = {
  /** offscreen 就绪握手：listener 注册后发出，SW 据此再发命令 */
  'engine-ready': z.object({}),
  'recording-started': RecordingStartedEventSchema,
  'mic-device-fallback': z.object({ sessionId: Uuid }),
  'recording-paused': SessionIdEventSchema,
  'recording-resumed': SessionIdEventSchema,
  'recording-finished': RecordingFinishedEventSchema,
  'recording-cancelled': SessionIdEventSchema,
  'engine-error': EngineErrorEventSchema,
  'audio-level': AudioLevelEventSchema,
  'live-caption': CapsuleCaptionEventSchema,
  'mic-muted': SetMicMutedSchema,
  'chunk-saved': ChunkSavedEventSchema,
};

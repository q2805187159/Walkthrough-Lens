/**
 * 核心数据契约（用户 Stage 1 指令 §3 + 上游规格 §5.1，字段精简、强类型、可序列化）。
 * 与上游规格的命名裁定见 RFC 附录 B：intentPreset→outputTemplateId、
 * WalkthroughIssue→StructuredItem（通用双形态产物之一）。
 */
import { z } from 'zod';

/* ---------------------------------- 公共 ---------------------------------- */

const Uuid = z.uuid();
const PositiveInt = z.number().int().positive();
const Confidence = z.number().min(0).max(1);

/* ------------------------------ WalkthroughSession ------------------------------ */

export const PageContextSchema = z.object({
  url: z.url(),
  title: z.string().default(''),
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  userAgent: z.string().default(''),
  frameworkDetected: z
    .enum(['react19', 'react18', 'vue3', 'vue2', 'unknown'])
    .default('unknown'),
});

export const RecordingPauseSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
}).refine(({ startMs, endMs }) => endMs >= startMs);
export type RecordingPause = z.infer<typeof RecordingPauseSchema>;

export const WalkthroughSessionSchema = z.object({
  id: Uuid,
  title: z.string().default('未命名会话'),
  /** 录制模式：当前标签页 / 桌面窗口或全屏 */
  mode: z.enum(['tab', 'screen']),
  /** 输出模板（OutputTemplatePreset.id）——底层通用，不绑定单一业务场景 */
  outputTemplateId: z.string().min(1),
  outputTemplateSnapshot: z.lazy(() => OutputTemplatePresetSchema).optional(),
  /** 用户自由意图（录制前/后口述或输入的额外要求） */
  userGoalPrompt: z.string().default(''),
  pageContext: PageContextSchema,
  /** 录制控制与网页事件所属的标签页，受保护页面可缺省。 */
  tabId: z.number().int().nonnegative().optional(),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().default(0),
  /** 暂停区间使用录制起点相对墙钟，历史会话可缺省。 */
  pauses: z.array(RecordingPauseSchema).optional(),
  status: z.enum(['recording', 'paused', 'processing', 'ready', 'failed', 'cancelled']),
});

/* ------------------------------ OutputTemplatePreset ------------------------------ */

export const OutputTemplatePresetSchema = z.object({
  /** 模板 id：内置用稳定 slug（如 builtin:walkthrough-review），自定义用 UUID */
  id: z.string().min(1).refine((v) => v.trim() === v && v.length > 0, {
    message: 'id 不能为空白或含首尾空白',
  }),
  /** 展示名（≤80 字符） */
  name: z.string().min(1).max(80),
  description: z.string().default(''),
  /** 组装 System Prompt 的模板片段（min 1） */
  systemPrompt: z.string().min(1),
  /** 期望输出视图：清单 / 自由文档 / 混合 */
  expectedView: z.enum(['checklist', 'document', 'hybrid']),
  builtIn: z.boolean(),
});

/* ------------------------------ TranscriptSegment ------------------------------ */

export const WordTimingSchema = z.object({
  word: z.string().min(1),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
});

export const TranscriptSegmentSchema = z.object({
  id: Uuid,
  sessionId: Uuid,
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  text: z.string().min(1),
  /** 词级时间戳（可选，云端 ASR 通常提供） */
  words: z.array(WordTimingSchema).optional(),
  provider: z.string().min(1),
});

/* ------------------------------ CapturedEvent ------------------------------ */

export const NormalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

export const CoordsSchema = z.object({
  x: z.number(),
  y: z.number(),
  viewportW: z.number().positive(),
  viewportH: z.number().positive(),
  /** 设备像素比，用于高分屏校正 */
  dpr: z.number().positive().optional(),
  /** 归一化点击/焦点 X（0..1，基于可视内容区 clientWidth） */
  nx: z.number().min(0).max(1).optional(),
  /** 归一化点击/焦点 Y（0..1，基于可视内容区 clientHeight） */
  ny: z.number().min(0).max(1).optional(),
  scrollX: z.number().optional(),
  scrollY: z.number().optional(),
});

export const BoundingBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  /** 归一化包围盒（0..1），供报告 SVG 聚光框与特写放大镜直接渲染 */
  norm: NormalizedRectSchema.optional(),
});

export const EventTargetSchema = z.object({
  tag: z.string().min(1),
  textSnippet: z.string().optional(),
  cssSelector: z.string().optional(),
  playwrightLocator: z.string().optional(),
  boundingBox: BoundingBoxSchema.optional(),
});

export const SourceHintSchema = z.object({
  framework: z.enum(['react19', 'react18', 'vue3', 'vue2', 'unknown']),
  componentStack: z.array(z.string()),
  filePath: z.string().optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
  resolutionMethod: z.enum([
    'debugSource',
    'debugStack_sourcemap',
    'vue_sfc',
    'fallback_dom',
  ]),
});

export const ErrorDetailSchema = z.object({
  message: z.string().min(1),
  stack: z.string().optional(),
  requestUrl: z.string().optional(),
  httpStatus: z.number().int().optional(),
});

export const CapturedEventSchema = z.object({
  id: Uuid,
  sessionId: Uuid,
  /** 相对录屏起点的毫秒偏移 */
  timestampMs: z.number().int().nonnegative(),
  kind: z.enum([
    'click',
    'input',
    'navigation',
    'manual_mark',
    'annotation_draw',
    'console_error',
    'network_error',
  ]),
  /** 已脱敏的输入值（密码等敏感字段在采集层即为 [REDACTED]） */
  value: z.string().optional(),
  coords: CoordsSchema.optional(),
  target: EventTargetSchema.optional(),
  sourceHint: SourceHintSchema.optional(),
  errorDetail: ErrorDetailSchema.optional(),
  screenshotId: Uuid.optional(),
});

/* ------------------------------ StructuredItem ------------------------------ */

export const ReproStepSchema = z.object({
  stepNumber: PositiveInt,
  action: z.string().min(1),
  locator: z.string().optional(),
  expectedResult: z.string().optional(),
  screenshotId: Uuid.optional(),
});

export const SuspectedCodeLocationSchema = z.object({
  filePath: z.string().optional(),
  line: z.number().int().nonnegative().optional(),
  componentName: z.string().optional(),
  apiEndpoint: z.string().optional(),
  /** 为何怀疑此处（运行时探针实测 / 模型基于画面或接口的推测，必须区分） */
  reason: z.string().min(1),
  confidence: Confidence,
});

export const SourceQuoteSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  quote: z.string().min(1),
});

export const StructuredItemSchema = z.object({
  id: Uuid,
  sessionId: Uuid,
  /** 1 起的事项序号 */
  index: PositiveInt,
  /** 任意类型事项（bug / action / step / insight / note / 用户自定义） */
  kind: z.string().min(1),
  source: z.enum(['probe', 'inferred']).optional(),
  severity: z.enum(['blocker', 'high', 'medium', 'low']).optional(),
  title: z.string().min(1).max(200),
  summary: z.string().default(''),
  steps: z.array(ReproStepSchema).default([]),
  suspectedCodeLocations: z.array(SuspectedCodeLocationSchema).optional(),
  sourceQuote: SourceQuoteSchema.optional(),
  /** 关联截图（≤8 张） */
  screenshotIds: z.array(Uuid).max(8).default([]),
  confidence: Confidence,
  reviewStatus: z.enum(['pending', 'confirmed', 'rejected', 'edited']).default('pending'),
});

/* ------------------------------ GeneratedDocument ------------------------------ */

export const DocumentVersionSchema = z.object({
  version: PositiveInt,
  markdown: z.string(),
  reportJson: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  summary: z.string().default(''),
});

export const GeneratedDocumentSchema = z.object({
  id: Uuid,
  sessionId: Uuid,
  title: z.string().min(1),
  markdown: z.string(),
  reportJson: z.string().optional(),
  currentVersion: PositiveInt.default(1),
  versions: z.array(DocumentVersionSchema).default([]),
  updatedAt: z.number().int().nonnegative(),
});

/* ------------------------------ ChatMessage ------------------------------ */

export const ChatMessageSchema = z.object({
  id: Uuid,
  sessionId: Uuid,
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  createdAt: z.number().int().nonnegative(),
  /** 溯源 ModelProfile.id：内置为 slug（builtin:*），自建为 UUID */
  modelProfileId: z
    .string()
    .min(1)
    .refine((v) => v.trim() === v && v.length > 0, {
      message: 'modelProfileId 不能为空白或含首尾空白',
    })
    .optional(),
});

/* ------------------------------ ModelProfile ------------------------------ */

export const ModelCapabilityProfileSchema = z.object({
  supportsNativeVideo: z
    .enum(['none', 'gemini_files_api', 'public_video_url'])
    .default('none'),
  supportsMixedVideoAndImage: z.boolean().default(false),
  supportsMultiImage: z.boolean().default(false),
  /** 0 = 不支持图片 */
  maxImagesPerTurn: z.number().int().min(0).default(0),
  supportsNativeAudio: z.boolean().default(false),
  supportsStructuredOutput: z
    .enum(['json_schema', 'json_object', 'prompt_fallback'])
    .default('prompt_fallback'),
  supportsToolCalling: z.boolean().default(false),
  maxPayloadMB: z.number().positive().default(20),
  /** 单次响应的输出 Token 上限；缺省时由 Background 代入 DEFAULT_MAX_OUTPUT_TOKENS */
  maxOutputTokens: z.number().int().min(1024).max(131_072).optional(),
  /** 模型上下文窗口上限（Tokens）；缺省时按模型/协议推断 DEFAULT_CONTEXT_WINDOW */
  contextWindow: z.number().int().min(4_096).max(2_000_000).optional(),
  /** 流式请求是否支持 stream_options.include_usage（未填时自动探测并记忆） */
  supportsStreamUsage: z.boolean().optional(),
});

export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384;
export const DEFAULT_CONTEXT_WINDOW = 128_000;

export const ModelThinkingDepthSchema = z.enum(['default', 'off', 'low', 'medium', 'high']);
export type ModelThinkingDepth = z.infer<typeof ModelThinkingDepthSchema>;

export const ModelProfileSchema = z.object({
  /** profile id：内置用稳定 slug（如 builtin:glm-4.6v），自定义用 UUID */
  id: z.string().min(1).refine((v) => v.trim() === v && v.length > 0, {
    message: 'id 不能为空白或含首尾空白',
  }),
  profileName: z.string().min(1).max(80),
  protocol: z.enum(['openai_compatible', 'google_gemini', 'openai_native', 'xai_grok']),
  baseUrl: z.url(),
  apiKey: z.string().optional(),
  modelId: z.string().min(1),
  timeoutMs: z.number().int().min(15_000).max(300_000).optional(),
  thinkingDepth: ModelThinkingDepthSchema.optional(),
  customHeaders: z.record(z.string(), z.string()).default({}),
  extraBody: z.record(z.string(), z.unknown()).default({}),
  capabilities: ModelCapabilityProfileSchema.prefault({}),
  builtIn: z.boolean().default(false),
});

/* ------------------------------ 导出推断类型 ------------------------------ */

export type PageContext = z.infer<typeof PageContextSchema>;
export type WalkthroughSession = z.infer<typeof WalkthroughSessionSchema>;
export type OutputTemplatePreset = z.infer<typeof OutputTemplatePresetSchema>;
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;
export type WordTiming = z.infer<typeof WordTimingSchema>;
export type CapturedEvent = z.infer<typeof CapturedEventSchema>;
export type EventTarget = z.infer<typeof EventTargetSchema>;
export type SourceHint = z.infer<typeof SourceHintSchema>;
export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;
export type StructuredItem = z.infer<typeof StructuredItemSchema>;
export type ReproStep = z.infer<typeof ReproStepSchema>;
export type SuspectedCodeLocation = z.infer<typeof SuspectedCodeLocationSchema>;
export type GeneratedDocument = z.infer<typeof GeneratedDocumentSchema>;
export type DocumentVersion = z.infer<typeof DocumentVersionSchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ModelCapabilityProfile = z.infer<typeof ModelCapabilityProfileSchema>;
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

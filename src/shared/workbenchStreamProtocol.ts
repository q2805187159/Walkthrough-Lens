import { z } from 'zod';
import {
  WorkbenchChatRequestSchema,
  WorkbenchOrganizeRequestSchema,
  WorkbenchResponseSchema,
  WorkbenchResumeRequestSchema,
  AnalysisRequestSchema,
} from './analysisProtocol';

export const WORKBENCH_STREAM_PORT = 'wl/workbench-stream';
export const WORKBENCH_STREAM_HEARTBEAT_MS = 15_000;

const request = { requestId: z.uuid() };
const correlation = { ...request, sessionId: z.uuid() };
const organize = z.object({
  type: z.literal('start'),
  mode: z.literal('organize'),
  ...request,
  payload: WorkbenchOrganizeRequestSchema,
});
const chat = z.object({
  type: z.literal('start'),
  mode: z.literal('chat'),
  ...request,
  payload: WorkbenchChatRequestSchema,
});
export const WorkbenchPipelineRequestSchema = WorkbenchOrganizeRequestSchema.extend({
  reprocess: z.boolean().optional(),
  asrSource: AnalysisRequestSchema.shape.source.optional(),
  asrRedact: z.boolean().optional(),
});
export type WorkbenchPipelineRequest = z.infer<typeof WorkbenchPipelineRequestSchema>;
const pipeline = organize.extend({ mode: z.literal('pipeline'), payload: WorkbenchPipelineRequestSchema });
const resume = z.object({
  type: z.literal('start'),
  mode: z.literal('resume'),
  ...request,
  payload: WorkbenchResumeRequestSchema,
});

export const WorkbenchStreamCommandSchema = z.union([
  organize,
  chat,
  pipeline,
  resume,
  z.object({ type: z.literal('abort'), ...request }),
  z.object({ type: z.literal('steer'), ...request, message: z.string().trim().min(1).max(20_000) }),
  z.object({ type: z.literal('follow_up'), ...request, message: z.string().trim().min(1).max(20_000) }),
  z.object({ type: z.literal('attach'), sessionId: z.uuid() }),
  z.object({ type: z.literal('heartbeat'), ...request }),
]);

export type WorkbenchStreamStart = z.input<typeof organize | typeof chat | typeof pipeline | typeof resume>;

export const PipelineStageSchema = z.enum(['transcribe', 'keyframes', 'evidence', 'organize']);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;
const status = z.object({
  type: z.literal('status'),
  message: z.string(),
  tier: z.string().optional(),
  stage: PipelineStageSchema.optional(),
});
const runStarted = z.object({ type: z.literal('run_started'), userDisplayText: z.string() });
const subturnStart = z.object({
  type: z.literal('subturn_start'),
  turnIndex: z.number().int().nonnegative(),
});
const subturnEnd = z.object({
  type: z.literal('subturn_end'),
  turnIndex: z.number().int().nonnegative(),
  hasToolCalls: z.boolean(),
});
const steerAccepted = z.object({ type: z.literal('steer_accepted'), message: z.string() });
const followUpAccepted = z.object({ type: z.literal('follow_up_accepted'), message: z.string() });
const attached = z.object({
  type: z.literal('attached'),
  active: z.boolean(),
  mode: z.string().optional(),
});
const reasoning = z.object({ type: z.literal('reasoning_delta'), delta: z.string() });
const text = z.object({ type: z.literal('text_delta'), delta: z.string() });
/** Shared tool-call shape. `args` rides on `tool_start` as an input summary; `image` rides on `tool_done` for extracted frames. */
const tool = {
  tool: z.string(),
  toolCallId: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
  image: z.object({ data: z.string(), mimeType: z.string() }).optional(),
  error: z.string().optional(),
};
const toolStart = z.object({ type: z.literal('tool_start'), ...tool });
const toolDone = z.object({
  type: z.literal('tool_done'),
  ...tool,
  durationMs: z.number().int().nonnegative().optional(),
});
/** Emitted after a write tool lands in the request-scoped records so views can refresh while the agent keeps running. */
const recordsChanged = z.object({
  type: z.literal('records_changed'),
  items: z.number().int().nonnegative(),
  documents: z.number().int().nonnegative(),
  sectionCount: z.number().int().nonnegative().optional(),
});
/** Terminal lifecycle marker for the agent run itself (distinct from the port-level `done`/`error`). */
const agentEnd = z.object({ type: z.literal('agent_end'), stopReason: z.enum(['stop', 'aborted', 'error']) });
const retryScheduled = z.object({
  type: z.literal('retry_scheduled'),
  attempt: z.number().int().positive(),
  maxRetries: z.number().int().positive(),
  delayMs: z.number().int().nonnegative(),
  reason: z.string(),
  status: z.number().int().optional(),
  resetPartial: z.boolean().optional(),
});
const usageUpdate = z.object({
  type: z.literal('usage_update'),
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative(),
  turnIndex: z.number().int().positive().optional(),
});
const contextUsage = z.object({
  type: z.literal('context_usage'),
  usedTokens: z.number().int().nonnegative(),
  budgetTokens: z.number().int().positive(),
  contextWindow: z.number().int().positive(),
  ratio: z.number().min(0).max(2),
  imageCount: z.number().int().nonnegative().default(0),
  cacheReadTokens: z.number().int().nonnegative().default(0),
});
const contextCompacted = z.object({
  type: z.literal('context_compacted'),
  beforeTokens: z.number().int().nonnegative(),
  afterTokens: z.number().int().nonnegative(),
  savedTokens: z.number().int().nonnegative(),
  mode: z.enum(['auto', 'manual']),
  summary: z.string(),
});

export type WorkbenchStreamUpdate = z.infer<
  | typeof status
  | typeof runStarted
  | typeof subturnStart
  | typeof subturnEnd
  | typeof steerAccepted
  | typeof followUpAccepted
  | typeof attached
  | typeof reasoning
  | typeof text
  | typeof toolStart
  | typeof toolDone
  | typeof recordsChanged
  | typeof retryScheduled
  | typeof usageUpdate
  | typeof contextUsage
  | typeof contextCompacted
  | typeof agentEnd
>;

export const WorkbenchStreamEventSchema = z.discriminatedUnion('type', [
  status.extend(correlation),
  runStarted.extend(correlation),
  subturnStart.extend(correlation),
  subturnEnd.extend(correlation),
  steerAccepted.extend(correlation),
  followUpAccepted.extend(correlation),
  attached.extend(correlation),
  reasoning.extend(correlation),
  text.extend(correlation),
  toolStart.extend(correlation),
  toolDone.extend(correlation),
  recordsChanged.extend(correlation),
  retryScheduled.extend(correlation),
  usageUpdate.extend(correlation),
  contextUsage.extend(correlation),
  contextCompacted.extend(correlation),
  agentEnd.extend(correlation),
  z.object({ type: z.literal('done'), result: WorkbenchResponseSchema, ...correlation }),
  z.object({ type: z.literal('error'), message: z.string(), cancelled: z.boolean().optional(), ...correlation }),
]);

export type WorkbenchStreamEvent = z.infer<typeof WorkbenchStreamEventSchema>;

export interface WorkbenchStreamOptions {
  signal?: AbortSignal;
  emit?: (update: WorkbenchStreamUpdate) => void;
}

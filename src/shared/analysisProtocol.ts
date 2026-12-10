import { z } from 'zod';
import { ModelProfileSchema, TranscriptSegmentSchema } from '../types/schema';

export function endpointOriginPattern(baseUrl: string): string {
  const url = new URL(baseUrl);
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.hostname.includes('*')
  ) {
    throw new Error(
      'Base URL 必须是 HTTPS 或本地 HTTP 地址，且不能包含账户信息、查询参数或片段',
    );
  }
  return `${url.protocol}//${url.hostname}/*`;
}

const ModelId = z.string().trim().min(1);
export const AnalysisRequestSchema = z.object({
  sessionId: z.uuid(),
  redact: z.boolean().default(true),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('local') }),
    z.object({
      kind: z.literal('independent'),
      protocol: z.enum(['openai_compatible', 'google_gemini']),
      baseUrl: z
        .string()
        .trim()
        .refine((value) => {
          try {
            endpointOriginPattern(value);
            return true;
          } catch {
            return false;
          }
        }, 'Base URL 格式不受支持'),
      modelId: ModelId,
      apiKey: z.string().optional(),
    }),
    z.object({
      kind: z.literal('profile'),
      profileId: z.string().min(1),
      modelId: ModelId,
    }),
  ]),
});
export type AnalysisRequest = z.infer<typeof AnalysisRequestSchema>;

export const AnalysisResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

export const AsrProgressSchema = z.object({
  sessionId: z.uuid(),
  file: z.string().optional(),
  phase: z.literal('transcribing').optional(),
  progress: z.number().min(0).max(100).optional(),
});
export type AsrProgress = z.infer<typeof AsrProgressSchema>;

export const ExtractAnalysisSchema = z
  .object({
    sessionId: z.uuid(),
    transcripts: z.array(TranscriptSegmentSchema).optional(),
    requestId: z.uuid().optional(),
  })
  .refine(
    ({ sessionId, transcripts }) =>
      transcripts?.every((item) => item.sessionId === sessionId) ?? true,
  );

export const CancelArtifactProcessingSchema = z.object({
  sessionId: z.uuid(),
  requestId: z.uuid(),
});

export const AnalysisStageEventSchema = CancelArtifactProcessingSchema.extend({
  stage: z.literal('keyframes'),
});

export const PrepareAudioSchema = z.object({
  sessionId: z.uuid(),
  maxDurationMs: z.number().int().min(1000).max(1_200_000),
});

export const ExtraFrameRequestSchema = z.object({
  sessionId: z.uuid(),
  timestampMs: z.number().int().nonnegative(),
});

export const PreparedAudioSchema = z
  .array(
    z.object({
      url: z.string().startsWith('blob:'),
      startMs: z.number().int().nonnegative(),
      durationMs: z.number().int().positive(),
    }),
  )
  .min(1);
export type PreparedAudio = z.infer<typeof PreparedAudioSchema>;

/* --------------------------- Background model proxy --------------------------- */

export const ModelProfileIdSchema = z.object({ profileId: z.string().trim().min(1) });
export type ModelProfileId = z.infer<typeof ModelProfileIdSchema>;
export const ModelProfileSummarySchema = ModelProfileSchema.omit({ apiKey: true }).extend({ hasKey: z.boolean() });
export const ModelProfilesResultSchema = z.array(ModelProfileSummarySchema);
export const SaveModelProfileRequestSchema = ModelProfileSchema;
export type ModelProfileSummary = z.infer<typeof ModelProfileSummarySchema>;
const ModelProfileDraftSchema = ModelProfileSchema.omit({ id: true, modelId: true })
  .extend({ id: z.string().default('draft'), modelId: z.string() });
export const ListModelsDraftRequestSchema = z.object({ draft: ModelProfileDraftSchema });
export const ProbeModelDraftRequestSchema = z.object({
  draft: ModelProfileDraftSchema.extend({ modelId: z.string().trim().min(1) }),
});
export const ListModelsRequestSchema = ModelProfileIdSchema;
export const ModelListRequestSchema = ModelProfileIdSchema;
export const ProbeModelRequestSchema = ModelProfileIdSchema;
export const ModelProbeRequestSchema = ModelProfileIdSchema;
export const ModelCompletionRequestSchema = ModelProfileIdSchema.extend({
  body: z.record(z.string(), z.unknown()),
});
export const ModelListResultSchema = z.object({ models: z.array(z.string()) });
export const ModelProbeResultSchema = z.object({
  ok: z.boolean(),
  tested: z.tuple([z.literal('text')]).optional(),
  status: z.number().int().optional(),
  latencyMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});
export const ModelRoleSchema = z.enum(['asr', 'vision', 'reasoning']);
export const ModelRoleAssignmentSchema = z.object({
  role: ModelRoleSchema,
  profileId: z.string().min(1),
});

const WorkbenchBaseSchema = z.object({
  sessionId: z.uuid(),
  profileId: z.string().trim().min(1),
  templateId: z.string().trim().min(1),
});

export const WorkbenchOrganizeRequestSchema = WorkbenchBaseSchema.extend({
  instruction: z.string().trim().max(20_000).default(''),
  nativeVideoPreferred: z.boolean().default(false),
  publicVideoUrl: z.url().optional(),
});
export type WorkbenchOrganizeRequest = z.infer<typeof WorkbenchOrganizeRequestSchema>;

export const WorkbenchChatRequestSchema = WorkbenchBaseSchema.extend({
  instruction: z.string().trim().min(1).max(20_000),
});
export type WorkbenchChatRequest = z.infer<typeof WorkbenchChatRequestSchema>;

export const WorkbenchUndoRequestSchema = z.object({ sessionId: z.uuid() });

export const WorkbenchCompactRequestSchema = z.object({
  sessionId: z.uuid(),
  profileId: z.string().trim().min(1),
  focusInstruction: z.string().trim().max(2_000).optional(),
});
export type WorkbenchCompactRequest = z.infer<typeof WorkbenchCompactRequestSchema>;

export const WorkbenchCompactResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    beforeTokens: z.number().int().nonnegative(),
    afterTokens: z.number().int().nonnegative(),
    savedTokens: z.number().int().nonnegative(),
    compactedCount: z.number().int().nonnegative(),
    summary: z.string(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type WorkbenchCompactResponse = z.infer<typeof WorkbenchCompactResponseSchema>;

export const WorkbenchResumeRequestSchema = z.object({
  sessionId: z.uuid(),
  runId: z.string().trim().min(1),
  profileId: z.string().trim().min(1).optional(),
});
export type WorkbenchResumeRequest = z.infer<typeof WorkbenchResumeRequestSchema>;

export const WorkbenchDiscardRunRequestSchema = z.object({
  sessionId: z.uuid(),
  runId: z.string().trim().min(1),
});

export const WorkbenchRewindRequestSchema = z.object({
  sessionId: z.uuid(),
  checkpointId: z.string().trim().min(1),
});

export const WorkbenchRecoveryStateSchema = z.object({
  recoverableRun: z
    .object({
      runId: z.string(),
      mode: z.enum(['organize', 'chat']),
      status: z.enum(['running', 'failed', 'interrupted']),
      turns: z.number().int().nonnegative(),
      updatedAt: z.number().int().nonnegative(),
      errorMessage: z.string().optional(),
      stagedBlockCount: z.number().int().nonnegative(),
    })
    .optional(),
  checkpoints: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      createdAt: z.number().int().nonnegative(),
      userTurnIndex: z.number().int().nonnegative(),
      reportVersion: z.number().int().positive().optional(),
    }),
  ),
});
export type WorkbenchRecoveryState = z.infer<typeof WorkbenchRecoveryStateSchema>;

export const WorkbenchResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    tier: z.string().optional(),
    reason: z.string().optional(),
    view: z.enum(['checklist', 'document', 'chat']).optional(),
    undoAvailable: z.boolean().optional(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type WorkbenchResponse = z.infer<typeof WorkbenchResponseSchema>;

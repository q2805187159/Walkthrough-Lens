import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ImageContent } from '@earendil-works/pi-ai';
import {
  CACHE_FRIENDLY_L1_RATIO,
  applyL1MicroCompaction,
  compactConversationMessages,
  isCompactionMessage,
  pruneCompletedTurnHistory,
  sliceActiveContextWindow,
  type CompactionSummaryMessage,
} from '../ai/contextCompactor';
import { buildRoutePlan, type KeyframeInput } from '../ai/modalityRouter';
import { listOutputTemplates, resolveOutputTemplate } from '../ai/outputTemplates';
import { createWorkbenchStreamFn, decodeEndpointStatus, toPiModel, toThinkingLevel } from '../ai/piModelAdapter';
import {
  calibrateTokenEstimate,
  computeEffectiveInputBudget,
  estimateMessagesTokens,
  type RealUsageCalibration,
} from '../ai/tokenEstimator';
import { createContactSheet } from '../media/contactSheet';
import { mergeChunksToBlob } from '../media/blobMerge';
import { redactSensitiveText } from '../privacy/redactor';
import { markdownToReportDocument } from '../report/fromLegacy';
import { getHeroBlock, parseReportDocument, type ReportDocument } from '../report/schema';
import { reportToMarkdown } from '../report/toMarkdown';
import {
  WorkbenchChatRequestSchema,
  WorkbenchCompactRequestSchema,
  WorkbenchOrganizeRequestSchema,
  WorkbenchResumeRequestSchema,
  endpointOriginPattern,
  type WorkbenchCompactResponse,
  type WorkbenchRecoveryState,
  type WorkbenchResponse,
} from '../shared/analysisProtocol';
import { modelThinkingParameters } from '../shared/modelThinking';
import {
  findScreenshotPresentation,
  getAiPayloadBlob,
  resolveScreenshotPresentation,
} from '../shared/screenshotPresentation';
import type { WorkbenchStreamOptions } from '../shared/workbenchStreamProtocol';
import {
  createStorage,
  deleteAgentRun,
  deleteSessionCheckpointsAfter,
  getAgentRun,
  getLatestRecoverableAgentRun,
  getSessionCheckpoint,
  listAgentTranscript,
  listEventsBySession,
  listFrameVisionCacheBySession,
  listMediaChunks,
  listScreenshotsBySession,
  listSessionCheckpoints,
  listTranscriptsBySession,
  openWalkthroughDB,
  putAgentRun,
  putFrameVisionCache,
  putSessionCheckpoint,
  renameReadySession,
  saveAgentTranscript,
  type AgentRunRecord,
  type ScreenshotRecord,
  type Storage,
} from '../storage/db';
import {
  getModelRoleAssignments,
  getModelRolesEnabled,
  listModelProfiles,
} from '../storage/modelProfiles';
import { LEGACY_PRIVACY_STORAGE_KEY, SETTINGS_STORAGE_KEY, parseSettings } from '../storage/settings';
import {
  GeneratedDocumentSchema,
  type CapturedEvent,
  type ChatMessage,
  type ModelProfile,
  type WalkthroughSession,
} from '../types/schema';
import { classifyModelError, withSameModelRetry } from './agentResilience';
import { createRunTelemetryCollector } from './agentTelemetry';
import { uploadGeminiVideo } from './geminiVideo';
import { ModelEndpointError } from './modelProxy';
import {
  MAX_AGENT_TURNS,
  runWorkbenchAgent,
  serializeAgentMessages,
  stripImagePayloadsForStorage,
} from './workbenchAgent';
import {
  commitWorkbenchRecords,
  reverseWorkbenchChanges,
  snapshotWorkbenchRecords,
  type WorkbenchRecords,
} from './workbenchArtifacts';
import {
  alignWorkbenchEvents,
  buildDurationBudgetInstruction,
  buildFrameAliasMap,
  buildFrameIndex,
  buildInterleavedNarrativeTimeline,
  buildSessionEvidencePage,
  buildWorkbenchSystemPrompt,
  formatFrameTime,
  sanitizeReportToolCall,
  sanitizeScreenshotReferences,
  searchSessionEvidence,
  sourceForFrame,
  type FrameReference,
  type WorkbenchImage,
} from './workbenchEvidence';
import {
  completeWorkbenchMarkdown,
  continueWorkbenchConversation,
  type WorkbenchFinishReason,
  type WorkbenchMedia,
  type WorkbenchToolTurn,
} from './workbenchTransport';

type WorkbenchRunOptions = WorkbenchStreamOptions & { events?: CapturedEvent[] };

export interface WorkbenchModelProxy {
  requestCompletion(
    profileId: string,
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  streamCompletion?(
    profileId: string,
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<Response>;
}

export interface WorkbenchStorageArea {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface PrivacySettingReader {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
}

export interface WorkbenchSessionAccess {
  get(id: string): Promise<WalkthroughSession | undefined>;
}

export type RequestExtraFrame = (
  sessionId: string,
  timestampMs: number,
  signal?: AbortSignal,
) => Promise<unknown>;

export const MAX_CONTINUATIONS = 3;
const TRUNCATED_FINISH_REASONS: ReadonlySet<WorkbenchFinishReason> = new Set([
  'length',
  'max_tokens',
]);

export const workbenchUndoKey = (sessionId: string) => `wl:workbenchUndo:${sessionId}`;

interface UndoState extends WorkbenchRecords {
  sessionId: string;
  screenshotIds: string[];
  agentTranscript?: AgentMessage[];
}

function newId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `0190a5e6-0000-7000-8000-${Date.now().toString().slice(-12).padStart(12, '0')}`
  );
}

/** True when an OpenAI-compatible endpoint rejected the request because of the tools field. */
export function isToolRejection(error: unknown): boolean {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
  if (status !== 400 && status !== 422) return false;
  return /\btools?\b|function_call(?:ing)?|tool_choice|function_declarations|Invalid schema for function/iu.test(
    error instanceof Error ? error.message : '',
  );
}

function isTruncated(finishReason: WorkbenchFinishReason | undefined): boolean {
  return finishReason !== undefined && TRUNCATED_FINISH_REASONS.has(finishReason);
}

function videoMimeType(recordingMimeType: string, publicVideoUrl?: string): string {
  if (!publicVideoUrl) return recordingMimeType || 'video/webm';
  try {
    const pathname = new URL(publicVideoUrl).pathname.toLowerCase();
    if (pathname.endsWith('.mp4')) return 'video/mp4';
    if (pathname.endsWith('.mkv')) return 'video/x-matroska';
    if (pathname.endsWith('.mov')) return 'video/quicktime';
    if (pathname.endsWith('.3gp')) return 'video/3gpp';
  } catch {
    return recordingMimeType || 'video/webm';
  }
  return recordingMimeType || 'video/webm';
}

async function listPresentationFrames(
  storage: Storage,
  sessionId: string,
): Promise<ScreenshotRecord[]> {
  return resolveScreenshotPresentation(await listScreenshotsBySession(storage, sessionId)).map(
    ({ record }) => record,
  );
}

function summarizeExistingReport(report: ReportDocument | undefined): string {
  if (!report) {
    return '<current_report_state>\n（当前尚未生成报告，请先调用 init_report 再按需调用 add_report_block）\n</current_report_state>';
  }
  const lines = report.blocks.map((block, index) => {
    const title =
      'title' in block && block.title
        ? block.title
        : 'heading' in block && block.heading
          ? block.heading
          : block.type;
    return `${index + 1}. [blockId=${block.id}] (${block.type}) ${title}`;
  });
  return `<current_report_state>\n已有报告《${report.title}》，当前模块列表：\n${lines.join('\n')}\n</current_report_state>`;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function cropFrameBlob(
  blob: Blob,
  cropBox?: { x: number; y: number; w: number; h: number },
): Promise<{ blob: Blob; cropped: boolean }> {
  if (
    !cropBox ||
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas !== 'function'
  ) {
    return { blob, cropped: false };
  }
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(blob);
    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(cropBox.x * bitmap.width)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(cropBox.y * bitmap.height)));
    const sw = Math.max(16, Math.min(bitmap.width - sx, Math.round(cropBox.w * bitmap.width)));
    const sh = Math.max(16, Math.min(bitmap.height - sy, Math.round(cropBox.h * bitmap.height)));
    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob, cropped: false };
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    const croppedBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.88 });
    return { blob: croppedBlob, cropped: true };
  } catch {
    return { blob, cropped: false };
  } finally {
    bitmap?.close();
  }
}

function isMeaningfulReportText(text: string): boolean {
  const stripped = text.replace(/[\s.。…·\-–—•,，!！?？:：;；]+/g, '');
  return stripped.length >= 40;
}

function buildFollowUpChatPrompt(
  existingReport: ReportDocument | undefined,
  userDisplayText: string,
  redactText: boolean,
): string {
  const rawPrompt = [
    summarizeExistingReport(existingReport),
    `【用户指令】\n${userDisplayText}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return redactSensitiveText(rawPrompt, redactText);
}

function extractPlainCompletionText(raw: unknown, protocol: ModelProfile['protocol']): string {
  if (!raw || typeof raw !== 'object') return '';
  if (protocol === 'google_gemini') {
    const parts = (
      raw as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> } }> }
    )?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts
      .filter((p) => typeof p.text === 'string' && p.thought !== true)
      .map((p) => p.text as string)
      .join('')
      .trim();
  }
  const content = (raw as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]
    ?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'object' && p !== null && 'text' in p && typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function extractReportFrameCaptions(report: ReportDocument | undefined): Map<string, string> {
  const notes = new Map<string, string>();
  if (!report) return notes;
  for (const block of report.blocks) {
    if (block.type === 'visual_flow') {
      for (const node of block.nodes) {
        if (node.screenshotId && !notes.has(node.screenshotId)) {
          notes.set(node.screenshotId, [node.label, node.caption].filter(Boolean).join('：').slice(0, 120));
        }
      }
    } else if (block.type === 'step_timeline') {
      for (const step of block.steps) {
        if (step.screenshotId && !notes.has(step.screenshotId)) {
          notes.set(step.screenshotId, (step.screenshotCaption || step.title).slice(0, 120));
        }
      }
    } else if (block.type === 'issue_card') {
      if (block.screenshotId && !notes.has(block.screenshotId)) {
        notes.set(block.screenshotId, `${block.title}：${block.summary}`.slice(0, 120));
      }
      for (const shot of block.screenshots ?? []) {
        if (shot.screenshotId) {
          notes.set(shot.screenshotId, (shot.caption || block.title).slice(0, 120));
        }
      }
    } else if (block.type === 'before_after') {
      if (block.left.screenshotId && !notes.has(block.left.screenshotId)) {
        notes.set(block.left.screenshotId, [block.left.label, block.left.description].filter(Boolean).join('：').slice(0, 120));
      }
      if (block.right.screenshotId && !notes.has(block.right.screenshotId)) {
        notes.set(block.right.screenshotId, [block.right.label, block.right.description].filter(Boolean).join('：').slice(0, 120));
      }
    }
  }
  return notes;
}

function buildUserPrompt(
  session: WalkthroughSession,
  transcripts: ReadonlyArray<{ startMs: number; endMs: number; text: string }>,
  events: ReadonlyArray<CapturedEvent>,
  keyframes: ReadonlyArray<FrameReference>,
  imageAttachments: WorkbenchImage[],
  frameNotes: ReadonlyMap<string, string>,
  instruction: string,
  userDisplayText: string,
  history: ReadonlyArray<ChatMessage>,
  existingReport: ReportDocument | undefined,
  window: { startMs: number; endMs: number; index: number },
  redactText: boolean,
): string {
  const narrativeTimeline = buildInterleavedNarrativeTimeline(transcripts, events, keyframes);
  const durationRule = buildDurationBudgetInstruction(session.durationMs);
  const frameIndex = buildFrameIndex(imageAttachments, keyframes, frameNotes);
  const internalHint =
    instruction.trim() || session.userGoalPrompt.trim()
      ? ''
      : '内部执行目标：请深度理解本次录屏，剪枝去噪并生成高颜值人机双可读可视化报告。';

  const rawPrompt = [
    `会话页面：${session.pageContext.title || '未命名页面'} (${session.pageContext.url})`,
    `录屏时长：${formatFrameTime(session.durationMs)}（窗口 ${window.index + 1}：${formatFrameTime(window.startMs)}–${formatFrameTime(window.endMs)}）`,
    durationRule,
    `当前可用关键帧图片索引：\n${frameIndex}`,
    summarizeExistingReport(existingReport),
    history.length > 0
      ? `最近对话：\n${history
          .slice(-8)
          .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`)
          .join('\n')}`
      : '',
    narrativeTimeline,
    internalHint,
    `【用户指令】\n${userDisplayText}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return redactSensitiveText(rawPrompt, redactText);
}

function textOnlyTurn(
  profile: ModelProfile,
  content: string,
  finishReason: WorkbenchFinishReason | undefined,
  prompt: string,
  media: WorkbenchMedia,
  systemPrompt: string | undefined,
): WorkbenchToolTurn {
  const message =
    profile.protocol === 'google_gemini'
      ? { role: 'model', parts: [{ text: content }] }
      : { role: 'assistant', content };
  return {
    content,
    toolCalls: [],
    finishReason,
    nativeTurn: { protocol: profile.protocol, message, prompt, media, systemPrompt },
  };
}

/**
 * 每一轮成功修改报告后，在 documents[0] 上落一条简洁的版本快照（v1, v2, ...），
 * 避免一次生成内多次 add_report_block 制造大量碎片版本。
 */
function finalizeReportVersion(
  records: WorkbenchRecords,
  previousDoc: WorkbenchRecords['documents'][number] | undefined,
  summary: string,
): boolean {
  const current = records.documents[0];
  if (!current) return false;
  const changed =
    !previousDoc ||
    previousDoc.reportJson !== current.reportJson ||
    previousDoc.markdown !== current.markdown ||
    previousDoc.title !== current.title;
  if (!changed) return false;

  const prevVersions = previousDoc?.versions ?? [];
  const nextVersion = previousDoc
    ? Math.max(previousDoc.currentVersion, prevVersions.length) + 1
    : 1;
  const normalizedVersions =
    previousDoc && prevVersions.length === 0
      ? [
          {
            version: previousDoc.currentVersion,
            markdown: previousDoc.markdown,
            ...(previousDoc.reportJson ? { reportJson: previousDoc.reportJson } : {}),
            createdAt: previousDoc.updatedAt,
            summary: '初始版本',
          },
        ]
      : [...prevVersions];

  const versionEntry = {
    version: nextVersion,
    markdown: current.markdown,
    ...(current.reportJson ? { reportJson: current.reportJson } : {}),
    createdAt: Date.now(),
    summary,
  };

  records.documents = [
    GeneratedDocumentSchema.parse({
      ...current,
      currentVersion: nextVersion,
      versions: [...normalizedVersions, versionEntry],
      updatedAt: versionEntry.createdAt,
    }),
  ];
  return true;
}

function storeMarkdownAsReport(
  records: WorkbenchRecords,
  session: WalkthroughSession,
  markdown: string,
  skillId: string,
  availableFrameIds: ReadonlySet<string>,
): ReportDocument {
  const cleaned = sanitizeScreenshotReferences(markdown.trim(), availableFrameIds);
  const report = markdownToReportDocument({
    markdown: cleaned,
    fallbackTitle: session.title || '走查分析报告',
    session,
    skillId,
    generatedAt: Date.now(),
  });
  const existing = records.documents[0];
  const doc = GeneratedDocumentSchema.parse({
    id: existing?.id ?? newId(),
    sessionId: session.id,
    title: report.title,
    markdown: reportToMarkdown(report, [], 'files'),
    reportJson: JSON.stringify(report),
    currentVersion: existing?.currentVersion ?? 1,
    versions: existing?.versions ?? [],
    updatedAt: Date.now(),
  });
  records.documents = [doc];
  return report;
}

async function snapshot(storage: Storage, sessionId: string): Promise<UndoState> {
  const [records, screenshots, existingTranscript] = await Promise.all([
    snapshotWorkbenchRecords(storage, sessionId),
    listScreenshotsBySession(storage, sessionId),
    listAgentTranscript(storage, sessionId).catch(() => undefined),
  ]);
  return {
    sessionId,
    ...records,
    screenshotIds: screenshots.map(({ id }) => id),
    ...(existingTranscript?.messages ? { agentTranscript: existingTranscript.messages } : {}),
  };
}

export function resolveReportSessionTitle(
  session: Pick<WalkthroughSession, 'title'> & { pageContext: { title?: string } },
  heroTitle: string | undefined,
): string | undefined {
  const candidate = heroTitle?.trim() ?? '';
  if (!candidate) return undefined;
  const current = session.title?.trim() ?? '';
  const pageTitle = session.pageContext.title?.trim() ?? '';
  const isDefaultOrPageDerived =
    !current ||
    current === '未命名会话' ||
    (pageTitle.length > 0 && (current === pageTitle || current === pageTitle.slice(0, 36)));
  if (!isDefaultOrPageDerived) return undefined;
  return candidate.slice(0, 40);
}

export function createWorkbenchService(deps: {
  modelProxy: WorkbenchModelProxy;
  sessions: WorkbenchSessionAccess;
  sessionStorage: WorkbenchStorageArea;
  requestExtraFrame?: RequestExtraFrame;
  profiles?: () => Promise<ModelProfile[]>;
  templates?: () => Promise<Awaited<ReturnType<typeof listOutputTemplates>>>;
  hasPermission?: (originPattern: string) => Promise<boolean>;
  uploadGeminiVideo?: typeof uploadGeminiVideo;
  privacySettings?: PrivacySettingReader;
}) {
  const loadProfiles = deps.profiles ?? listModelProfiles;
  const loadTemplates = deps.templates ?? listOutputTemplates;
  const uploadVideo = deps.uploadGeminiVideo ?? uploadGeminiVideo;
  let requestExtraFrame: RequestExtraFrame =
    deps.requestExtraFrame ??
    (async () => {
      throw new Error('当前会话不支持补抽高清帧');
    });

  let steerHandler: (message: string) => boolean = () => false;
  let followUpHandler: (message: string) => boolean = () => false;
  const queuedFollowUps: string[] = [];
  let activeRun: { signal?: AbortSignal; done: Promise<unknown> } | undefined;

  async function withSession<T>(
    sessionId: string,
    fn: (storage: Storage, session: WalkthroughSession) => Promise<T>,
  ): Promise<T> {
    const session = await deps.sessions.get(sessionId);
    if (!session || session.status !== 'ready') throw new Error('只能处理已完成的录制');
    const storage = createStorage(await openWalkthroughDB());
    try {
      return await fn(storage, session);
    } finally {
      storage.db.close();
    }
  }

  async function run(
    raw: unknown,
    mode: 'organize' | 'chat',
    options: WorkbenchRunOptions = {},
    resumeRunRecord?: AgentRunRecord,
  ): Promise<WorkbenchResponse> {
    if (activeRun) {
      if (activeRun.signal?.aborted) {
        await activeRun.done.catch(() => undefined);
      } else {
        return { ok: false, error: '已有工作台请求正在运行，请稍后重试' };
      }
    }
    const parsed =
      mode === 'organize'
        ? WorkbenchOrganizeRequestSchema.safeParse(raw)
        : WorkbenchChatRequestSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: '工作台请求无效' };

    let resolveDone!: () => void;
    const currentRun = {
      signal: options.signal,
      done: new Promise<void>((resolve) => {
        resolveDone = resolve;
      }),
    };
    activeRun = currentRun;
    queuedFollowUps.length = 0;
    const data = parsed.data as {
      sessionId: string;
      profileId: string;
      templateId: string;
      instruction?: string;
      nativeVideoPreferred?: boolean;
      publicVideoUrl?: string;
    };

    try {
      options.signal?.throwIfAborted();
      return await withSession(data.sessionId, async (storage, session) => {
        const profiles = await loadProfiles();
        let profile = profiles.find((item) => item.id === data.profileId);
        const template = resolveOutputTemplate(
          await loadTemplates(),
          data.templateId,
          session.outputTemplateSnapshot,
        );
        if (!profile || !template) throw new Error('模型配置或预设 Skill 不存在');

        const cleanInstruction = (data.instruction ?? '').trim();
        const userDisplayText =
          cleanInstruction ||
          session.userGoalPrompt.trim() ||
          `生成「${template.name}」报告`;
        options.emit?.({ type: 'run_started', userDisplayText });

        const chunks = await listMediaChunks(storage, session.id, 'av');
        const blob = chunks.length > 0 ? mergeChunksToBlob(chunks).blob : new Blob();
        let frames = await listPresentationFrames(storage, session.id);
        const events =
          options.events ??
          alignWorkbenchEvents(await listEventsBySession(storage, session.id), chunks, session);

        if (frames.length === 0 && chunks.length > 0 && session.durationMs > 0) {
          const eventTimes = [...new Set(events.map((event) => event.timestampMs))].slice(0, 12);
          const anchors =
            eventTimes.length > 0 ? eventTimes : [Math.floor(session.durationMs / 2)];
          for (const timestampMs of anchors) {
            options.signal?.throwIfAborted();
            try {
              await requestExtraFrame(session.id, timestampMs, options.signal);
            } catch {
              options.signal?.throwIfAborted();
            }
          }
          frames = await listPresentationFrames(storage, session.id);
        }

        const keyframes: KeyframeInput[] = frames.map((frame) => {
          const image = getAiPayloadBlob(frame);
          return {
            timestampMs: frame.timestampMs,
            mimeType: image.type || frame.mimeType,
            sizeBytes: image.size,
          };
        });

        const advancedRoles = await getModelRolesEnabled();
        const roleAssignments = advancedRoles ? await getModelRoleAssignments() : {};
        const nativeVideoPreferred = mode === 'organize' ? (data.nativeVideoPreferred ?? false) : false;
        const publicVideoUrl = mode === 'organize' ? data.publicVideoUrl : undefined;

        let plan = buildRoutePlan({
          profile,
          video: {
            durationMs: session.durationMs,
            sizeBytes: blob.size,
            mimeType: videoMimeType(blob.type, publicVideoUrl),
            publicVideoUrl,
          },
          keyframes,
          nativeVideoPreferred,
        });
        if (plan.includeKeyframes && roleAssignments.vision) {
          profile = profiles.find((c) => c.id === roleAssignments.vision) ?? profile;
          plan = buildRoutePlan({
            profile,
            video: {
              durationMs: session.durationMs,
              sizeBytes: blob.size,
              mimeType: videoMimeType(blob.type, publicVideoUrl),
              publicVideoUrl,
            },
            keyframes,
            nativeVideoPreferred,
          });
        } else if (plan.tier === '4' && roleAssignments.reasoning) {
          profile = profiles.find((c) => c.id === roleAssignments.reasoning) ?? profile;
          plan = buildRoutePlan({
            profile,
            video: {
              durationMs: session.durationMs,
              sizeBytes: blob.size,
              mimeType: videoMimeType(blob.type),
            },
            keyframes,
            nativeVideoPreferred: false,
          });
        }

        const transcripts = await listTranscriptsBySession(storage, session.id);
        const previous = await snapshot(storage, session.id);
        const records: WorkbenchRecords = {
          items: [...previous.items],
          documents: resumeRunRecord?.stagedDocument
            ? [resumeRunRecord.stagedDocument]
            : [...previous.documents],
          messages: [...previous.messages],
        };

        // Mainstream pre-run checkpoint: capture BOTH report & transcript BEFORE this run mutates anything.
        if (!resumeRunRecord) {
          try {
            const existingCps = await listSessionCheckpoints(storage, session.id);
            const userTurnIndex = (previous.agentTranscript ?? []).filter((m) => m.role === 'user').length;
            await putSessionCheckpoint(storage, {
              id: newId(),
              sessionId: session.id,
              label: userDisplayText.slice(0, 60),
              createdAt: Date.now(),
              userTurnIndex,
              ...(previous.documents[0]?.currentVersion !== undefined
                ? { reportVersion: previous.documents[0].currentVersion }
                : {}),
              documents: previous.documents,
              items: previous.items,
              messages: previous.messages,
              agentTranscript: previous.agentTranscript ?? [],
            });
            // Cap stored checkpoints per session at 15 oldest-evicted
            if (existingCps.length >= 15) {
              const oldest = existingCps.slice(0, existingCps.length - 14);
              await Promise.all(oldest.map((cp) => storage.db.delete('checkpoints', cp.id)));
            }
          } catch {
            /* checkpoint capture failure must never block generation */
          }
        }

        const runId = resumeRunRecord?.runId ?? newId();
        const runStartedAt = resumeRunRecord?.startedAt ?? Date.now();
        const baseTurns = resumeRunRecord?.turns ?? 0;
        const runUsage = {
          input: resumeRunRecord?.usage?.input ?? 0,
          output: resumeRunRecord?.usage?.output ?? 0,
          cacheRead: resumeRunRecord?.usage?.cacheRead ?? 0,
          totalTokens: resumeRunRecord?.usage?.totalTokens ?? 0,
        };
        const telemetryCollector = createRunTelemetryCollector({
          runId,
          sessionId: session.id,
          mode,
          profileName: profile.profileName,
          modelId: profile.modelId,
          protocol: profile.protocol,
          routeTier: plan.tier,
          startedAt: runStartedAt,
        });
        let latestRunRecord: AgentRunRecord = {
          runId,
          sessionId: session.id,
          mode,
          profileId: profile.id,
          templateId: template.id,
          instruction: cleanInstruction,
          status: 'running',
          turns: baseTurns,
          startedAt: runStartedAt,
          updatedAt: Date.now(),
          ...(records.documents[0] ? { stagedDocument: records.documents[0] } : {}),
          ...(resumeRunRecord?.stagedMessages ? { stagedMessages: resumeRunRecord.stagedMessages } : {}),
          usage: { ...runUsage },
        };
        await putAgentRun(storage, latestRunRecord).catch(() => undefined);

        const privacy = await deps.privacySettings?.get([
          SETTINGS_STORAGE_KEY,
          LEGACY_PRIVACY_STORAGE_KEY,
        ]);
        const effectiveSettings = parseSettings(
          privacy?.[SETTINGS_STORAGE_KEY],
          privacy?.[LEGACY_PRIVACY_STORAGE_KEY],
        );
        const redactText = effectiveSettings.privacyRedactionEnabled;
        const retrySettings = effectiveSettings.agentRetry;
        const contextConfig = effectiveSettings.contextConfig;
        const maxAgentTurns = contextConfig.maxAgentTurns ?? MAX_AGENT_TURNS;

        const summarizeWithMainModel = async (
          targetProfile: ModelProfile,
          compactionPrompt: string,
          signal?: AbortSignal,
        ): Promise<string> => {
          const body: Record<string, unknown> =
            targetProfile.protocol === 'google_gemini'
              ? {
                  systemInstruction: {
                    parts: [{ text: '你是精准的中文上下文压缩摘要引擎，只输出结构化 Markdown 摘要，不调用任何工具。' }],
                  },
                  contents: [{ role: 'user', parts: [{ text: compactionPrompt }] }],
                }
              : {
                  messages: [
                    {
                      role: 'system',
                      content: '你是精准的中文上下文压缩摘要引擎，只输出结构化 Markdown 摘要，不调用任何工具。',
                    },
                    { role: 'user', content: compactionPrompt },
                  ],
                };
          const raw = await withSameModelRetry(
            () => deps.modelProxy.requestCompletion(targetProfile.id, body, { signal }),
            {
              enabled: retrySettings.enabled,
              maxRetries: Math.min(3, retrySettings.maxRetries),
              baseDelayMs: retrySettings.baseDelayMs,
              maxDelayMs: retrySettings.maxDelayMs,
              signal,
            },
          );
          return extractPlainCompletionText(raw, targetProfile.protocol);
        };

        options.signal?.throwIfAborted();

        let uploadedVideo: { uri: string; mimeType: string } | undefined;
        if (plan.videoTransport === 'files-api' && blob.size > 14 * 1024 * 1024) {
          try {
            if (deps.hasPermission && !(await deps.hasPermission(endpointOriginPattern(profile.baseUrl)))) {
              throw new Error('请先授权访问 Gemini 文件上传域名');
            }
            uploadedVideo = await uploadVideo(profile, blob, undefined, { signal: options.signal });
          } catch {
            options.signal?.throwIfAborted();
            plan = {
              ...plan,
              tier: profile.capabilities.maxImagesPerTurn === 0 ? '4' : '2',
              media: profile.capabilities.maxImagesPerTurn === 0 ? 'transcript' : 'keyframes',
              reason: 'Gemini 视频上传失败，自动降级为本地关键帧与转写',
              videoTransport: undefined,
              includeVideo: false,
              includeKeyframes: profile.capabilities.maxImagesPerTurn > 0,
              fallbackTier: undefined,
            };
          }
        }

        const verifiedFilePaths = new Set<string>(
          events.flatMap((event) => {
            const path = event.sourceHint?.filePath?.trim();
            if (!path) return [];
            return event.sourceHint?.line !== undefined
              ? [path, `${path}:${event.sourceHint.line}`]
              : [path];
          }),
        );

        const useModelTools =
          profile.capabilities.supportsToolCalling &&
          (profile.thinkingDepth === undefined ||
            !modelThinkingParameters(profile, profile.thinkingDepth).withoutTools);

        let toolsRejected = false;
        let agentWarning: string | undefined;
        let lastAssistantSummary = '';
        let activeSteer: ((message: string) => boolean) | undefined;
        let activeFollowUp: ((message: string) => boolean) | undefined;
        steerHandler = (message) => activeSteer?.(message) ?? false;
        followUpHandler = (message) => {
          if (activeFollowUp) return activeFollowUp(message);
          if (activeRun === currentRun) {
            queuedFollowUps.push(message);
            return true;
          }
          return false;
        };

        const requestModel = (
          target: ModelProfile,
          body: Record<string, unknown>,
          requestOptions?: { signal?: AbortSignal },
        ) => deps.modelProxy.requestCompletion(target.id, body, requestOptions);

        const streamModel = deps.modelProxy.streamCompletion
          ? (
              target: ModelProfile,
              body: Record<string, unknown>,
              requestOptions?: { signal?: AbortSignal },
            ) => deps.modelProxy.streamCompletion!(target.id, body, requestOptions)
          : undefined;

        const windows =
          plan.tier === '1a' || plan.tier === '1b'
            ? [{ index: 0, startMs: 0, endMs: session.durationMs }]
            : plan.windows.length > 0
              ? plan.windows
              : [{ index: 0, startMs: 0, endMs: session.durationMs }];

        const cachedVisionEntries = await listFrameVisionCacheBySession(storage, session.id).catch(
          () => [],
        );
        const frameNotes = new Map<string, string>(
          cachedVisionEntries.map((entry) => [entry.screenshotId, entry.summary]),
        );
        for (const frame of frames) {
          if (!frameNotes.has(frame.id) && frame.visualAnchor?.label) {
            frameNotes.set(frame.id, frame.visualAnchor.label);
          }
        }

        const errorTimestamps = events
          .filter((ev) => ev.kind === 'console_error' || ev.kind === 'network_error')
          .map((ev) => ev.timestampMs);

        const framePriorityScore = (frame: ScreenshotRecord): number => {
          const src = sourceForFrame(frame, events);
          if (src === 'annotation') return 100;
          if (src === 'mark') return 90;
          if (errorTimestamps.some((ts) => Math.abs(ts - frame.timestampMs) <= 2_000)) return 80;
          if (src === 'click') return 40;
          return 10;
        };

        options.emit?.({ type: 'status', message: plan.reason, tier: plan.tier });

        for (const window of windows) {
          options.signal?.throwIfAborted();
          const windowFrames = frames.filter(
            (frame) => frame.timestampMs >= window.startMs && frame.timestampMs <= window.endMs,
          );
          const windowTranscripts = transcripts.filter(
            (seg) => seg.endMs >= window.startMs && seg.startMs <= window.endMs,
          );
          const windowEvents = events.filter(
            (ev) => ev.timestampMs >= window.startMs && ev.timestampMs <= window.endMs,
          );

          const reserveToolFrame = useModelTools ? 1 : 0;
          const capacity = Math.max(0, profile.capabilities.maxImagesPerTurn - reserveToolFrame);
          const turnImageCap = Math.min(4, capacity);
          const groups: Array<WorkbenchImage[]> = [];

          const toOriginalWorkbenchImage = (frame: ScreenshotRecord): WorkbenchImage => ({
            blob: getAiPayloadBlob(frame),
            references: [
              {
                id: frame.id,
                timestampMs: frame.timestampMs,
                source: sourceForFrame(frame, events),
              },
            ],
          });

          if (plan.media === 'contact-sheet' && capacity > 0 && windowFrames.length > 0) {
            // Coarse overview: at most 2 contact sheets (up to 12 frames) in ONE single pass
            const framesPerSheet = 6;
            const maxSheets = Math.min(2, capacity);
            const selected = windowFrames.slice(0, framesPerSheet * maxSheets);
            const images: WorkbenchImage[] = [];
            for (let i = 0; i < selected.length; i += framesPerSheet) {
              const slice = selected.slice(i, i + framesPerSheet);
              const columns: 2 | 3 = slice.length <= 4 ? 2 : 3;
              const sheetBlob = await createContactSheet(
                slice.map((frame, idx) => ({
                  frameNumber: frame.frameNumber ?? i + idx + 1,
                  timestampMs: frame.timestampMs,
                  width: frame.width,
                  height: frame.height,
                  image: getAiPayloadBlob(frame),
                })),
                columns,
              );
              images.push({
                blob: sheetBlob,
                references: slice.map((frame) => ({
                  id: frame.id,
                  timestampMs: frame.timestampMs,
                  source: sourceForFrame(frame, events),
                })),
              });
            }
            groups.push(images);
          } else if (plan.media === 'keyframes' && turnImageCap > 0 && windowFrames.length > 0) {
            if (windowFrames.length <= turnImageCap) {
              // Short/clean session (<=4 frames): attach originals directly without contact sheet
              groups.push(windowFrames.map(toOriginalWorkbenchImage));
            } else {
              // Coarse-to-Fine Visual Funnel: 1 single pass capped at <=4 images (1-2 Contact Sheets + up to 2 high-priority originals)
              const maxHighPriority = Math.min(2, Math.max(0, turnImageCap - 1));
              const ranked = [...windowFrames]
                .map((frame, idx) => ({ frame, idx, score: framePriorityScore(frame) }))
                .filter((entry) => entry.score >= 80)
                .sort((a, b) => b.score - a.score || a.idx - b.idx);
              const highPriorityFrames = ranked.slice(0, maxHighPriority).map((entry) => entry.frame);
              const highPrioritySet = new Set(highPriorityFrames.map((f) => f.id));
              const remainingFrames = windowFrames.filter((f) => !highPrioritySet.has(f.id));
              const maxSheets = Math.min(2, Math.max(1, turnImageCap - highPriorityFrames.length));
              const framesPerSheet = 6;
              const sheetPool = remainingFrames.slice(0, maxSheets * framesPerSheet);

              const funnelImages: WorkbenchImage[] = [];
              let sheetFailed = false;
              for (let i = 0; i < sheetPool.length; i += framesPerSheet) {
                const slice = sheetPool.slice(i, i + framesPerSheet);
                const columns: 2 | 3 = slice.length <= 4 ? 2 : 3;
                try {
                  const sheetBlob = await createContactSheet(
                    slice.map((frame, idx) => ({
                      frameNumber: frame.frameNumber ?? idx + 1,
                      timestampMs: frame.timestampMs,
                      width: frame.width,
                      height: frame.height,
                      image: getAiPayloadBlob(frame),
                    })),
                    columns,
                  );
                  funnelImages.push({
                    blob: sheetBlob,
                    references: slice.map((frame) => ({
                      id: frame.id,
                      timestampMs: frame.timestampMs,
                      source: sourceForFrame(frame, events),
                    })),
                  });
                } catch {
                  sheetFailed = true;
                  break;
                }
              }

              if (sheetFailed) {
                // Canvas-less environment fallback: pick high-priority + evenly spaced frames, strictly <= turnImageCap
                const chosen: ScreenshotRecord[] = [...highPriorityFrames];
                const chosenIds = new Set(chosen.map((f) => f.id));
                const rest = windowFrames.filter((f) => !chosenIds.has(f.id));
                const slotsLeft = turnImageCap - chosen.length;
                if (slotsLeft > 0 && rest.length > 0) {
                  const step = Math.max(1, Math.floor(rest.length / slotsLeft));
                  for (let i = 0; i < rest.length && chosen.length < turnImageCap; i += step) {
                    chosen.push(rest[i]!);
                  }
                }
                chosen.sort((a, b) => a.timestampMs - b.timestampMs);
                groups.push(chosen.map(toOriginalWorkbenchImage));
              } else {
                funnelImages.push(...highPriorityFrames.map(toOriginalWorkbenchImage));
                groups.push(funnelImages.slice(0, turnImageCap));
              }
            }
          } else if (plan.includeKeyframes && windowFrames.length > 0 && turnImageCap > 0) {
            groups.push(windowFrames.slice(0, turnImageCap).map(toOriginalWorkbenchImage));
          }
          if (groups.length === 0) groups.push([]);

          const allKeyframeRefs: FrameReference[] = frames.map((frame) => ({
            id: frame.id,
            timestampMs: frame.timestampMs,
            source: sourceForFrame(frame, events),
            ...(frame.eventId ? { eventId: frame.eventId } : {}),
          }));
          const { aliasToId: frameAliasMap } = buildFrameAliasMap(allKeyframeRefs);
          const frameLookup = new Map<string, ScreenshotRecord>(
            frames.map((frame) => [frame.id, frame]),
          );

          for (const [groupIndex, images] of groups.entries()) {
            options.signal?.throwIfAborted();
            const videoUri =
              plan.videoTransport === 'public-url' ? publicVideoUrl : uploadedVideo?.uri;
            const mixedMediaExclusive =
              (profile.protocol === 'google_gemini' &&
                profile.capabilities.supportsMixedVideoAndImage === false) ||
              (plan.tier === '1b' && plan.glmVideoImageExclusive);
            const imageAttachments = plan.includeKeyframes ? images : [];
            // Tier 1 / Tier 4 也能引用本会话全部真实关键帧 ID，绝不剥光截图！
            const availableFrameIds = new Set<string>(allKeyframeRefs.map(({ id }) => id));
            const sentExtraFrames = new Set<string>();

            const existingReport = parseReportDocument(records.documents[0]?.reportJson);
            const promptBody = buildUserPrompt(
              session,
              windowTranscripts,
              windowEvents,
              allKeyframeRefs,
              imageAttachments,
              frameNotes,
              data.instruction ?? '',
              userDisplayText,
              records.messages,
              existingReport,
              window,
              redactText,
            );
            const isFollowUpBatch = window.index > 0 || groupIndex > 0;
            const prompt = isFollowUpBatch
              ? `${promptBody}\n\n本窗口图集批次 ${groupIndex + 1}/${groups.length}，请增量调用 add_report_block 补充本批次关键发现，禁止再次调用 init_report。`
              : promptBody;

            const media: WorkbenchMedia = {
              images: imageAttachments.map(({ blob: image }) => image),
              video: plan.includeVideo
                ? plan.videoTransport === 'public-url' && videoUri
                  ? { uri: videoUri }
                  : profile.protocol === 'google_gemini'
                    ? uploadedVideo
                      ? { uri: uploadedVideo.uri, mimeType: uploadedVideo.mimeType }
                      : { blob, mimeType: blob.type || 'video/webm' }
                    : undefined
                : undefined,
            };
            if (mixedMediaExclusive && media.images.length > 0) media.video = undefined;

            // 非 Tool Calling 模型降级兜底：永远不抛 JSON 格式错误，直接生成精简 Markdown 并包装为 ReportDocument
            const runMarkdownFallback = async (): Promise<void> => {
              const fallbackSystemPrompt = buildWorkbenchSystemPrompt(
                redactSensitiveText(template.systemPrompt, redactText),
                imageAttachments,
                [],
                session.durationMs,
                false,
                allKeyframeRefs,
              );
              const completionOpts = {
                signal: options.signal,
                systemPrompt: fallbackSystemPrompt,
                stream: streamModel,
                allowStreamFallback: true,
                onDelta: (delta: { type: 'text_delta' | 'reasoning_delta'; delta: string }) =>
                  options.emit?.(delta),
              };
              const first = await withSameModelRetry(
                () =>
                  completeWorkbenchMarkdown(
                    profile!,
                    prompt,
                    media,
                    requestModel,
                    completionOpts,
                  ),
                {
                  enabled: retrySettings.enabled,
                  maxRetries: retrySettings.maxRetries,
                  baseDelayMs: retrySettings.baseDelayMs,
                  maxDelayMs: retrySettings.maxDelayMs,
                  signal: options.signal,
                  onRetryScheduled: (retryEvent) =>
                    options.emit?.({
                      type: 'retry_scheduled',
                      attempt: retryEvent.attempt,
                      maxRetries: retryEvent.maxRetries,
                      delayMs: retryEvent.delayMs,
                      reason: retryEvent.reason,
                      ...(retryEvent.status !== undefined ? { status: retryEvent.status } : {}),
                      resetPartial: true,
                    }),
                },
              );
              let markdown = first.markdown;
              let finishReason: WorkbenchFinishReason | undefined = first.finishReason;
              for (let count = 0; isTruncated(finishReason); count += 1) {
                if (count >= MAX_CONTINUATIONS) break;
                options.signal?.throwIfAborted();
                options.emit?.({
                  type: 'status',
                  message: `报告较长，正在自动续写（第 ${count + 1}/${MAX_CONTINUATIONS} 次）`,
                  tier: plan.tier,
                });
                const next = await withSameModelRetry(
                  () =>
                    continueWorkbenchConversation(
                      profile!,
                      { prompt, media, systemPrompt: fallbackSystemPrompt },
                      [
                        {
                          turn: textOnlyTurn(
                            profile!,
                            markdown,
                            finishReason,
                            prompt,
                            media,
                            fallbackSystemPrompt,
                          ),
                          results: [],
                        },
                      ],
                      { kind: 'continue' },
                      requestModel,
                      { ...completionOpts, allowStreamFallback: false },
                    ),
                  {
                    enabled: retrySettings.enabled,
                    maxRetries: retrySettings.maxRetries,
                    baseDelayMs: retrySettings.baseDelayMs,
                    maxDelayMs: retrySettings.maxDelayMs,
                    signal: options.signal,
                    onRetryScheduled: (retryEvent) =>
                      options.emit?.({
                        type: 'retry_scheduled',
                        attempt: retryEvent.attempt,
                        maxRetries: retryEvent.maxRetries,
                        delayMs: retryEvent.delayMs,
                        reason: retryEvent.reason,
                        ...(retryEvent.status !== undefined ? { status: retryEvent.status } : {}),
                        resetPartial: false,
                      }),
                  },
                );
                markdown += next.content;
                finishReason = next.finishReason;
              }
              const trimmed = markdown.trim();
              if (!trimmed) {
                lastAssistantSummary = '模型本轮未返回内容，请重试。';
                return;
              }
              const looksLikeReport =
                mode === 'organize' ||
                /^#\s/m.test(trimmed) ||
                /^##\s/m.test(trimmed) ||
                trimmed.length > 160;
              if (looksLikeReport) {
                const built = storeMarkdownAsReport(
                  records,
                  session,
                  trimmed,
                  template.id,
                  availableFrameIds,
                );
                lastAssistantSummary = `已为您整理报告《${built.title}》。`;
              } else {
                lastAssistantSummary = trimmed;
              }
            };

            if (!useModelTools) {
              await runMarkdownFallback();
              continue;
            }

            const agentSystemPrompt = buildWorkbenchSystemPrompt(
              redactSensitiveText(template.systemPrompt, redactText),
              imageAttachments,
              [],
              session.durationMs,
              true,
              allKeyframeRefs,
            );

            const runAgent = async (): Promise<void> => {
              const priorTranscript =
                mode === 'chat' && !resumeRunRecord
                  ? await listAgentTranscript(storage, session.id).catch(() => undefined)
                  : undefined;
              const priorMessages = resumeRunRecord?.stagedMessages ?? priorTranscript?.messages ?? [];
              let cleanedPrior = priorMessages.filter((msg) => msg.role !== 'system');
              // If resuming from a failed run whose trailing message is an errored/aborted assistant turn, strip it cleanly
              if (resumeRunRecord && cleanedPrior.at(-1)?.role === 'assistant') {
                const lastAsst = cleanedPrior.at(-1) as { stopReason?: string };
                if (lastAsst.stopReason === 'error' || lastAsst.stopReason === 'aborted') {
                  cleanedPrior = cleanedPrior.slice(0, -1);
                }
              }
              const hasHydratableHistory =
                (Boolean(resumeRunRecord) || (mode === 'chat' && !isFollowUpBatch)) &&
                cleanedPrior.some(
                  (msg) => msg.role === 'user' || msg.role === 'assistant' || isCompactionMessage(msg),
                );
              // Run boundary pruning ONCE on completed prior history before starting a new follow-up turn.
              // Resume runs keep their in-flight checkpoint untouched so active tool pairs stay verbatim.
              const hydratedInitialMessages: AgentMessage[] | undefined = hasHydratableHistory
                ? resumeRunRecord
                  ? cleanedPrior
                  : pruneCompletedTurnHistory(cleanedPrior, {
                      keepImageTurns: 0,
                      pruneOldToolOutputs: contextConfig.pruneOldToolOutputs,
                      frameNotes,
                    }).messages
                : undefined;
              const lastHydrated = hydratedInitialMessages?.at(-1);
              const canContinueDirectly =
                Boolean(resumeRunRecord) &&
                lastHydrated !== undefined &&
                (lastHydrated.role === 'user' || lastHydrated.role === 'toolResult');

              const imageContents: ImageContent[] = hasHydratableHistory
                ? []
                : await Promise.all(
                    imageAttachments.map(async ({ blob: imageBlob }) => ({
                      type: 'image' as const,
                      data: await blobToBase64(imageBlob),
                      mimeType: imageBlob.type || 'image/webp',
                    })),
                  );

              const budget = computeEffectiveInputBudget(profile!);
              let lastCalibration: RealUsageCalibration | undefined;
              let lastRawEstimatedTokens = 0;
              let lastCacheReadTokens = 0;
              let inRunCompaction:
                | { entry: CompactionSummaryMessage; anchorMessageCount: number }
                | undefined;

              const emitContextUsage = (usedTokens: number, imageCount: number) => {
                options.emit?.({
                  type: 'context_usage',
                  usedTokens,
                  budgetTokens: budget.effectiveInputBudget,
                  contextWindow: budget.contextWindow,
                  ratio: Math.min(2, Number((usedTokens / budget.effectiveInputBudget).toFixed(4))),
                  imageCount,
                  cacheReadTokens: lastCacheReadTokens,
                });
              };

              const transformContext = async (
                messages: AgentMessage[],
                signal?: AbortSignal,
              ): Promise<AgentMessage[]> => {
                const { systemMessages, activeMessages } = sliceActiveContextWindow(messages);
                const effectiveActive: AgentMessage[] =
                  inRunCompaction && !activeMessages.some((m) => isCompactionMessage(m) && m.id === inRunCompaction!.entry.id)
                    ? [
                        inRunCompaction.entry,
                        ...messages.slice(Math.min(messages.length, inRunCompaction.anchorMessageCount)).filter((m) => m.role !== 'system'),
                      ]
                    : activeMessages;

                // Cache-friendly intra-run L1 gating: keep active tool-loop messages strictly append-only
                // when estimated usage is below CACHE_FRIENDLY_L1_RATIO (55%) so provider KV-cache hits stay high.
                const untouchedCandidate = [...systemMessages, ...effectiveActive];
                const untouchedStats = estimateMessagesTokens(untouchedCandidate, profile!.protocol);
                const untouchedCalibrated = calibrateTokenEstimate(untouchedStats.totalTokens, lastCalibration);
                const untouchedRatio = untouchedCalibrated / budget.effectiveInputBudget;
                if (untouchedRatio < CACHE_FRIENDLY_L1_RATIO) {
                  lastRawEstimatedTokens = untouchedStats.totalTokens;
                  emitContextUsage(untouchedCalibrated, untouchedStats.imageCount);
                  return untouchedCandidate;
                }

                const l1 = applyL1MicroCompaction(effectiveActive, {
                  keepImageTurns: contextConfig.keepImageTurns,
                  pruneOldToolOutputs: contextConfig.pruneOldToolOutputs,
                  frameNotes,
                });
                const candidate = [...systemMessages, ...l1.messages];
                const rawStats = estimateMessagesTokens(candidate, profile!.protocol);
                lastRawEstimatedTokens = rawStats.totalTokens;
                const calibratedUsed = calibrateTokenEstimate(rawStats.totalTokens, lastCalibration);
                const ratio = calibratedUsed / budget.effectiveInputBudget;
                emitContextUsage(calibratedUsed, rawStats.imageCount);

                if (
                  contextConfig.autoCompactEnabled &&
                  ratio >= contextConfig.autoCompactThresholdRatio &&
                  l1.messages.length >= 4 &&
                  !inRunCompaction &&
                  !signal?.aborted
                ) {
                  options.emit?.({
                    type: 'status',
                    message: `上下文占用达 ${Math.round(ratio * 100)}%，正在自动压缩历史上下文…`,
                    tier: plan.tier,
                  });
                  try {
                    const liveReport = parseReportDocument(records.documents[0]?.reportJson);
                    const compacted = await compactConversationMessages({
                      allMessages: candidate,
                      profile: profile!,
                      keepRecentTokens: contextConfig.keepRecentTokens,
                      mode: 'auto',
                      reportOutline: summarizeExistingReport(liveReport),
                      summarize: (summaryPrompt) =>
                        summarizeWithMainModel(profile!, summaryPrompt, signal),
                    });
                    const keptTailCount = Math.max(0, compacted.activeLlmMessages.length - systemMessages.length - 1);
                    inRunCompaction = {
                      entry: compacted.entry,
                      anchorMessageCount: Math.max(systemMessages.length, messages.length - keptTailCount),
                    };
                    lastCalibration = undefined;
                    lastRawEstimatedTokens = compacted.afterTokens;
                    options.emit?.({
                      type: 'context_compacted',
                      beforeTokens: compacted.beforeTokens,
                      afterTokens: compacted.afterTokens,
                      savedTokens: compacted.savedTokens,
                      mode: 'auto',
                      summary: compacted.entry.summary,
                    });
                    telemetryCollector.recordCompaction();
                    const compactedStats = estimateMessagesTokens(
                      compacted.activeLlmMessages,
                      profile!.protocol,
                    );
                    emitContextUsage(compactedStats.totalTokens, compactedStats.imageCount);
                    return compacted.activeLlmMessages;
                  } catch {
                    // Auto-compaction failure must never abort the active turn; proceed with L1-trimmed context.
                  }
                }
                return candidate;
              };

              const makeAgentDeps = (
                initialMessagesOverride?: AgentMessage[],
                continueModeOverride = false,
              ) => ({
                profile: profile!,
                model: toPiModel(profile!),
                sessionId: session.id,
                maxTurns: maxAgentTurns,
                continueMode: continueModeOverride,
                ...(initialMessagesOverride && initialMessagesOverride.length > 0
                  ? { initialMessages: initialMessagesOverride }
                  : {}),
                ...(mode === 'organize'
                  ? {
                      coverOnlyGuard: {
                        shouldContinue: () => {
                          const currentDoc = parseReportDocument(records.documents[0]?.reportJson);
                          return Boolean(currentDoc && currentDoc.blocks.length <= 1);
                        },
                        continuationPrompt:
                          '你刚刚只建立了报告封面（hero），尚未添加正文可视化组件。请立刻调用 add_report_block 补充至少 2 个核心模块（如 visual_flow、step_timeline、issue_card 或 action_checklist），然后再用 1–2 句中文总结。',
                      },
                    }
                  : {}),
                transformContext,
                onTurnEnd: async (
                  turn: number,
                  usage?: { input: number; output: number; cacheRead: number; totalTokens: number },
                  snapshotData?: { messages: AgentMessage[]; hasToolCalls: boolean },
                ) => {
                  if (usage && usage.input > 0) {
                    lastCalibration = {
                      inputTokens: usage.input,
                      estimatedAtCapture: Math.max(1, lastRawEstimatedTokens),
                    };
                    lastCacheReadTokens = usage.cacheRead ?? 0;
                    runUsage.input += usage.input;
                    runUsage.output += usage.output ?? 0;
                    runUsage.cacheRead += usage.cacheRead ?? 0;
                    runUsage.totalTokens += usage.totalTokens ?? usage.input + (usage.output ?? 0);
                    telemetryCollector.recordUsage(usage);
                    emitContextUsage(usage.input, 0);
                  }
                  latestRunRecord = {
                    ...latestRunRecord,
                    status: 'running',
                    turns: baseTurns + turn,
                    updatedAt: Date.now(),
                    ...(records.documents[0] ? { stagedDocument: records.documents[0] } : {}),
                    ...(snapshotData?.messages
                      ? { stagedMessages: stripImagePayloadsForStorage(snapshotData.messages) }
                      : {}),
                    usage: { ...runUsage },
                  };
                  await putAgentRun(storage, latestRunRecord).catch(() => undefined);
                },
                streamFn: createWorkbenchStreamFn({
                  request: (target, body, signal) =>
                    deps.modelProxy.requestCompletion(target.id, body, { signal }),
                  ...(streamModel
                    ? {
                        stream: (
                          target: ModelProfile,
                          body: Record<string, unknown>,
                          signal?: AbortSignal,
                        ) => streamModel(target, body, { signal }),
                      }
                    : {}),
                  retry: {
                    enabled: retrySettings.enabled,
                    maxRetries: retrySettings.maxRetries,
                    baseDelayMs: retrySettings.baseDelayMs,
                    maxDelayMs: retrySettings.maxDelayMs,
                  },
                  streamIdleTimeoutMs: retrySettings.streamIdleTimeoutMs,
                  onRetryScheduled: (retryEvent) => {
                    telemetryCollector.recordRetry();
                    options.emit?.({
                      type: 'retry_scheduled',
                      attempt: retryEvent.attempt,
                      maxRetries: retryEvent.maxRetries,
                      delayMs: retryEvent.delayMs,
                      reason: retryEvent.reason,
                      ...(retryEvent.status !== undefined ? { status: retryEvent.status } : {}),
                      resetPartial: retryEvent.resetPartial,
                    });
                  },
                }),
                scope: {
                  sessionId: session.id,
                  skillId: template.id,
                  evidence: async (range: Parameters<typeof buildSessionEvidencePage>[3]) =>
                    buildSessionEvidencePage(
                      transcripts,
                      events,
                      allKeyframeRefs,
                      range,
                      session.durationMs,
                    ),
                  searchEvidence: async (
                    query: string,
                    kinds?: ReadonlyArray<'transcript' | 'interaction' | 'error'>,
                    limit?: number,
                  ) =>
                    searchSessionEvidence(
                      transcripts,
                      events,
                      allKeyframeRefs,
                      query,
                      kinds,
                      limit,
                    ),
                  inspectFrame: async (
                    screenshotId: string,
                    cropBox?: { x: number; y: number; w: number; h: number },
                    signal?: AbortSignal,
                  ) => {
                    signal?.throwIfAborted();
                    const canonicalId =
                      frameAliasMap.get(screenshotId.trim()) ??
                      frameAliasMap.get(screenshotId.trim().toUpperCase()) ??
                      screenshotId.trim();
                    const frame =
                      frameLookup.get(canonicalId) ??
                      findScreenshotPresentation(
                        await listScreenshotsBySession(storage, session.id),
                        canonicalId,
                      );
                    if (!frame || frame.sessionId !== session.id) {
                      throw new Error('找不到指定的 screenshotId，请核对当前关键帧索引');
                    }
                    const baseBlob = getAiPayloadBlob(frame);
                    const { blob: inspectedBlob, cropped } = await cropFrameBlob(baseBlob, cropBox);
                    signal?.throwIfAborted();
                    if (frame.visualAnchor?.label && !frameNotes.has(frame.id)) {
                      frameNotes.set(frame.id, frame.visualAnchor.label);
                      await putFrameVisionCache(storage, {
                        screenshotId: frame.id,
                        sessionId: session.id,
                        summary: frame.visualAnchor.label,
                        updatedAt: Date.now(),
                      }).catch(() => undefined);
                    }
                    return {
                      screenshotId: frame.id,
                      timestampMs: frame.timestampMs,
                      cropped,
                      image: {
                        data: await blobToBase64(inspectedBlob),
                        mimeType: inspectedBlob.type || frame.mimeType,
                      },
                      index: `[INSPECT_FRAME] id=${frame.id} time=${formatFrameTime(frame.timestampMs)}${cropped ? ' (局部放大)' : ''}`,
                    };
                  },
                  requestExtraFrame: async (timestampMs: number, signal?: AbortSignal) => {
                    const extracted = (await requestExtraFrame(
                      session.id,
                      timestampMs,
                      signal,
                    )) as { screenshotId?: unknown } | undefined;
                    const frameId =
                      typeof extracted?.screenshotId === 'string'
                        ? extracted.screenshotId
                        : undefined;
                    const frame = frameId
                      ? findScreenshotPresentation(
                          await listScreenshotsBySession(storage, session.id),
                          frameId,
                        )
                      : undefined;
                    if (!frame || frame.sessionId !== session.id) return { timestampMs };
                    const maxTurnImages = profile!.capabilities.maxImagesPerTurn;
                    const canAttach =
                      sentExtraFrames.size < Math.max(0, maxTurnImages - media.images.length);
                    availableFrameIds.add(frame.id);
                    frameLookup.set(frame.id, frame);
                    if (!canAttach) {
                      return {
                        screenshotId: frame.id,
                        timestampMs: frame.timestampMs,
                        imageAvailable: false,
                        explanation: '已保存高清帧，但超出模型单轮图片上限。',
                      };
                    }
                    const frameBlob = getAiPayloadBlob(frame);
                    const index = `[IMG_EXTRA] id=${frame.id} time=${formatFrameTime(frame.timestampMs)} (${frame.timestampMs}ms) source=${sourceForFrame(frame, events)}`;
                    sentExtraFrames.add(index);
                    return {
                      screenshotId: frame.id,
                      timestampMs: frame.timestampMs,
                      image: {
                        data: await blobToBase64(frameBlob),
                        mimeType: frameBlob.type || frame.mimeType,
                      },
                      index,
                    };
                  },
                },
                records,
                systemPrompt: agentSystemPrompt,
                emit: (event: Parameters<NonNullable<WorkbenchStreamOptions['emit']>>[0]) => {
                  if (event.type === 'text_delta' || event.type === 'reasoning_delta') {
                    telemetryCollector.recordFirstToken();
                  } else if (event.type === 'tool_done') {
                    telemetryCollector.recordToolResult(event.tool, event.durationMs ?? 0, Boolean(event.error));
                  }
                  options.emit?.(event);
                },
                sanitize: (call: Parameters<typeof sanitizeReportToolCall>[0]) =>
                  sanitizeReportToolCall(
                    call,
                    availableFrameIds,
                    verifiedFilePaths,
                    frameLookup,
                    frameAliasMap,
                  ),
                frameAliasMap,
                signal: options.signal,
                thinkingLevel: toThinkingLevel(profile!.thinkingDepth),
              });

              const effectivePrompt = resumeRunRecord
                ? `上次任务在第 ${baseTurns} 步中断，当前报告草稿已恢复。${summarizeExistingReport(parseReportDocument(records.documents[0]?.reportJson))}\n\n请接着完成剩余构建任务并用 2–3 句中文总结。`
                : hasHydratableHistory
                  ? buildFollowUpChatPrompt(existingReport, userDisplayText, redactText)
                  : prompt;
              const agentInput =
                imageContents.length > 0
                  ? { text: effectivePrompt, images: imageContents }
                  : effectivePrompt;
              const handle = runWorkbenchAgent(
                makeAgentDeps(hydratedInitialMessages, canContinueDirectly) as Parameters<typeof runWorkbenchAgent>[0],
                agentInput,
              );

              activeSteer = (message) => handle.steer(message);
              activeFollowUp = (message) => handle.followUp(message);
              while (queuedFollowUps.length > 0) {
                const queued = queuedFollowUps.shift();
                if (queued) handle.followUp(queued);
              }
              let outcome: Awaited<typeof handle.done>;
              let collectedMessages: ReturnType<typeof handle.messages>;
              try {
                outcome = await handle.done;
                collectedMessages = handle.messages();
              } finally {
                activeSteer = undefined;
                activeFollowUp = undefined;
              }

              // L3 Reactive Context Overflow Recovery (strictly same-model, max 1 forced compaction retry)
              if (outcome.stopReason === 'error' && !options.signal?.aborted) {
                const decodedErr = decodeEndpointStatus(outcome.errorMessage ?? '');
                const errInstance =
                  decodedErr.status !== undefined
                    ? new ModelEndpointError(decodedErr.status, decodedErr.message)
                    : new Error(decodedErr.message);
                if (classifyModelError(errInstance).kind === 'context_overflow') {
                  options.emit?.({
                    type: 'status',
                    message: '上下文超过模型上限，正在强制压缩历史并重试当前请求…',
                    tier: plan.tier,
                  });
                  try {
                    // Strip trailing failed assistant message and current prompt before forcing compaction
                    const withoutError =
                      collectedMessages.at(-1)?.role === 'assistant'
                        ? collectedMessages.slice(0, -1)
                        : collectedMessages;
                    const withoutLastUser =
                      withoutError.at(-1)?.role === 'user'
                        ? withoutError.slice(0, -1)
                        : withoutError;
                    const l1Aggressive = applyL1MicroCompaction(withoutLastUser, {
                      keepImageTurns: 0,
                      pruneOldToolOutputs: true,
                      keepRecentToolTurns: 0,
                      frameNotes,
                    });

                    let recoveryInitial: AgentMessage[] | undefined;
                    if (l1Aggressive.messages.filter((m) => m.role !== 'system').length >= 2) {
                      const liveReport = parseReportDocument(records.documents[0]?.reportJson);
                      const forced = await compactConversationMessages({
                        allMessages: l1Aggressive.messages,
                        profile: profile!,
                        keepRecentTokens: Math.min(4_000, contextConfig.keepRecentTokens),
                        mode: 'auto',
                        forceAll: true,
                        reportOutline: summarizeExistingReport(liveReport),
                        summarize: (summaryPrompt) =>
                          summarizeWithMainModel(profile!, summaryPrompt, options.signal),
                      });
                      inRunCompaction = undefined;
                      options.emit?.({
                        type: 'context_compacted',
                        beforeTokens: forced.beforeTokens,
                        afterTokens: forced.afterTokens,
                        savedTokens: forced.savedTokens,
                        mode: 'auto',
                        summary: forced.entry.summary,
                      });
                      recoveryInitial = forced.updatedFullTranscript.filter((m) => m.role !== 'system');
                    }

                    // Retry ONCE on the exact same model (dropping attached images if overflow occurred on first turn)
                    if (recoveryInitial || imageContents.length > 0) {
                      const retryHandle = runWorkbenchAgent(
                        makeAgentDeps(recoveryInitial, false) as Parameters<typeof runWorkbenchAgent>[0],
                        effectivePrompt,
                      );
                      activeSteer = (message) => retryHandle.steer(message);
                      activeFollowUp = (message) => retryHandle.followUp(message);
                      try {
                        outcome = await retryHandle.done;
                        collectedMessages = retryHandle.messages();
                      } finally {
                        activeSteer = undefined;
                        activeFollowUp = undefined;
                      }
                    }
                  } catch {
                    // Preserve original overflow error if L3 compaction itself cannot succeed
                  }
                }
              }

              // Persist incremental failure / abort checkpoint so user can cleanly Resume or Discard without corrupting published v1
              if (outcome.stopReason === 'aborted' || outcome.stopReason === 'error') {
                const finalStatus = outcome.stopReason === 'aborted' ? 'aborted' : 'failed';
                latestRunRecord = {
                  ...latestRunRecord,
                  status: finalStatus,
                  turns: baseTurns + outcome.turns,
                  updatedAt: Date.now(),
                  endedAt: Date.now(),
                  ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
                  ...(records.documents[0] ? { stagedDocument: records.documents[0] } : {}),
                  stagedMessages: stripImagePayloadsForStorage(collectedMessages),
                  usage: { ...runUsage },
                  telemetry: telemetryCollector.finalize(
                    finalStatus,
                    baseTurns + outcome.turns,
                    outcome.errorMessage,
                  ) as unknown as Record<string, unknown>,
                };
                await putAgentRun(storage, latestRunRecord).catch(() => undefined);
              }

              // 多轮对话历史完整持久化：已由 initialMessages 连续承接，不再做盲目 slice(-40) 拆断 toolCall/toolResult
              if (outcome.stopReason !== 'aborted' && outcome.stopReason !== 'error') {
                try {
                  let transcriptToPersist: AgentMessage[] = collectedMessages;
                  if (
                    inRunCompaction &&
                    !transcriptToPersist.some(
                      (m) => isCompactionMessage(m) && m.id === inRunCompaction!.entry.id,
                    )
                  ) {
                    const insertAt = Math.min(
                      transcriptToPersist.length,
                      Math.max(1, inRunCompaction.anchorMessageCount),
                    );
                    transcriptToPersist = [
                      ...transcriptToPersist.slice(0, insertAt),
                      inRunCompaction.entry,
                      ...transcriptToPersist.slice(insertAt),
                    ];
                  }
                  if (!hasHydratableHistory && mode === 'chat' && priorMessages.length > 0) {
                    transcriptToPersist = [
                      ...priorMessages,
                      ...transcriptToPersist.filter((msg) => msg.role !== 'system'),
                    ];
                  }
                  await saveAgentTranscript(
                    storage,
                    serializeAgentMessages(session.id, transcriptToPersist),
                  );
                } catch {
                  /* transcript persistence failure must never mask the run outcome */
                }
              }

              if (outcome.stopReason === 'aborted') {
                throw new DOMException('已停止生成', 'AbortError');
              }

              const docChanged =
                records.documents[0]?.reportJson !== previous.documents[0]?.reportJson;
              if (outcome.truncatedToolTurns && outcome.truncatedToolTurns > 0 && !docChanged) {
                throw new Error(
                  '模型输出在工具参数中途被截断，本轮未写入报告；请提高最大输出 Token 上限或缩短录制后重试',
                );
              }
              if (outcome.stopReason === 'error') {
                const decoded = decodeEndpointStatus(outcome.errorMessage ?? '模型整理失败');
                throw decoded.status === undefined
                  ? new Error(decoded.message)
                  : new ModelEndpointError(decoded.status, decoded.message);
              }
              if (outcome.capped) {
                agentWarning = `已达到单轮最多 ${maxAgentTurns} 步上限，已完成的报告模块均已保留`;
                options.emit?.({ type: 'status', message: agentWarning, tier: plan.tier });
              }

              const finalText = outcome.finalText.trim();
              const finalReport = parseReportDocument(records.documents[0]?.reportJson);
              if (mode === 'organize' && (!finalReport || finalReport.blocks.length <= 1)) {
                if (isMeaningfulReportText(finalText)) {
                  storeMarkdownAsReport(records, session, finalText, template.id, availableFrameIds);
                } else {
                  throw new Error('模型本轮未能生成有效报告内容，建议切换支持工具调用的模型或重试');
                }
              }
              if (finalText) lastAssistantSummary = finalText;
            };

            try {
              await runAgent();
            } catch (error) {
              if (toolsRejected || !isToolRejection(error)) throw error;
              options.signal?.throwIfAborted();
              toolsRejected = true;
              await runMarkdownFallback();
            }
          }
        }

        const versionSummary =
          mode === 'chat'
            ? (data.instruction ?? '').slice(0, 60) || '对话微调'
            : `${template.name}生成`;
        const reportUpdated = finalizeReportVersion(records, previous.documents[0], versionSummary);

        if (mode === 'chat') {
          const now = Date.now();
          records.messages.push({
            id: newId(),
            sessionId: session.id,
            role: 'user',
            content: data.instruction ?? '',
            createdAt: now,
            modelProfileId: profile.id,
          });
          const latestReport = parseReportDocument(records.documents[0]?.reportJson);
          const fallbackReply = latestReport
            ? `已更新报告《${getHeroBlock(latestReport).title}》。`
            : '已完成本次处理。';
          records.messages.push({
            id: newId(),
            sessionId: session.id,
            role: 'assistant',
            content: lastAssistantSummary || fallbackReply,
            createdAt: now + 1,
            modelProfileId: profile.id,
          });
        }

        options.signal?.throwIfAborted();
        await commitWorkbenchRecords(storage, session.id, previous, records, options.signal);
        if (reportUpdated && records.documents[0]) {
          const savedReport = parseReportDocument(records.documents[0].reportJson);
          const reportCaptions = extractReportFrameCaptions(savedReport);
          const nowTs = Date.now();
          await Promise.all(
            [...reportCaptions.entries()].map(([screenshotId, summary]) =>
              putFrameVisionCache(storage, {
                screenshotId,
                sessionId: session.id,
                summary,
                updatedAt: nowTs,
              }).catch(() => undefined),
            ),
          );
          const autoTitle = resolveReportSessionTitle(
            session,
            savedReport ? getHeroBlock(savedReport).title : records.documents[0].title,
          );
          if (autoTitle) {
            await renameReadySession(storage, session.id, autoTitle).catch(() => undefined);
          }
        }
        await deps.sessionStorage.set(workbenchUndoKey(session.id), { before: previous, after: records });
        await putAgentRun(storage, {
          ...latestRunRecord,
          status: 'completed',
          updatedAt: Date.now(),
          endedAt: Date.now(),
          stagedDocument: undefined,
          stagedMessages: undefined,
          usage: { ...runUsage },
          telemetry: telemetryCollector.finalize(
            'completed',
            latestRunRecord.turns,
          ) as unknown as Record<string, unknown>,
        }).catch(() => undefined);

        return {
          ok: true,
          tier: plan.tier,
          reason: [plan.reason, agentWarning].filter(Boolean).join('；'),
          view: reportUpdated || records.documents.length > 0 ? 'document' : 'chat',
          undoAvailable: true,
        };
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '模型整理失败' };
    } finally {
      followUpHandler = () => false;
      queuedFollowUps.length = 0;
      if (activeRun === currentRun) activeRun = undefined;
      resolveDone();
    }
  }

  return {
    setExtraFrameRequester(requester: RequestExtraFrame) {
      requestExtraFrame = requester;
    },
    steer: (_requestId: string, message: string) => steerHandler(message),
    followUp: (_requestId: string, message: string) => followUpHandler(message),
    organize: (raw: unknown, options?: WorkbenchRunOptions) => run(raw, 'organize', options),
    chat: (raw: unknown, options?: WorkbenchStreamOptions) => run(raw, 'chat', options),
    async resumeRun(
      raw: unknown,
      options?: WorkbenchStreamOptions,
    ): Promise<WorkbenchResponse> {
      const parsed = WorkbenchResumeRequestSchema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: '断点恢复参数无效' };
      const storage = createStorage(await openWalkthroughDB());
      let runRecord: AgentRunRecord | undefined;
      try {
        runRecord = await getAgentRun(storage, parsed.data.runId);
      } finally {
        storage.db.close();
      }
      if (!runRecord || runRecord.sessionId !== parsed.data.sessionId) {
        return { ok: false, error: '找不到可恢复的运行断点' };
      }
      if (runRecord.status === 'completed') {
        return { ok: false, error: '该次运行已完成，无需恢复' };
      }
      const resumePayload = {
        sessionId: runRecord.sessionId,
        profileId: parsed.data.profileId || runRecord.profileId,
        templateId: runRecord.templateId,
        instruction: runRecord.instruction || (runRecord.mode === 'chat' ? '继续上一轮处理' : ''),
      };
      return run(resumePayload, runRecord.mode, options, runRecord);
    },
    async getRecoveryState(sessionId: string): Promise<WorkbenchRecoveryState> {
      const storage = createStorage(await openWalkthroughDB());
      try {
        const [recoverable, checkpoints] = await Promise.all([
          getLatestRecoverableAgentRun(storage, sessionId),
          listSessionCheckpoints(storage, sessionId),
        ]);
        const stagedBlocks = parseReportDocument(recoverable?.stagedDocument?.reportJson)?.blocks.length ?? 0;
        const canSurfaceRecoverable =
          recoverable &&
          (recoverable.status === 'failed' ||
            recoverable.status === 'interrupted' ||
            (recoverable.status === 'running' && !activeRun));
        const recoverableStatus: 'failed' | 'interrupted' =
          recoverable?.status === 'failed' ? 'failed' : 'interrupted';
        return {
          ...(canSurfaceRecoverable
            ? {
                recoverableRun: {
                  runId: recoverable.runId,
                  mode: recoverable.mode,
                  status: recoverableStatus,
                  turns: recoverable.turns,
                  updatedAt: recoverable.updatedAt,
                  ...(recoverable.errorMessage ? { errorMessage: recoverable.errorMessage } : {}),
                  stagedBlockCount: stagedBlocks,
                },
              }
            : {}),
          checkpoints: checkpoints.map((cp) => ({
            id: cp.id,
            label: cp.label,
            createdAt: cp.createdAt,
            userTurnIndex: cp.userTurnIndex,
            ...(cp.reportVersion !== undefined ? { reportVersion: cp.reportVersion } : {}),
          })),
        };
      } finally {
        storage.db.close();
      }
    },
    async discardRun(sessionId: string, runId: string): Promise<{ ok: boolean; error?: string }> {
      const storage = createStorage(await openWalkthroughDB());
      try {
        const existing = await getAgentRun(storage, runId);
        if (existing && existing.sessionId === sessionId) {
          await deleteAgentRun(storage, runId);
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '丢弃断点失败' };
      } finally {
        storage.db.close();
      }
    },
    async rewindToCheckpoint(sessionId: string, checkpointId: string): Promise<WorkbenchResponse> {
      if (activeRun) return { ok: false, error: '当前有任务正在运行，请先停止后再回溯' };
      const storage = createStorage(await openWalkthroughDB());
      try {
        const checkpoint = await getSessionCheckpoint(storage, checkpointId);
        if (!checkpoint || checkpoint.sessionId !== sessionId) {
          return { ok: false, error: '找不到指定的历史检查点' };
        }
        const current = await snapshotWorkbenchRecords(storage, sessionId);
        await commitWorkbenchRecords(storage, sessionId, current, {
          items: checkpoint.items,
          documents: checkpoint.documents,
          messages: checkpoint.messages,
        });
        if (checkpoint.agentTranscript.length > 0) {
          await saveAgentTranscript(
            storage,
            serializeAgentMessages(sessionId, checkpoint.agentTranscript),
          );
        } else {
          await storage.db.delete('agentTranscripts', sessionId);
        }
        await deleteSessionCheckpointsAfter(storage, sessionId, checkpoint.createdAt);
        const latestRecoverable = await getLatestRecoverableAgentRun(storage, sessionId);
        if (latestRecoverable) await deleteAgentRun(storage, latestRecoverable.runId);
        await deps.sessionStorage.remove(workbenchUndoKey(sessionId));
        return { ok: true, undoAvailable: false };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '回溯失败' };
      } finally {
        storage.db.close();
      }
    },
    requestExtraFrame: (sessionId: string, timestampMs: number, signal?: AbortSignal) =>
      withSession(sessionId, () => requestExtraFrame(sessionId, timestampMs, signal)),
    async compactContext(raw: unknown): Promise<WorkbenchCompactResponse> {
      if (activeRun) {
        return { ok: false, error: '当前有 Agent 任务正在运行，请待本轮完成后再压缩上下文' };
      }
      const parsed = WorkbenchCompactRequestSchema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: '上下文压缩请求参数无效' };
      try {
        return await withSession(parsed.data.sessionId, async (storage, session) => {
          const profiles = await loadProfiles();
          const profile = profiles.find((item) => item.id === parsed.data.profileId);
          if (!profile) return { ok: false, error: '当前所选模型配置不存在' };

          const privacy = await deps.privacySettings?.get([
            SETTINGS_STORAGE_KEY,
            LEGACY_PRIVACY_STORAGE_KEY,
          ]);
          const effectiveSettings = parseSettings(
            privacy?.[SETTINGS_STORAGE_KEY],
            privacy?.[LEGACY_PRIVACY_STORAGE_KEY],
          );

          const transcriptRecord = await listAgentTranscript(storage, session.id);
          const allMessages = transcriptRecord?.messages ?? [];
          if (!allMessages.some((m) => m.role === 'user' || m.role === 'assistant')) {
            return { ok: false, error: '当前会话尚无对话上下文可压缩' };
          }
          const records = await snapshotWorkbenchRecords(storage, session.id);
          const liveReport = parseReportDocument(records.documents[0]?.reportJson);
          const compacted = await compactConversationMessages({
            allMessages,
            profile,
            keepRecentTokens: effectiveSettings.contextConfig.keepRecentTokens,
            mode: 'manual',
            focusInstruction: parsed.data.focusInstruction,
            reportOutline: summarizeExistingReport(liveReport),
            summarize: async (summaryPrompt) => {
              const body: Record<string, unknown> =
                profile.protocol === 'google_gemini'
                  ? {
                      systemInstruction: {
                        parts: [{ text: '你是精准的中文上下文压缩摘要引擎，只输出结构化 Markdown 摘要，不调用任何工具。' }],
                      },
                      contents: [{ role: 'user', parts: [{ text: summaryPrompt }] }],
                    }
                  : {
                      messages: [
                        {
                          role: 'system',
                          content: '你是精准的中文上下文压缩摘要引擎，只输出结构化 Markdown 摘要，不调用任何工具。',
                        },
                        { role: 'user', content: summaryPrompt },
                      ],
                    };
              const response = await withSameModelRetry(
                () => deps.modelProxy.requestCompletion(profile.id, body),
                {
                  enabled: effectiveSettings.agentRetry.enabled,
                  maxRetries: Math.min(3, effectiveSettings.agentRetry.maxRetries),
                  baseDelayMs: effectiveSettings.agentRetry.baseDelayMs,
                  maxDelayMs: effectiveSettings.agentRetry.maxDelayMs,
                },
              );
              return extractPlainCompletionText(response, profile.protocol);
            },
          });

          await saveAgentTranscript(
            storage,
            serializeAgentMessages(session.id, compacted.updatedFullTranscript),
          );

          return {
            ok: true,
            beforeTokens: compacted.beforeTokens,
            afterTokens: compacted.afterTokens,
            savedTokens: compacted.savedTokens,
            compactedCount: compacted.compactedCount,
            summary: compacted.entry.summary,
          };
        });
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : '上下文压缩失败，请重试',
        };
      }
    },
    async undo(sessionId: string): Promise<WorkbenchResponse> {
      const key = workbenchUndoKey(sessionId);
      const raw = await deps.sessionStorage.get(key);
      const state = raw as { before: UndoState; after: WorkbenchRecords } | undefined;
      if (!state?.before || state.before.sessionId !== sessionId) {
        return { ok: false, error: '没有可撤销的工作台操作' };
      }
      const storage = createStorage(await openWalkthroughDB());
      try {
        const current = await snapshotWorkbenchRecords(storage, sessionId);
        await commitWorkbenchRecords(
          storage,
          sessionId,
          current,
          reverseWorkbenchChanges(current, state.before, state.after),
        );
        if (state.before.agentTranscript && state.before.agentTranscript.length > 0) {
          await saveAgentTranscript(
            storage,
            serializeAgentMessages(sessionId, state.before.agentTranscript),
          );
        } else {
          await storage.db.delete('agentTranscripts', sessionId);
        }
        await deps.sessionStorage.remove(key);
        return { ok: true, undoAvailable: false };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '撤销失败' };
      } finally {
        storage.db.close();
      }
    },
  };
}

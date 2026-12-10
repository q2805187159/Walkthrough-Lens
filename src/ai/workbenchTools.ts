import { z } from 'zod';
import {
  ContentBlockInputSchema,
  HeroBlockSchema,
  ReportBlockSchema,
  ReportDocumentSchema,
  parseReportDocument,
  type ContentBlock,
  type HeroBlock,
  type ReportBlock,
  type ReportDocument,
  type ScreenshotFocus,
} from '../report/schema';
import { reportToMarkdown } from '../report/toMarkdown';
import {
  GeneratedDocumentSchema,
  type GeneratedDocument,
  type StructuredItem,
} from '../types/schema';
import {
  listDocumentsBySession,
  listItemsBySession,
  putGeneratedDocument,
  type ScreenshotVisualAnchor,
  type Storage,
} from '../storage/db';

const InitReportArgsSchema = z.object({
  title: HeroBlockSchema.shape.title,
  subtitle: HeroBlockSchema.shape.subtitle,
  badge: HeroBlockSchema.shape.badge,
  meta: HeroBlockSchema.shape.meta.optional(),
});

const UpdateReportBlockInputSchema = z.discriminatedUnion('type', [
  HeroBlockSchema.extend({ id: z.string().trim().min(1).optional() }),
  ...ContentBlockInputSchema.options,
]);

export const WorkbenchToolCallSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('get_session_evidence'),
    args: z
      .object({
        fromMs: z.number().int().nonnegative().optional(),
        toMs: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .refine(
        ({ fromMs, toMs }) =>
          fromMs === undefined || toMs === undefined || toMs > fromMs,
        'toMs 必须大于 fromMs',
      ),
  }),
  z.object({
    tool: z.literal('get_current_report'),
    args: z.object({
      blockId: z.string().trim().min(1).optional(),
      mode: z.enum(['outline', 'full']).optional(),
    }),
  }),
  z.object({
    tool: z.literal('init_report'),
    args: InitReportArgsSchema,
  }),
  z.object({
    tool: z.literal('add_report_block'),
    args: z.object({
      block: ContentBlockInputSchema,
    }),
  }),
  z.object({
    tool: z.literal('update_report_block'),
    args: z.object({
      blockId: z.string().trim().min(1),
      block: UpdateReportBlockInputSchema,
    }),
  }),
  z.object({
    tool: z.literal('remove_report_block'),
    args: z.object({
      blockId: z.string().trim().min(1),
    }),
  }),
  z.object({
    tool: z.literal('request_extra_frame'),
    args: z.object({
      timestampMs: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    tool: z.literal('inspect_frame'),
    args: z.object({
      screenshotId: z.string().trim().min(1),
      cropBox: z
        .object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          w: z.number().min(0.05).max(1),
          h: z.number().min(0.05).max(1),
        })
        .optional(),
    }),
  }),
  z.object({
    tool: z.literal('search_session_evidence'),
    args: z.object({
      query: z.string().trim().min(1).max(200),
      kinds: z.array(z.enum(['transcript', 'interaction', 'error'])).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
  }),
  z.object({
    tool: z.literal('reorder_report_blocks'),
    args: z.object({
      orderedBlockIds: z.array(z.string().trim().min(1)).min(1),
    }),
  }),
]);

export type WorkbenchToolCall = z.infer<typeof WorkbenchToolCallSchema>;

export type FrameAnchorLookup = ReadonlyMap<
  string,
  ScreenshotVisualAnchor | { visualAnchor?: ScreenshotVisualAnchor } | undefined
>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripEmptyValues(value: unknown, preserveEmptyStrings = false): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    if (!preserveEmptyStrings && value.trim() === '') return undefined;
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => stripEmptyValues(item, preserveEmptyStrings))
      .filter((item) => item !== undefined);
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      const keepEmpty = preserveEmptyStrings || key === 'rows';
      const cleaned = stripEmptyValues(val, keepEmpty);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out;
  }
  return value;
}

function normalizeSeverity(raw: unknown): 'blocker' | 'high' | 'medium' | 'low' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (['blocker', 'critical', 'p0', 'sev0', 'fatal', '阻断'].includes(v)) return 'blocker';
  if (['high', 'major', 'p1', 'sev1', '严重'].includes(v)) return 'high';
  if (['medium', 'minor', 'p2', 'sev2', 'moderate', '中等'].includes(v)) return 'medium';
  if (['low', 'info', 'p3', 'sev3', 'trivial', 'suggestion', '低', '建议'].includes(v)) return 'low';
  return undefined;
}

function normalizeSourceLabel(raw: unknown): '探针实测' | 'AI 推理' | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const v = raw.trim().toLowerCase();
  if (['probe', 'verified', '探针实测'].includes(v)) return '探针实测';
  return 'AI 推理';
}

function normalizeCalloutTone(raw: unknown): 'info' | 'success' | 'warning' | 'danger' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (['info', 'brand', 'neutral', 'note'].includes(v)) return 'info';
  if (['success', 'ok', 'pass'].includes(v)) return 'success';
  if (['warning', 'warn', 'caution'].includes(v)) return 'warning';
  if (['danger', 'error', 'fail', 'critical'].includes(v)) return 'danger';
  return undefined;
}

function normalizeFlowStatus(raw: unknown): 'ok' | 'warn' | 'fail' | 'neutral' {
  if (typeof raw !== 'string') return 'ok';
  const v = raw.trim().toLowerCase();
  if (['fail', 'error', 'failed', 'danger', 'blocker'].includes(v)) return 'fail';
  if (['warn', 'warning', 'caution'].includes(v)) return 'warn';
  if (['neutral', 'info', 'skip', 'skipped'].includes(v)) return 'neutral';
  return 'ok';
}

function normalizePriority(raw: unknown): 'P0' | 'P1' | 'P2' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toUpperCase();
  if (v === 'P0' || v === 'P1' || v === 'P2') return v;
  return undefined;
}

function lookupVisualAnchor(
  frameLookup: FrameAnchorLookup | undefined,
  frameId: string,
): ScreenshotVisualAnchor | undefined {
  const entry = frameLookup?.get(frameId);
  if (!entry) return undefined;
  return 'nx' in entry ? entry : entry.visualAnchor;
}

function anchorToFocus(
  anchor: ScreenshotVisualAnchor,
  pinNumber?: number,
): ScreenshotFocus {
  return {
    nx: anchor.nx,
    ny: anchor.ny,
    ...(anchor.box ? { box: anchor.box } : {}),
    ...(pinNumber !== undefined ? { pinNumber } : {}),
    ...(anchor.label ? { pinLabel: anchor.label } : {}),
  };
}

/**
 * 在 Zod 校验之前执行的前置清洗与视觉锚点注入器：
 * 1. 递归删除空字符串/null/undefined 可选属性；
 * 2. 宽容修正 stepNumber、severity、sourceLabel、priority、单图/多图字段；
 * 3. 过滤幻觉 screenshotId 与未实测 filePath，并为合法截图自动注入 visualAnchor -> focus。
 */
export function normalizeBlockPayload(
  rawBlock: unknown,
  frameLookup?: FrameAnchorLookup,
  verifiedFilePaths?: ReadonlySet<string>,
  availableFrameIds?: ReadonlySet<string>,
  frameAliasMap?: ReadonlyMap<string, string>,
): unknown {
  const cleaned = stripEmptyValues(rawBlock);
  if (!isPlainRecord(cleaned)) return cleaned;
  const block: Record<string, unknown> = { ...cleaned };
  const type = typeof block.type === 'string' ? block.type.trim() : '';
  if (type) block.type = type;

  const resolveValidFrameId = (id: unknown): string | undefined => {
    if (typeof id !== 'string' || !id.trim()) return undefined;
    const trimmed = id.trim();
    const resolved =
      frameAliasMap?.get(trimmed) ?? frameAliasMap?.get(trimmed.toUpperCase()) ?? trimmed;
    if (availableFrameIds && !availableFrameIds.has(resolved)) return undefined;
    return resolved;
  };

  const isVerifiedPath = (rawPath: unknown): boolean => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
    if (!verifiedFilePaths) return true;
    const trimmed = rawPath.trim();
    const normalized = trimmed.replace(/:\d+(?::\d+)?$/, '').trim();
    return verifiedFilePaths.has(trimmed) || verifiedFilePaths.has(normalized);
  };

  if (type === 'hero') {
    if (Array.isArray(block.meta)) {
      block.meta = block.meta
        .filter((entry) => isPlainRecord(entry) && typeof entry.label === 'string' && typeof entry.value === 'string')
        .slice(0, 4);
    }
    return block;
  }

  if (type === 'summary_cards' && Array.isArray(block.cards)) {
    block.cards = block.cards.slice(0, 4);
    return block;
  }

  if (type === 'callout') {
    const tone = normalizeCalloutTone(block.tone);
    if (tone) block.tone = tone;
    return block;
  }

  if (type === 'visual_flow' && Array.isArray(block.nodes)) {
    block.nodes = block.nodes.slice(0, 6).map((node) => {
      if (!isPlainRecord(node)) return node;
      const next: Record<string, unknown> = {
        ...node,
        status: normalizeFlowStatus(node.status),
      };
      if (node.screenshotId !== undefined) {
        const validId = resolveValidFrameId(node.screenshotId);
        if (validId) next.screenshotId = validId;
        else delete next.screenshotId;
      }
      return next;
    });
    return block;
  }

  if (type === 'step_timeline' && Array.isArray(block.steps)) {
    block.steps = block.steps.map((rawStep, index) => {
      if (!isPlainRecord(rawStep)) return rawStep;
      const step: Record<string, unknown> = { ...rawStep };
      const parsedNum = Number(step.stepNumber);
      step.stepNumber = Number.isInteger(parsedNum) && parsedNum > 0 ? parsedNum : index + 1;
      if (step.screenshotId !== undefined) {
        const validId = resolveValidFrameId(step.screenshotId);
        if (validId) {
          step.screenshotId = validId;
          if (!step.focus) {
            const anchor = lookupVisualAnchor(frameLookup, validId);
            if (anchor) step.focus = anchorToFocus(anchor, step.stepNumber as number);
          }
        } else {
          delete step.screenshotId;
        }
      }
      return step;
    });
    return block;
  }

  if (type === 'issue_card') {
    const severity = normalizeSeverity(block.severity);
    if (severity) block.severity = severity;

    if (block.screenshotId !== undefined) {
      const validId = resolveValidFrameId(block.screenshotId);
      if (validId) {
        block.screenshotId = validId;
        if (!block.focus) {
          const anchor = lookupVisualAnchor(frameLookup, validId);
          if (anchor) block.focus = anchorToFocus(anchor);
        }
      } else {
        delete block.screenshotId;
      }
    }

    if (Array.isArray(block.screenshots)) {
      const normalizedShots = block.screenshots
        .flatMap((entry): Array<Record<string, unknown>> => {
          if (!isPlainRecord(entry)) return [];
          const validId = resolveValidFrameId(entry.screenshotId);
          if (!validId) return [];
          const next: Record<string, unknown> = { ...entry, screenshotId: validId };
          if (!next.focus) {
            const anchor = lookupVisualAnchor(frameLookup, validId);
            if (anchor) next.focus = anchorToFocus(anchor);
          }
          return [next];
        })
        .slice(0, 4);
      if (normalizedShots.length > 0) {
        block.screenshots = normalizedShots;
        if (!block.screenshotId) {
          block.screenshotId = normalizedShots[0]!.screenshotId;
          if (!block.focus && normalizedShots[0]!.focus) {
            block.focus = normalizedShots[0]!.focus;
          }
        }
      } else {
        delete block.screenshots;
      }
    }

    if (isPlainRecord(block.techDetails)) {
      const td: Record<string, unknown> = { ...block.techDetails };
      const normalizedLabel = normalizeSourceLabel(td.sourceLabel);
      if (normalizedLabel) td.sourceLabel = normalizedLabel;
      else delete td.sourceLabel;

      if (verifiedFilePaths !== undefined) {
        if (td.filePath !== undefined) {
          if (isVerifiedPath(td.filePath)) {
            td.sourceLabel = '探针实测';
          } else {
            delete td.filePath;
            if (td.sourceLabel) td.sourceLabel = 'AI 推理';
          }
        }
      }
      if (Object.keys(td).length > 0) block.techDetails = td;
      else delete block.techDetails;
    }
    return block;
  }

  if (type === 'before_after') {
    for (const sideKey of ['left', 'right'] as const) {
      const side = block[sideKey];
      if (!isPlainRecord(side)) continue;
      const nextSide: Record<string, unknown> = { ...side };
      if (nextSide.screenshotId !== undefined) {
        const validId = resolveValidFrameId(nextSide.screenshotId);
        if (validId) {
          nextSide.screenshotId = validId;
          if (!nextSide.focus) {
            const anchor = lookupVisualAnchor(frameLookup, validId);
            if (anchor) nextSide.focus = anchorToFocus(anchor);
          }
        } else {
          delete nextSide.screenshotId;
        }
      }
      block[sideKey] = nextSide;
    }
    return block;
  }

  if (type === 'action_checklist' && Array.isArray(block.items)) {
    block.items = block.items.map((item) => {
      if (!isPlainRecord(item)) return item;
      const next: Record<string, unknown> = { ...item };
      const prio = normalizePriority(next.priority);
      if (prio) next.priority = prio;
      else delete next.priority;
      return next;
    });
    return block;
  }

  return block;
}

export function formatBlockValidationError(error: z.ZodError, blockType?: string): string {
  const first = error.issues[0];
  if (!first) return '字段校验未通过，请核对必填字段后重试。';
  const rawPath = first.path
    .filter((seg) => seg !== 'args' && seg !== 'block')
    .map((seg) => (typeof seg === 'number' ? `[${seg}]` : String(seg)))
    .join('.')
    .replace(/\.\[/g, '[');
  const prefix = blockType && !rawPath.startsWith(blockType) ? `${blockType}${rawPath ? `.${rawPath}` : ''}` : rawPath || blockType || '参数';
  const reason =
    first.code === 'too_small'
      ? '不能为空或元素数量不足'
      : first.code === 'invalid_type'
        ? '字段缺失或类型不正确'
        : first.code === 'invalid_value' || first.code === 'invalid_union'
          ? '枚举值或组件类型不在支持范围内'
          : first.message;
  return `字段校验未通过：${prefix} ${reason}，请补充或修正后重试。`;
}

export interface SessionEvidenceRange {
  fromMs?: number;
  toMs?: number;
  limit: number;
}

export interface SessionEvidencePage {
  durationMs: number;
  transcripts: Array<{ timeLabel: string; startMs: number; endMs: number; text: string }>;
  interactions: Array<{ timeLabel: string; timestampMs: number; kind: string; summary: string }>;
  errors: Array<{
    timeLabel: string;
    timestampMs: number;
    kind: string;
    message: string;
    apiEndpoint?: string;
    filePath?: string;
    componentStack?: string;
  }>;
  keyframes: Array<{ id: string; timeLabel: string; timestampMs: number; source: string }>;
  nextFromMs?: number;
  truncated: boolean;
}

export interface ExtractedFrame {
  screenshotId: string;
  timestampMs: number;
  image?: { data: string; mimeType: string };
  index?: string;
}

export interface EvidenceSearchHit {
  kind: 'transcript' | 'interaction' | 'error';
  timeLabel: string;
  timestampMs: number;
  text: string;
  screenshotId?: string;
}

export interface EvidenceSearchResult {
  query: string;
  hits: EvidenceSearchHit[];
}

export interface WorkbenchToolScope {
  sessionId: string;
  skillId?: string;
  requestExtraFrame?: (timestampMs: number, signal?: AbortSignal) => Promise<unknown>;
  inspectFrame?: (
    screenshotId: string,
    cropBox?: { x: number; y: number; w: number; h: number },
    signal?: AbortSignal,
  ) => Promise<unknown>;
  evidence?: (range: SessionEvidenceRange) => Promise<SessionEvidencePage>;
  searchEvidence?: (
    query: string,
    kinds?: ReadonlyArray<'transcript' | 'interaction' | 'error'>,
    limit?: number,
  ) => Promise<EvidenceSearchResult>;
}

export interface WorkbenchToolContext extends WorkbenchToolScope {
  storage: Storage;
}

export interface WorkbenchToolRecords {
  items: StructuredItem[];
  documents: GeneratedDocument[];
}

interface WorkbenchToolRepository {
  listItems(): Promise<StructuredItem[]>;
  listDocuments(): Promise<GeneratedDocument[]>;
  putDocument(document: GeneratedDocument): Promise<void>;
  deleteDocument(id: string): Promise<void>;
}

export interface WorkbenchToolResult {
  tool: WorkbenchToolCall['tool'];
  message: string;
  data?: unknown;
  undo?: () => Promise<void>;
}

function newId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `0190a5e6-0000-7000-8000-${Date.now().toString().slice(-12).padStart(12, '0')}`
  );
}

function nextBlockId(report: ReportDocument, blockType: ReportBlock['type']): string {
  const existing = new Set(report.blocks.map((block) => block.id));
  let seq = 1;
  while (existing.has(`${blockType}-${seq}`)) seq += 1;
  return `${blockType}-${seq}`;
}

function blockSummaryTitle(block: ReportBlock): string {
  if ('title' in block && block.title) return block.title;
  if ('heading' in block && block.heading) return block.heading;
  return block.type;
}

function saveReportToDocument(
  existing: GeneratedDocument | undefined,
  sessionId: string,
  report: ReportDocument,
): GeneratedDocument {
  const validated = ReportDocumentSchema.parse(report);
  const reportJson = JSON.stringify(validated);
  const markdown = reportToMarkdown(validated, [], 'files');
  const now = Date.now();
  return GeneratedDocumentSchema.parse({
    id: existing?.id ?? newId(),
    sessionId,
    title: validated.title,
    markdown,
    reportJson,
    currentVersion: existing?.currentVersion ?? 1,
    versions: existing?.versions ?? [],
    updatedAt: now,
  });
}

function requireCurrentReport(documents: GeneratedDocument[]): {
  doc: GeneratedDocument;
  report: ReportDocument;
} {
  const doc = documents[0];
  const report = parseReportDocument(doc?.reportJson);
  if (!doc || !report) {
    throw new Error('请先调用 init_report 初始化报告封面');
  }
  return { doc, report };
}

export async function executeWorkbenchTool(
  context: WorkbenchToolContext,
  rawCall: unknown,
): Promise<WorkbenchToolResult> {
  const { storage, sessionId } = context;
  return applyTool(context, WorkbenchToolCallSchema.parse(rawCall), {
    listItems: () => listItemsBySession(storage, sessionId),
    listDocuments: () => listDocumentsBySession(storage, sessionId),
    putDocument: (document) => putGeneratedDocument(storage, document),
    deleteDocument: (id) => storage.db.delete('documents', id),
  });
}

export function stageWorkbenchTool(
  context: WorkbenchToolScope,
  records: WorkbenchToolRecords,
  call: WorkbenchToolCall,
  signal?: AbortSignal,
): Promise<WorkbenchToolResult> {
  return applyTool(
    context,
    call,
    {
      listItems: async () => records.items,
      listDocuments: async () => records.documents,
      putDocument: async (document) => {
        records.documents = [
          ...records.documents.filter(({ id }) => id !== document.id),
          document,
        ];
      },
      deleteDocument: async (documentId) => {
        records.documents = records.documents.filter(({ id }) => id !== documentId);
      },
    },
    signal,
  );
}

async function applyTool(
  context: WorkbenchToolScope,
  call: WorkbenchToolCall,
  repository: WorkbenchToolRepository,
  signal?: AbortSignal,
): Promise<WorkbenchToolResult> {
  if (call.tool === 'get_session_evidence') {
    if (!context.evidence) throw new Error('当前会话不支持读取录屏素材');
    const page = await context.evidence({
      fromMs: call.args.fromMs,
      toMs: call.args.toMs,
      limit: call.args.limit ?? 80,
    });
    return {
      tool: call.tool,
      message: `已读取 ${page.transcripts.length} 段语音转写、${page.interactions.length} 条交互、${page.errors.length} 条异常与 ${page.keyframes.length} 张关键帧`,
      data: page,
    };
  }

  if (call.tool === 'get_current_report') {
    const doc = (await repository.listDocuments())[0];
    const report = parseReportDocument(doc?.reportJson);
    if (!report) {
      return {
        tool: call.tool,
        message: '当前尚未生成报告',
        data: { exists: false, report: null },
      };
    }
    if (call.args.blockId) {
      const targetBlock = report.blocks.find((block) => block.id === call.args.blockId);
      if (!targetBlock) {
        throw new Error(
          `找不到 blockId="${call.args.blockId}"，可用模块：${report.blocks.map((b) => b.id).join(', ')}`,
        );
      }
      return {
        tool: call.tool,
        message: `已读取模块 ${targetBlock.id}（${targetBlock.type}）`,
        data: {
          exists: true,
          title: report.title,
          totalBlocks: report.blocks.length,
          block: targetBlock,
        },
      };
    }
    if (call.args.mode === 'outline') {
      return {
        tool: call.tool,
        message: `已读取报告《${report.title}》目录（共 ${report.blocks.length} 个模块）`,
        data: {
          exists: true,
          title: report.title,
          totalBlocks: report.blocks.length,
          blocks: report.blocks.map((block) => ({
            id: block.id,
            type: block.type,
            title: blockSummaryTitle(block),
          })),
        },
      };
    }
    return {
      tool: call.tool,
      message: `已读取当前报告《${report.title}》（共 ${report.blocks.length} 个模块）`,
      data: { exists: true, report },
    };
  }

  if (call.tool === 'init_report') {
    const existing = (await repository.listDocuments())[0];
    const hero: HeroBlock = HeroBlockSchema.parse({
      id: 'hero-1',
      type: 'hero',
      title: call.args.title,
      subtitle: call.args.subtitle,
      ...(call.args.badge ? { badge: call.args.badge } : {}),
      meta: call.args.meta ?? [],
    });
    const report: ReportDocument = ReportDocumentSchema.parse({
      version: 3,
      title: hero.title,
      ...(context.skillId ? { skillId: context.skillId } : {}),
      generatedAt: Date.now(),
      blocks: [hero],
    });
    const updated = saveReportToDocument(existing, context.sessionId, report);
    await repository.putDocument(updated);
    return {
      tool: call.tool,
      message: `已创建报告：《${hero.title}》`,
      data: {
        documentId: updated.id,
        heroBlockId: hero.id,
        title: hero.title,
        totalBlocks: 1,
      },
      undo: async () => {
        if (existing) await repository.putDocument(existing);
        else await repository.deleteDocument(updated.id);
      },
    };
  }

  if (call.tool === 'add_report_block') {
    const { doc: previous, report } = requireCurrentReport(await repository.listDocuments());
    const assignedId =
      call.args.block.id && !report.blocks.some((b) => b.id === call.args.block.id)
        ? call.args.block.id
        : nextBlockId(report, call.args.block.type);
    const block = ReportBlockSchema.parse({
      ...call.args.block,
      id: assignedId,
    }) as ContentBlock;
    const nextReport: ReportDocument = {
      ...report,
      generatedAt: Date.now(),
      blocks: [...report.blocks, block],
    };
    const updated = saveReportToDocument(previous, context.sessionId, nextReport);
    await repository.putDocument(updated);
    return {
      tool: call.tool,
      message: `已添加报告模块`,
      data: {
        blockId: block.id,
        blockType: block.type,
        totalBlocks: nextReport.blocks.length,
      },
      undo: () => repository.putDocument(previous),
    };
  }

  if (call.tool === 'update_report_block') {
    const { doc: previous, report } = requireCurrentReport(await repository.listDocuments());
    const index = report.blocks.findIndex((block) => block.id === call.args.blockId);
    if (index < 0) throw new Error('找不到指定的报告模块');
    const existingBlock = report.blocks[index]!;
    if (existingBlock.type === 'hero' && call.args.block.type !== 'hero') {
      throw new Error('封面模块必须保持为 hero 类型');
    }
    if (existingBlock.type !== 'hero' && call.args.block.type === 'hero') {
      throw new Error('不能把正文模块修改为重复的 hero 封面');
    }
    const replacement = ReportBlockSchema.parse({
      ...call.args.block,
      id: existingBlock.id,
    });
    const nextBlocks = [...report.blocks];
    nextBlocks[index] = replacement;
    const nextTitle =
      replacement.type === 'hero' ? replacement.title : report.title;
    const nextReport: ReportDocument = {
      ...report,
      title: nextTitle,
      generatedAt: Date.now(),
      blocks: nextBlocks,
    };
    const updated = saveReportToDocument(previous, context.sessionId, nextReport);
    await repository.putDocument(updated);
    return {
      tool: call.tool,
      message: '已更新报告模块',
      data: {
        blockId: replacement.id,
        blockType: replacement.type,
        totalBlocks: nextReport.blocks.length,
      },
      undo: () => repository.putDocument(previous),
    };
  }

  if (call.tool === 'remove_report_block') {
    const { doc: previous, report } = requireCurrentReport(await repository.listDocuments());
    const target = report.blocks.find((block) => block.id === call.args.blockId);
    if (!target) throw new Error('找不到指定的报告模块');
    if (target.type === 'hero') throw new Error('不能删除报告封面（hero）模块');
    const nextReport: ReportDocument = {
      ...report,
      generatedAt: Date.now(),
      blocks: report.blocks.filter((block) => block.id !== target.id),
    };
    const updated = saveReportToDocument(previous, context.sessionId, nextReport);
    await repository.putDocument(updated);
    return {
      tool: call.tool,
      message: '已精简冗余模块',
      data: {
        removedBlockId: target.id,
        totalBlocks: nextReport.blocks.length,
      },
      undo: () => repository.putDocument(previous),
    };
  }

  if (call.tool === 'reorder_report_blocks') {
    const { doc: previous, report } = requireCurrentReport(await repository.listDocuments());
    const hero = report.blocks.find((block) => block.type === 'hero');
    const contentBlocks = report.blocks.filter((block) => block.type !== 'hero');
    const byId = new Map(contentBlocks.map((block) => [block.id, block]));
    const reordered: ReportBlock[] = hero ? [hero] : [];
    const seen = new Set<string>(hero ? [hero.id] : []);
    for (const id of call.args.orderedBlockIds) {
      if (seen.has(id)) continue;
      const found = byId.get(id);
      if (found) {
        reordered.push(found);
        seen.add(id);
      }
    }
    // Append any remaining blocks not explicitly listed so content is never accidentally lost
    for (const block of contentBlocks) {
      if (!seen.has(block.id)) reordered.push(block);
    }
    const nextReport: ReportDocument = {
      ...report,
      generatedAt: Date.now(),
      blocks: reordered,
    };
    const updated = saveReportToDocument(previous, context.sessionId, nextReport);
    await repository.putDocument(updated);
    return {
      tool: call.tool,
      message: '已调整报告模块顺序',
      data: {
        orderedBlockIds: reordered.map((b) => b.id),
        totalBlocks: reordered.length,
      },
      undo: () => repository.putDocument(previous),
    };
  }

  if (call.tool === 'search_session_evidence') {
    if (!context.searchEvidence) throw new Error('当前会话不支持关键词检索录屏线索');
    const result = await context.searchEvidence(
      call.args.query,
      call.args.kinds,
      call.args.limit ?? 20,
    );
    return {
      tool: call.tool,
      message: `已检索“${call.args.query}”，找到 ${result.hits.length} 条相关线索`,
      data: result,
    };
  }

  if (call.tool === 'inspect_frame') {
    if (!context.inspectFrame) throw new Error('当前会话不支持按需查看关键帧原图');
    signal?.throwIfAborted();
    const data = await context.inspectFrame(call.args.screenshotId, call.args.cropBox, signal);
    signal?.throwIfAborted();
    return {
      tool: call.tool,
      message: call.args.cropBox ? '已局部放大查看关键帧细节' : '已按需读取关键帧高清画面',
      data,
    };
  }

  if (!context.requestExtraFrame) throw new Error('当前会话不支持补抽高清帧');
  signal?.throwIfAborted();
  const data = await context.requestExtraFrame(call.args.timestampMs, signal);
  signal?.throwIfAborted();
  const totalSeconds = Math.max(0, Math.floor(call.args.timestampMs / 1000));
  const mmss = `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
  return { tool: call.tool, message: `已补抽 ${mmss} 高清画面`, data };
}

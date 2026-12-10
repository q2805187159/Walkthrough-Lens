import { z } from 'zod';

export const ReportToneSchema = z.enum([
  'brand',
  'success',
  'warning',
  'danger',
  'neutral',
]);
export type ReportTone = z.infer<typeof ReportToneSchema>;

export const CalloutToneSchema = z.enum(['info', 'success', 'warning', 'danger']);
export type CalloutTone = z.infer<typeof CalloutToneSchema>;

export const IssueSeveritySchema = z.enum(['blocker', 'high', 'medium', 'low']);
export type IssueSeverity = z.infer<typeof IssueSeveritySchema>;

export const ActionPrioritySchema = z.enum(['P0', 'P1', 'P2']);
export type ActionPriority = z.infer<typeof ActionPrioritySchema>;

const NonEmptyString = z.string().trim().min(1);

export const ScreenshotFocusSchema = z.object({
  /** 归一化点击/关注点 X（0..1） */
  nx: z.number().min(0).max(1),
  /** 归一化点击/关注点 Y（0..1） */
  ny: z.number().min(0).max(1),
  /** 归一化高亮目标区域框（0..1） */
  box: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      w: z.number().min(0).max(1),
      h: z.number().min(0).max(1),
    })
    .optional(),
  /** 圆标编号（例如步骤序号 1、2、3） */
  pinNumber: z.number().int().positive().optional(),
  /** 简短标注提示词（例如「提交按钮」） */
  pinLabel: NonEmptyString.optional(),
});
export type ScreenshotFocus = z.infer<typeof ScreenshotFocusSchema>;

/* ------------------------------ 12 内置可视化组件 ------------------------------ */

// 1. 封面头（每份报告必须且仅有 1 个，置顶）
export const HeroBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('hero'),
  title: NonEmptyString,
  subtitle: NonEmptyString,
  badge: z
    .object({
      text: NonEmptyString,
      tone: ReportToneSchema,
    })
    .optional(),
  meta: z
    .array(
      z.object({
        label: NonEmptyString,
        value: NonEmptyString,
      }),
    )
    .max(4)
    .default([]),
});
export type HeroBlock = z.infer<typeof HeroBlockSchema>;

// 2. 关键指标/核心发现卡片行（1~4 列，高度凝练）
export const SummaryCardsBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('summary_cards'),
  heading: NonEmptyString.optional(),
  cards: z
    .array(
      z.object({
        label: NonEmptyString,
        value: NonEmptyString,
        note: NonEmptyString.optional(),
        tone: ReportToneSchema.optional(),
      }),
    )
    .min(1)
    .max(4),
});
export type SummaryCardsBlock = z.infer<typeof SummaryCardsBlockSchema>;

// 3. 语义高亮结论盒
export const CalloutBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('callout'),
  tone: CalloutToneSchema,
  title: NonEmptyString,
  body: NonEmptyString,
});
export type CalloutBlock = z.infer<typeof CalloutBlockSchema>;

// 4. 分步图文时间线
export const StepTimelineBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('step_timeline'),
  heading: NonEmptyString,
  intro: NonEmptyString.optional(),
  steps: z
    .array(
      z.object({
        stepNumber: z.number().int().positive(),
        title: NonEmptyString,
        description: NonEmptyString,
        actionType: z.enum(['click', 'input', 'navigate', 'error', 'verify']).optional(),
        status: z.enum(['ok', 'warn', 'fail']).optional(),
        timestampLabel: NonEmptyString.optional(),
        timestampMs: z.number().int().nonnegative().optional(),
        expectedResult: NonEmptyString.optional(),
        actualResult: NonEmptyString.optional(),
        screenshotId: NonEmptyString.optional(),
        screenshotCaption: NonEmptyString.optional(),
        focus: ScreenshotFocusSchema.optional(),
        locator: NonEmptyString.optional(),
      }),
    )
    .min(1),
});
export type StepTimelineBlock = z.infer<typeof StepTimelineBlockSchema>;

// 5. 问题/发现诊断卡
export const IssueCardBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('issue_card'),
  severity: IssueSeveritySchema,
  title: NonEmptyString,
  summary: NonEmptyString,
  userImpact: NonEmptyString.optional(),
  expected: NonEmptyString.optional(),
  actual: NonEmptyString.optional(),
  suggestion: NonEmptyString.optional(),
  reproSteps: z.array(NonEmptyString).max(8).optional(),
  quote: z
    .object({
      timestampLabel: NonEmptyString,
      text: NonEmptyString,
    })
    .optional(),
  screenshotId: NonEmptyString.optional(),
  focus: ScreenshotFocusSchema.optional(),
  screenshots: z
    .array(
      z.object({
        screenshotId: NonEmptyString,
        caption: NonEmptyString.optional(),
        focus: ScreenshotFocusSchema.optional(),
      }),
    )
    .max(4)
    .optional(),
  timestampMs: z.number().int().nonnegative().optional(),
  techDetails: z
    .object({
      sourceLabel: z.enum(['探针实测', 'AI 推理']).optional(),
      filePath: NonEmptyString.optional(),
      componentStack: NonEmptyString.optional(),
      apiEndpoint: NonEmptyString.optional(),
      errorMessage: NonEmptyString.optional(),
      locator: NonEmptyString.optional(),
    })
    .optional(),
});
export type IssueCardBlock = z.infer<typeof IssueCardBlockSchema>;

// 6. 双图/双态对比卡
export const BeforeAfterBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('before_after'),
  heading: NonEmptyString,
  mode: z.enum(['side_by_side', 'slider']).optional(),
  left: z.object({
    label: NonEmptyString,
    description: NonEmptyString.optional(),
    screenshotId: NonEmptyString.optional(),
    focus: ScreenshotFocusSchema.optional(),
  }),
  right: z.object({
    label: NonEmptyString,
    description: NonEmptyString.optional(),
    screenshotId: NonEmptyString.optional(),
    focus: ScreenshotFocusSchema.optional(),
  }),
});
export type BeforeAfterBlock = z.infer<typeof BeforeAfterBlockSchema>;

// 7. 现代数据/规格对比表
export const ComparisonTableBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('comparison_table'),
  heading: NonEmptyString,
  columns: z.array(NonEmptyString).min(2).max(5),
  rows: z.array(z.array(z.string())),
});
export type ComparisonTableBlock = z.infer<typeof ComparisonTableBlockSchema>;

// 8. 代码/报错/接口证据块
export const CodeEvidenceBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('code_evidence'),
  title: NonEmptyString,
  language: NonEmptyString.optional(),
  code: z.string().min(1),
});
export type CodeEvidenceBlock = z.infer<typeof CodeEvidenceBlockSchema>;

// 9. 用户核心原话引用块
export const QuoteHighlightBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('quote_highlight'),
  timestampLabel: NonEmptyString.optional(),
  quote: NonEmptyString,
  interpretation: NonEmptyString.optional(),
});
export type QuoteHighlightBlock = z.infer<typeof QuoteHighlightBlockSchema>;

// 10. 可勾选行动建议清单
export const ActionChecklistBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('action_checklist'),
  heading: NonEmptyString,
  items: z
    .array(
      z.object({
        text: NonEmptyString,
        priority: ActionPrioritySchema.optional(),
        ownerHint: NonEmptyString.optional(),
      }),
    )
    .min(1),
});
export type ActionChecklistBlock = z.infer<typeof ActionChecklistBlockSchema>;

// 11. 全局视觉路径总览条（3 秒读懂全片）
export const VisualFlowBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('visual_flow'),
  heading: NonEmptyString.optional(),
  nodes: z
    .array(
      z.object({
        label: NonEmptyString,
        caption: NonEmptyString.optional(),
        status: z.enum(['ok', 'warn', 'fail', 'neutral']).default('ok'),
        timestampLabel: NonEmptyString.optional(),
        screenshotId: NonEmptyString.optional(),
        targetBlockId: NonEmptyString.optional(),
      }),
    )
    .min(2)
    .max(6),
});
export type VisualFlowBlock = z.infer<typeof VisualFlowBlockSchema>;

// 12. 通俗正文概述块
export const NarrativeBlockSchema = z.object({
  id: NonEmptyString,
  type: z.literal('narrative'),
  heading: NonEmptyString.optional(),
  body: NonEmptyString,
});
export type NarrativeBlock = z.infer<typeof NarrativeBlockSchema>;

export const ContentBlockSchema = z.discriminatedUnion('type', [
  VisualFlowBlockSchema,
  NarrativeBlockSchema,
  SummaryCardsBlockSchema,
  CalloutBlockSchema,
  StepTimelineBlockSchema,
  IssueCardBlockSchema,
  BeforeAfterBlockSchema,
  ComparisonTableBlockSchema,
  CodeEvidenceBlockSchema,
  QuoteHighlightBlockSchema,
  ActionChecklistBlockSchema,
]);
export type ContentBlock = z.infer<typeof ContentBlockSchema>;

export const ContentBlockInputSchema = z.discriminatedUnion('type', [
  VisualFlowBlockSchema.extend({ id: NonEmptyString.optional() }),
  NarrativeBlockSchema.extend({ id: NonEmptyString.optional() }),
  SummaryCardsBlockSchema.extend({ id: NonEmptyString.optional() }),
  CalloutBlockSchema.extend({ id: NonEmptyString.optional() }),
  StepTimelineBlockSchema.extend({ id: NonEmptyString.optional() }),
  IssueCardBlockSchema.extend({ id: NonEmptyString.optional() }),
  BeforeAfterBlockSchema.extend({ id: NonEmptyString.optional() }),
  ComparisonTableBlockSchema.extend({ id: NonEmptyString.optional() }),
  CodeEvidenceBlockSchema.extend({ id: NonEmptyString.optional() }),
  QuoteHighlightBlockSchema.extend({ id: NonEmptyString.optional() }),
  ActionChecklistBlockSchema.extend({ id: NonEmptyString.optional() }),
]);
export type ContentBlockInput = z.infer<typeof ContentBlockInputSchema>;

export const ReportBlockSchema = z.discriminatedUnion('type', [
  HeroBlockSchema,
  VisualFlowBlockSchema,
  NarrativeBlockSchema,
  SummaryCardsBlockSchema,
  CalloutBlockSchema,
  StepTimelineBlockSchema,
  IssueCardBlockSchema,
  BeforeAfterBlockSchema,
  ComparisonTableBlockSchema,
  CodeEvidenceBlockSchema,
  QuoteHighlightBlockSchema,
  ActionChecklistBlockSchema,
]);
export type ReportBlock = z.infer<typeof ReportBlockSchema>;

export const ReportDocumentSchema = z.object({
  version: z.union([z.literal(2), z.literal(3)]).default(3),
  title: NonEmptyString,
  skillId: NonEmptyString.optional(),
  generatedAt: z.number().int().nonnegative(),
  blocks: z
    .array(ReportBlockSchema)
    .min(1)
    .refine(
      (blocks) =>
        blocks[0]?.type === 'hero' &&
        blocks.filter((block) => block.type === 'hero').length === 1,
      { message: '报告必须且仅有 1 个置顶的 hero 封面块' },
    ),
});
export type ReportDocument = z.infer<typeof ReportDocumentSchema>;

/* ------------------------------ 工具函数 ------------------------------ */

export const REPORT_BLOCK_LABELS: Record<ReportBlock['type'], string> = {
  hero: '报告封面',
  visual_flow: '全局操作路径',
  narrative: '核心概述',
  summary_cards: '核心指标卡片',
  callout: '高亮结论卡片',
  step_timeline: '核心操作时间线',
  issue_card: '问题诊断卡片',
  before_after: '双态对比模块',
  comparison_table: '数据对比表',
  code_evidence: '代码与日志证据',
  quote_highlight: '关键原话引用',
  action_checklist: '行动建议清单',
};

export function blockTypeLabel(type: ReportBlock['type']): string {
  return REPORT_BLOCK_LABELS[type];
}

export function parseReportDocument(raw: string | undefined): ReportDocument | undefined {
  if (!raw) return undefined;
  try {
    const parsed = ReportDocumentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function collectReportScreenshotIds(report: ReportDocument): string[] {
  const ids = new Set<string>();
  for (const block of report.blocks) {
    if (block.type === 'visual_flow') {
      for (const node of block.nodes) {
        if (node.screenshotId) ids.add(node.screenshotId);
      }
    } else if (block.type === 'step_timeline') {
      for (const step of block.steps) {
        if (step.screenshotId) ids.add(step.screenshotId);
      }
    } else if (block.type === 'issue_card') {
      if (block.screenshotId) ids.add(block.screenshotId);
      for (const shot of block.screenshots ?? []) {
        if (shot.screenshotId) ids.add(shot.screenshotId);
      }
    } else if (block.type === 'before_after') {
      if (block.left.screenshotId) ids.add(block.left.screenshotId);
      if (block.right.screenshotId) ids.add(block.right.screenshotId);
    }
  }
  return [...ids];
}

export function getHeroBlock(report: ReportDocument): HeroBlock {
  const first = report.blocks[0];
  if (first?.type === 'hero') return first;
  return {
    id: 'hero',
    type: 'hero',
    title: report.title,
    subtitle: '',
    meta: [],
  };
}

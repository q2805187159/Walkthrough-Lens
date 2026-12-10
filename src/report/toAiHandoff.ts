import type { CapturedEvent, WalkthroughSession } from '../types/schema';
import { getHeroBlock, type IssueCardBlock, type ReportBlock, type ReportDocument } from './schema';
import { stripInlineDataUrls } from './toMarkdown';

export interface AiHandoffScreenshotRef {
  id: string;
  aliases?: string[];
  fileName?: string;
  timestampMs?: number;
}

export interface AiHandoffInput {
  report: ReportDocument;
  session?: Pick<
    WalkthroughSession,
    'id' | 'title' | 'mode' | 'durationMs' | 'pageContext' | 'userGoalPrompt'
  >;
  screenshots?: ReadonlyArray<AiHandoffScreenshotRef>;
  events?: ReadonlyArray<CapturedEvent>;
  /** 'clipboard' 不输出失效的 ./screenshots/xxx.png 相对路径；'archive' 输出 ./screenshots/xxx.png */
  linkMode: 'clipboard' | 'archive';
}

const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥'];

const SEVERITY_MAP: Record<IssueCardBlock['severity'], string> = {
  blocker: 'Blocker (阻断)',
  high: 'High (严重)',
  medium: 'Medium (中等)',
  low: 'Low (低)',
};

const ACTION_TYPE_MAP: Record<string, string> = {
  click: '点击',
  input: '输入',
  navigate: '跳转',
  error: '异常',
  verify: '核验',
};

function formatMmSs(ms: number | undefined): string {
  const totalSeconds = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function yamlScalar(value: string | undefined): string {
  const cleaned = (value ?? '').replace(/\r?\n/g, ' ').trim();
  if (!cleaned) return '""';
  if (/[:#[\]{}&*!|>'"%@`]/.test(cleaned) || cleaned.startsWith('-') || cleaned.startsWith('?')) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

function findShot(
  screenshotId: string | undefined,
  screenshots: ReadonlyArray<AiHandoffScreenshotRef> | undefined,
): AiHandoffScreenshotRef | undefined {
  if (!screenshotId || !screenshots?.length) return undefined;
  return screenshots.find((s) => s.id === screenshotId || s.aliases?.includes(screenshotId));
}

function formatScreenshotRef(
  screenshotId: string | undefined,
  caption: string | undefined,
  fallbackTimestampLabel: string | undefined,
  screenshots: ReadonlyArray<AiHandoffScreenshotRef> | undefined,
  linkMode: 'clipboard' | 'archive',
): string {
  if (!screenshotId) return '';
  const shot = findShot(screenshotId, screenshots);
  const label = (caption || shot?.fileName?.replace(/\.(?:png|webp|jpe?g)$/i, '') || '关键画面')
    .replace(/[\]\r\n]/g, ' ')
    .trim();
  if (linkMode === 'archive') {
    const fileName = shot?.fileName || `${screenshotId}.png`;
    return `![${label}](./screenshots/${fileName})`;
  }
  const timeText =
    shot?.timestampMs !== undefined
      ? formatMmSs(shot.timestampMs)
      : fallbackTimestampLabel || '00:00';
  return `（对应画面：时间 ${timeText}，标注「${label}」）`;
}

function formatTechSourceTag(sourceLabel: '探针实测' | 'AI 推理' | undefined): string {
  return sourceLabel === '探针实测' ? '[探针实测]' : '[AI 推理]';
}

function renderBlockForAi(
  block: ReportBlock,
  screenshots: ReadonlyArray<AiHandoffScreenshotRef> | undefined,
  linkMode: 'clipboard' | 'archive',
): string {
  switch (block.type) {
    case 'hero':
    case 'visual_flow':
    case 'action_checklist':
      return '';
    case 'narrative': {
      const heading = block.heading ? `### ${block.heading}\n\n` : '';
      return `${heading}${block.body}`;
    }
    case 'summary_cards': {
      const lines = [block.heading ? `### ${block.heading}` : '### 核心指标'];
      for (const card of block.cards) {
        const note = card.note ? `（${card.note}）` : '';
        lines.push(`- **${card.label}**：${card.value}${note}`);
      }
      return lines.join('\n');
    }
    case 'callout':
      return `> **${block.title}**：${block.body.replace(/\r?\n/g, ' ')}`;
    case 'issue_card': {
      const lines = [
        `### [${SEVERITY_MAP[block.severity]}] ${block.title}`,
        '',
        `- **问题概述**：${block.summary}`,
      ];
      if (block.userImpact) lines.push(`- **用户/业务影响**：${block.userImpact}`);
      if (block.expected) lines.push(`- **期望表现**：${block.expected}`);
      if (block.actual) lines.push(`- **实际观察**：${block.actual}`);
      if (block.suggestion) lines.push(`- **修复建议**：${block.suggestion}`);
      if (block.reproSteps?.length) {
        lines.push('- **复现步骤**：');
        block.reproSteps.forEach((step, idx) => {
          lines.push(`  ${idx + 1}. ${step}`);
        });
      }
      if (block.quote) {
        lines.push(`- **用户原话**（${block.quote.timestampLabel}）：「${block.quote.text}」`);
      }
      if (block.techDetails) {
        const tag = formatTechSourceTag(block.techDetails.sourceLabel);
        lines.push(`- **技术定位** ${tag}：`);
        if (block.techDetails.filePath) {
          lines.push(`  - 源码位置：${tag} \`${block.techDetails.filePath}\``);
        }
        if (block.techDetails.componentStack) {
          lines.push(`  - 组件链路：${tag} \`${block.techDetails.componentStack}\``);
        }
        if (block.techDetails.apiEndpoint) {
          lines.push(`  - 相关接口：${tag} \`${block.techDetails.apiEndpoint}\``);
        }
        if (block.techDetails.errorMessage) {
          lines.push(`  - 异常信息：${tag} \`${block.techDetails.errorMessage}\``);
        }
        if (block.techDetails.locator) {
          lines.push(`  - 定位器：\`${block.techDetails.locator}\``);
        }
      }
      const seenShots = new Set<string>();
      const shotEntries: Array<{ id: string; caption?: string }> = [];
      if (block.screenshotId) {
        seenShots.add(block.screenshotId);
        shotEntries.push({ id: block.screenshotId, caption: block.focus?.pinLabel || block.title });
      }
      for (const s of block.screenshots ?? []) {
        if (seenShots.has(s.screenshotId)) continue;
        seenShots.add(s.screenshotId);
        shotEntries.push({ id: s.screenshotId, caption: s.caption || s.focus?.pinLabel || block.title });
      }
      for (const entry of shotEntries) {
        const ref = formatScreenshotRef(
          entry.id,
          entry.caption,
          block.timestampMs !== undefined ? formatMmSs(block.timestampMs) : undefined,
          screenshots,
          linkMode,
        );
        if (ref) lines.push(`- ${ref}`);
      }
      return lines.join('\n');
    }
    case 'step_timeline': {
      const lines = [`### ${block.heading}`];
      if (block.intro) lines.push('', block.intro);
      for (const step of block.steps) {
        const actionTag = step.actionType ? `[${ACTION_TYPE_MAP[step.actionType] ?? step.actionType}] ` : '';
        const timeTag = step.timestampLabel ? ` @ ${step.timestampLabel}` : '';
        lines.push('', `${step.stepNumber}. ${actionTag}**${step.title}**${timeTag}`);
        lines.push(`   - 说明：${step.description}`);
        if (step.expectedResult) lines.push(`   - 预期：${step.expectedResult}`);
        if (step.actualResult) lines.push(`   - 实际：${step.actualResult}`);
        if (step.locator) lines.push(`   - 定位器：\`${step.locator}\``);
        const ref = formatScreenshotRef(
          step.screenshotId,
          step.screenshotCaption || step.focus?.pinLabel || step.title,
          step.timestampLabel,
          screenshots,
          linkMode,
        );
        if (ref) lines.push(`   - ${ref}`);
      }
      return lines.join('\n');
    }
    case 'before_after': {
      const lines = [`### ${block.heading}`];
      for (const side of [block.left, block.right]) {
        const ref = formatScreenshotRef(
          side.screenshotId,
          side.focus?.pinLabel || side.label,
          undefined,
          screenshots,
          linkMode,
        );
        const desc = side.description ? `：${side.description}` : '';
        lines.push(`- **${side.label}**${desc}${ref ? ` ${ref}` : ''}`);
      }
      return lines.join('\n');
    }
    case 'comparison_table': {
      const esc = (cell: string) => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      const header = `| ${block.columns.map(esc).join(' | ')} |`;
      const divider = `| ${block.columns.map(() => '---').join(' | ')} |`;
      const rows = block.rows.map(
        (row) => `| ${block.columns.map((_, idx) => esc(row[idx] ?? '')).join(' | ')} |`,
      );
      return [`### ${block.heading}`, '', header, divider, ...rows].join('\n');
    }
    case 'code_evidence':
      return [`### ${block.title}`, '', `\`\`\`${block.language ?? ''}`, block.code, '```'].join('\n');
    case 'quote_highlight': {
      const ts = block.timestampLabel ? `（${block.timestampLabel}）` : '';
      const interp = block.interpretation ? `\n- 解读：${block.interpretation}` : '';
      return `> 用户原话${ts}：“${block.quote}”${interp}`;
    }
  }
}

function buildProbeAppendix(events: ReadonlyArray<CapturedEvent> | undefined): string {
  if (!events?.length) return '';
  const errorLines: string[] = [];
  const seenErrors = new Set<string>();
  const sourceLines: string[] = [];
  const seenSources = new Set<string>();

  for (const event of events) {
    if (event.kind === 'network_error' || event.kind === 'console_error') {
      const detail = event.errorDetail;
      const reqUrl = detail?.requestUrl ?? '';
      const httpStatus = detail?.httpStatus;
      const errMsg = detail?.message ?? event.value ?? '';
      const key = `${event.kind}|${reqUrl}|${httpStatus ?? ''}|${errMsg}`;
      if (!seenErrors.has(key)) {
        seenErrors.add(key);
        const time = formatMmSs(event.timestampMs);
        if (event.kind === 'network_error') {
          const status = httpStatus !== undefined ? `HTTP ${httpStatus}` : '网络错误';
          const url = reqUrl || '未知请求';
          const msg = errMsg ? ` — ${errMsg.replace(/\r?\n/g, ' ')}` : '';
          errorLines.push(`- \`[${time}]\` [探针实测] 网络异常 \`${status}\` \`${url}\`${msg}`);
        } else {
          errorLines.push(
            `- \`[${time}]\` [探针实测] 控制台异常：\`${(errMsg || '未知报错').replace(/\r?\n/g, ' ')}\``,
          );
        }
      }
    }

    const hint = event.sourceHint;
    if (hint?.filePath || hint?.componentStack?.length) {
      const fileSpec = hint.filePath
        ? `${hint.filePath}${hint.line !== undefined ? `:${hint.line}` : ''}`
        : '';
      const stack = hint.componentStack?.length ? hint.componentStack.join(' > ') : '';
      const locator = event.target?.playwrightLocator ?? '';
      const key = `${fileSpec}|${stack}|${locator}`;
      if (!seenSources.has(key)) {
        seenSources.add(key);
        const parts: string[] = [];
        if (fileSpec) parts.push(`源码 \`${fileSpec}\``);
        if (stack) parts.push(`组件 \`${stack}\``);
        if (locator) parts.push(`定位器 \`${locator}\``);
        if (parts.length > 0) {
          sourceLines.push(`- [探针实测] ${parts.join(' · ')}`);
        }
      }
    }
  }

  if (errorLines.length === 0 && sourceLines.length === 0) return '';
  const sections = ['## 探针实测技术附录'];
  if (errorLines.length > 0) {
    sections.push('', '### 运行时异常与接口报错', ...errorLines);
  }
  if (sourceLines.length > 0) {
    sections.push('', '### 实测源码与组件映射', ...sourceLines);
  }
  return sections.join('\n');
}

function buildAcceptanceChecklist(report: ReportDocument): string {
  const lines: string[] = [];
  for (const block of report.blocks) {
    if (block.type !== 'action_checklist') continue;
    for (const item of block.items) {
      const priority = item.priority ? `[${item.priority}] ` : '';
      const owner = item.ownerHint ? `（${item.ownerHint}）` : '';
      lines.push(`- [ ] ${priority}${owner}${item.text}`);
    }
  }
  if (lines.length === 0) return '';
  return ['## 待办验收清单', '', ...lines].join('\n');
}

export function buildAiHandoffMarkdown(input: AiHandoffInput): string {
  const { report, session, screenshots, events, linkMode } = input;
  const hero = getHeroBlock(report);
  const pageCtx = session?.pageContext;
  const viewport =
    pageCtx?.viewport?.width && pageCtx?.viewport?.height
      ? `${pageCtx.viewport.width}x${pageCtx.viewport.height}`
      : 'unknown';
  const duration =
    session?.durationMs !== undefined ? formatMmSs(session.durationMs) : 'unknown';

  const yamlHeader = [
    '---',
    `page_url: ${pageCtx?.url ? pageCtx.url : 'unknown'}`,
    `page_title: ${yamlScalar(pageCtx?.title || session?.title || hero.title)}`,
    `viewport: ${viewport}`,
    `framework: ${pageCtx?.frameworkDetected ?? 'unknown'}`,
    `recording_duration: ${duration}`,
    `report_title: ${yamlScalar(hero.title)}`,
    `skill: ${yamlScalar(report.skillId || 'builtin:auto-smart')}`,
    '---',
  ].join('\n');

  const aiDirective = [
    '> **AI 执行说明**',
    '> 1. 请先依据标有 `[探针实测]` 的源码路径、报错与接口核实代码，不要盲信 `[AI 推理]` 推测路径。',
    '> 2. 完成修改或补写测试后，请按文末「待办验收清单」逐项回归验证。',
  ].join('\n');

  const flowBlocks = report.blocks.filter((b) => b.type === 'visual_flow');
  const flowSummaryLines = flowBlocks.map((flow) => {
    const chain = flow.nodes
      .map((node, idx) => `${CIRCLED_NUMS[idx] ?? `${idx + 1}.`} ${node.label}`)
      .join(' → ');
    return `- **全局操作路径**：${chain}`;
  });

  const summarySection = [
    '## 一句话核心结论与操作路径',
    '',
    `- **标题**：${hero.title}`,
    `- **结论**：${hero.subtitle}`,
    ...flowSummaryLines,
  ].join('\n');

  const detailParts = report.blocks
    .map((block) => renderBlockForAi(block, screenshots, linkMode))
    .filter(Boolean);
  const detailsSection =
    detailParts.length > 0
      ? ['## 问题诊断与步骤规格', '', detailParts.join('\n\n')].join('\n')
      : '';

  const probeAppendix = buildProbeAppendix(events);
  const checklistSection = buildAcceptanceChecklist(report);

  const combined = [
    yamlHeader,
    aiDirective,
    summarySection,
    detailsSection,
    probeAppendix,
    checklistSection,
  ]
    .filter(Boolean)
    .join('\n\n');

  return stripInlineDataUrls(combined);
}

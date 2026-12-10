import {
  parseReportDocument,
  type ActionChecklistBlock,
  type ContentBlock,
  type HeroBlock,
  type IssueCardBlock,
  type ReportBlock,
  type ReportDocument,
  type StepTimelineBlock,
} from './schema';
import type { GeneratedDocument, StructuredItem, WalkthroughSession } from '../types/schema';

function formatDurationMmSs(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function shortHost(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.slice(0, 48);
  } catch {
    return url.slice(0, 48);
  }
}

export function buildDefaultHeroMeta(session?: WalkthroughSession): HeroBlock['meta'] {
  if (!session) return [];
  const meta: HeroBlock['meta'] = [];
  if (session.durationMs > 0) {
    meta.push({ label: '录屏时长', value: formatDurationMmSs(session.durationMs) });
  }
  if (session.pageContext?.url) {
    meta.push({ label: '目标页面', value: shortHost(session.pageContext.url) });
  }
  meta.push({
    label: '录制模式',
    value: session.mode === 'tab' ? '当前标签页' : '桌面窗口',
  });
  if (session.startedAt > 0) {
    const date = new Date(session.startedAt);
    meta.push({
      label: '日期',
      value: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    });
  }
  return meta.slice(0, 4);
}

function truncateStepTitle(text: string): string {
  const cleaned = text.replace(/\*\*|`|__/g, '').trim();
  if (!cleaned) return '操作步骤';
  const sentence = cleaned.split(/[。；：\n]|(?:\.\s)|(?:;\s)/)[0]?.trim() || cleaned;
  if (sentence.length <= 32) return sentence;
  const sliced = sentence.slice(0, 31);
  const lastSpace = sliced.lastIndexOf(' ');
  const candidate = lastSpace >= 16 ? sliced.slice(0, lastSpace) : sliced;
  return `${candidate.replace(/[，,、；;：:\s]+$/, '')}…`;
}

/**
 * 将自由 Markdown（历史 V1 文档或不支持 Tool Calling 模型的降级输出）
 * 确定性包装为合法的组件化 ReportDocument，确保始终通过高颜值渲染器输出。
 */
export function markdownToReportDocument(options: {
  markdown: string;
  fallbackTitle: string;
  session?: WalkthroughSession;
  skillId?: string;
  generatedAt?: number;
}): ReportDocument {
  const raw = options.markdown.trim();
  const lines = raw ? raw.split(/\r?\n/) : [];
  let title = options.fallbackTitle.trim() || '走查分析报告';
  let startIndex = 0;

  // 提取顶部一级标题
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!.trim();
    if (!line) continue;
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1) {
      title = h1[1]!.trim();
      startIndex = idx + 1;
    }
    break;
  }

  const contentBlocks: ContentBlock[] = [];
  let blockCounter = 0;
  const nextId = (prefix: string) => `${prefix}-${++blockCounter}`;

  let currentHeading = '核心要点';
  let proseBuffer: string[] = [];
  let stepBuffer: StepTimelineBlock['steps'] = [];
  let checklistBuffer: ActionChecklistBlock['items'] = [];
  let quoteBuffer: string[] = [];
  let subtitle = '';

  const flushChecklist = () => {
    if (checklistBuffer.length === 0) return;
    contentBlocks.push({
      id: nextId('actions'),
      type: 'action_checklist',
      heading: currentHeading,
      items: checklistBuffer,
    });
    checklistBuffer = [];
  };

  const flushQuotes = () => {
    const combined = quoteBuffer.join('\n').trim();
    quoteBuffer = [];
    if (!combined) return;
    contentBlocks.push({
      id: nextId('quote'),
      type: 'quote_highlight',
      quote: combined,
    });
  };

  const flushProse = () => {
    const cleaned = proseBuffer.join('\n').trim();
    proseBuffer = [];
    if (!cleaned) return;
    if (!subtitle && contentBlocks.length === 0 && currentHeading === '核心要点') {
      const firstLine = cleaned.split(/\r?\n/)[0]!.replace(/^[-*>\s]+/, '').trim();
      if (firstLine && firstLine.length <= 120 && !/^!\[/.test(firstLine)) {
        subtitle = firstLine;
        const rest = cleaned.split(/\r?\n/).slice(1).join('\n').trim();
        if (!rest) return;
        contentBlocks.push({
          id: nextId('narrative'),
          type: 'narrative',
          heading: currentHeading,
          body: rest,
        });
        return;
      }
    }
    // 如果正文里嵌入了 screenshot:id，则转为精简 step_timeline 以展示截图
    const shotMatches = [...cleaned.matchAll(/!\[([^\]]*)\]\(screenshot:([^)\s]+)\)/g)];
    if (shotMatches.length > 0) {
      const textWithoutImgs = cleaned
        .replace(/!\[([^\]]*)\]\(screenshot:([^)\s]+)\)/g, '')
        .trim();
      const steps: StepTimelineBlock['steps'] = shotMatches.map((match, idx) => ({
        stepNumber: idx + 1,
        title: truncateStepTitle(match[1]?.trim() || `关键画面 ${idx + 1}`),
        description:
          idx === 0 && textWithoutImgs
            ? textWithoutImgs
            : match[1]?.trim() || '对应录屏关键截图',
        screenshotId: match[2]!.trim(),
        screenshotCaption: match[1]?.trim() || undefined,
      }));
      contentBlocks.push({
        id: nextId('steps'),
        type: 'step_timeline',
        heading: currentHeading,
        steps,
      });
      return;
    }

    contentBlocks.push({
      id: nextId('narrative'),
      type: 'narrative',
      heading: currentHeading,
      body: cleaned,
    });
  };

  const flushSteps = () => {
    if (stepBuffer.length === 0) return;
    contentBlocks.push({
      id: nextId('steps'),
      type: 'step_timeline',
      heading: currentHeading,
      steps: stepBuffer,
    });
    stepBuffer = [];
  };

  const flushAll = () => {
    flushSteps();
    flushChecklist();
    flushQuotes();
    flushProse();
  };

  let idx = startIndex;
  while (idx < lines.length) {
    const line = lines[idx]!;
    const trimmed = line.trim();

    // 围栏代码块
    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fence) {
      flushAll();
      const language = fence[1] || undefined;
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !/^```\s*$/.test(lines[idx]!.trim())) {
        codeLines.push(lines[idx]!);
        idx += 1;
      }
      const code = codeLines.join('\n').trimEnd();
      if (code) {
        contentBlocks.push({
          id: nextId('code'),
          type: 'code_evidence',
          title: currentHeading,
          language,
          code,
        });
      }
      idx += 1;
      continue;
    }

    // 二/三级标题开启新段
    const headingMatch = /^#{2,3}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushAll();
      currentHeading = headingMatch[1]!.trim();
      idx += 1;
      continue;
    }

    // GFM 表格（>=2 列）
    if (
      trimmed.startsWith('|') &&
      idx + 1 < lines.length &&
      /^\|[\s:-]+(?:\|[\s:-]+)+\|?$/.test(lines[idx + 1]!.trim())
    ) {
      flushAll();
      const splitRow = (rowLine: string) =>
        rowLine
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const columns = splitRow(trimmed).filter(Boolean).slice(0, 5);
      idx += 2;
      const rows: string[][] = [];
      while (idx < lines.length && lines[idx]!.trim().startsWith('|')) {
        rows.push(splitRow(lines[idx]!).slice(0, columns.length));
        idx += 1;
      }
      if (columns.length >= 2) {
        contentBlocks.push({
          id: nextId('table'),
          type: 'comparison_table',
          heading: currentHeading,
          columns,
          rows,
        });
      }
      continue;
    }

    // Markdown 任务清单（- [ ] / - [x]）
    const taskMatch = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (taskMatch) {
      flushSteps();
      flushQuotes();
      flushProse();
      let taskText = taskMatch[2]!.trim();
      let priority: 'P0' | 'P1' | 'P2' | undefined;
      const prioMatch = /^(?:\*\*)?\[(P[012])\](?:\*\*)?\s*/.exec(taskText);
      if (prioMatch) {
        priority = prioMatch[1] as 'P0' | 'P1' | 'P2';
        taskText = taskText.slice(prioMatch[0].length).trim();
      }
      if (taskText) {
        checklistBuffer.push({
          text: taskText,
          ...(priority ? { priority } : {}),
        });
      }
      idx += 1;
      continue;
    }

    // Markdown 引用（> ...）
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushSteps();
      flushChecklist();
      flushProse();
      const quoteLine = quoteMatch[1]!.trim();
      if (quoteLine) quoteBuffer.push(quoteLine);
      idx += 1;
      continue;
    }

    // 有序步骤列表
    const orderedStep = /^(\d+)\.\s+(.+)$/.exec(trimmed);
    if (orderedStep) {
      flushChecklist();
      flushQuotes();
      flushProse();
      const stepNum = Number(orderedStep[1]);
      let desc = orderedStep[2]!.trim();
      let shotId: string | undefined;
      let shotCaption: string | undefined;
      const inlineShot = /!\[([^\]]*)\]\(screenshot:([^)\s]+)\)/.exec(desc);
      if (inlineShot) {
        shotCaption = inlineShot[1]?.trim() || undefined;
        shotId = inlineShot[2]!.trim();
        desc = desc.replace(inlineShot[0], '').trim() || shotCaption || `步骤 ${stepNum}`;
      }
      stepBuffer.push({
        stepNumber: stepNum > 0 ? stepNum : stepBuffer.length + 1,
        title: truncateStepTitle(desc),
        description: desc,
        screenshotId: shotId,
        screenshotCaption: shotCaption,
      });
      idx += 1;
      continue;
    }

    // 独立截图行（挂到上一个步骤或单独进入 proseBuffer）
    const standaloneShot = /^!\[([^\]]*)\]\(screenshot:([^)\s]+)\)$/.exec(trimmed);
    if (standaloneShot && stepBuffer.length > 0 && !stepBuffer[stepBuffer.length - 1]!.screenshotId) {
      stepBuffer[stepBuffer.length - 1]!.screenshotId = standaloneShot[2]!.trim();
      stepBuffer[stepBuffer.length - 1]!.screenshotCaption = standaloneShot[1]?.trim() || undefined;
      idx += 1;
      continue;
    }

    if (!trimmed) {
      if (stepBuffer.length > 0) flushSteps();
      else if (checklistBuffer.length > 0) flushChecklist();
      else if (quoteBuffer.length > 0) flushQuotes();
      else proseBuffer.push('');
    } else {
      flushSteps();
      flushChecklist();
      flushQuotes();
      proseBuffer.push(line);
    }
    idx += 1;
  }

  flushAll();

  const hero: HeroBlock = {
    id: 'hero-1',
    type: 'hero',
    title,
    subtitle: subtitle || '基于录屏语音、界面画面与页面线索自动整理。',
    meta: buildDefaultHeroMeta(options.session),
  };

  const blocks: ReportBlock[] = [hero, ...contentBlocks];
  return {
    version: 3,
    title,
    skillId: options.skillId,
    generatedAt: options.generatedAt ?? Date.now(),
    blocks,
  };
}

function legacyItemsToBlocks(items: StructuredItem[]): ContentBlock[] {
  const active = [...items]
    .filter((item) => item.reviewStatus !== 'rejected')
    .sort((left, right) => left.index - right.index);

  const blocks: ContentBlock[] = [];
  for (const item of active) {
    const firstCode = item.suspectedCodeLocations?.[0];
    const firstStepWithLocator = item.steps.find((step) => step.locator);
    const hasTech = Boolean(firstCode || firstStepWithLocator);
    const issue: IssueCardBlock = {
      id: `issue-${item.index}`,
      type: 'issue_card',
      severity: item.severity ?? 'medium',
      title: item.title,
      summary: item.summary || item.title,
      quote: item.sourceQuote
        ? {
            timestampLabel: formatDurationMmSs(item.sourceQuote.startMs),
            text: item.sourceQuote.quote,
          }
        : undefined,
      screenshotId: item.screenshotIds[0] ?? item.steps.find((step) => step.screenshotId)?.screenshotId,
      techDetails: hasTech
        ? {
            sourceLabel:
              item.source === 'probe' ||
              (firstCode?.reason && /实测|探针|runtime|probe/i.test(firstCode.reason))
                ? '探针实测'
                : 'AI 推理',
            filePath: firstCode?.filePath
              ? `${firstCode.filePath}${firstCode.line === undefined ? '' : `:${firstCode.line}`}`
              : undefined,
            componentStack: firstCode?.componentName,
            apiEndpoint: firstCode?.apiEndpoint,
            locator: firstStepWithLocator?.locator,
          }
        : undefined,
    };
    blocks.push(issue);

    if (item.steps.length > 0) {
      blocks.push({
        id: `steps-${item.index}`,
        type: 'step_timeline',
        heading: `${item.title} · 复现步骤`,
        steps: item.steps.map((step) => ({
          stepNumber: step.stepNumber,
          title: truncateStepTitle(step.action),
          description: step.action,
          expectedResult: step.expectedResult,
          screenshotId: step.screenshotId,
          locator: step.locator,
        })),
      });
    }
  }
  return blocks;
}

/**
 * 统一把会话数据解析为唯一的一份 ReportDocument（绝不重复堆砌文档+事项+未引用截图）。
 */
export function resolveSessionReport(input: {
  session: WalkthroughSession;
  document?: GeneratedDocument;
  items?: StructuredItem[];
  report?: ReportDocument;
}): ReportDocument {
  if (input.report) return input.report;

  const parsedFromDoc = parseReportDocument(input.document?.reportJson);
  if (parsedFromDoc) return parsedFromDoc;

  if (input.document?.markdown?.trim()) {
    return markdownToReportDocument({
      markdown: input.document.markdown,
      fallbackTitle: input.document.title || input.session.title,
      session: input.session,
      skillId: input.session.outputTemplateId,
      generatedAt: input.document.updatedAt,
    });
  }

  const itemBlocks = legacyItemsToBlocks(input.items ?? []);
  const hero: HeroBlock = {
    id: 'hero-1',
    type: 'hero',
    title: input.document?.title || input.session.title || '走查报告',
    subtitle:
      itemBlocks.length > 0
        ? `共整理 ${itemBlocks.filter((b) => b.type === 'issue_card').length} 项走查发现。`
        : '本会话尚未生成报告，请在工作台点击一键生成。',
    meta: buildDefaultHeroMeta(input.session),
  };

  if (itemBlocks.length === 0) {
    return {
      version: 2,
      title: hero.title,
      skillId: input.session.outputTemplateId,
      generatedAt: input.document?.updatedAt ?? input.session.endedAt ?? input.session.startedAt,
      blocks: [
        hero,
        {
          id: 'callout-empty',
          type: 'callout',
          tone: 'info',
          title: '等待生成报告',
          body: '录屏素材已保存，切换到「Agent 对话」即可一键生成组件化交互式报告。',
        },
      ],
    };
  }

  return {
    version: 2,
    title: hero.title,
    skillId: input.session.outputTemplateId,
    generatedAt: input.document?.updatedAt ?? input.session.endedAt ?? input.session.startedAt,
    blocks: [hero, ...itemBlocks],
  };
}

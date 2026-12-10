import type { ExportScreenshot, ExportScreenshotMetadata, ScreenshotLinkMode } from '../export/types';
import type { IssueCardBlock, ReportBlock, ReportDocument } from './schema';

export type ReportMarkdownScreenshot = ExportScreenshotMetadata &
  Partial<Pick<ExportScreenshot, 'dataUrl'>>;

const SEVERITY_LABELS: Record<IssueCardBlock['severity'], string> = {
  blocker: '阻断',
  high: '严重',
  medium: '中等',
  low: '低',
};

export function stripInlineDataUrls(text: string): string {
  return text.replace(
    /data:image\/[a-z\d.+-]+(?:;[\w=.+-]+)*,[^\s"'<>()[\]]*/gi,
    '[已省略内嵌图片]',
  );
}

function formatMmSs(timestampMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(timestampMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function findScreenshot(
  id: string,
  screenshots: ReportMarkdownScreenshot[],
): ReportMarkdownScreenshot | undefined {
  return screenshots.find((shot) => shot.id === id || shot.aliases?.includes(id));
}

const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥'];

function formatImageRef(
  screenshotId: string | undefined,
  alt: string,
  screenshots: ReportMarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  if (!screenshotId) return '';
  const shot = findScreenshot(screenshotId, screenshots);
  if (!shot) return '';
  const cleanAlt = alt.replace(/[\]\r\n]/g, ' ').trim();
  if (mode === 'handoff') {
    const label = cleanAlt || shot.fileName.replace(/\.(?:png|webp|jpe?g)$/i, '');
    return `> 📷 画面 @ ${formatMmSs(shot.timestampMs)}：${label}`;
  }
  const relativePath = `./screenshots/${shot.fileName}`;
  const src = mode === 'files' ? relativePath : shot.dataUrl;
  if (!src) return '';
  return `![${cleanAlt}](${src})`;
}

function renderBlockMarkdown(
  block: ReportBlock,
  screenshots: ReportMarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  switch (block.type) {
    case 'hero': {
      const lines = [`# ${block.title}`, '', block.subtitle];
      if (block.meta.length > 0) {
        lines.push(
          '',
          block.meta.map((entry) => `**${entry.label}**：${entry.value}`).join(' · '),
        );
      }
      return lines.join('\n');
    }
    case 'visual_flow': {
      const flow = block.nodes
        .map((node, index) => `${CIRCLED_NUMS[index] ?? `${index + 1}.`} ${node.label}`)
        .join(' → ');
      return block.heading ? `## ${block.heading}\n\n${flow}` : flow;
    }
    case 'narrative':
      return block.heading ? `## ${block.heading}\n\n${block.body}` : block.body;
    case 'summary_cards': {
      const lines: string[] = [];
      if (block.heading) lines.push(`## ${block.heading}`, '');
      for (const card of block.cards) {
        const note = card.note ? ` — ${card.note}` : '';
        lines.push(`- **${card.label}**：${card.value}${note}`);
      }
      return lines.join('\n');
    }
    case 'callout':
      return [`> **${block.title}**`, `> `, `> ${block.body.replace(/\r?\n/g, '\n> ')}`].join('\n');
    case 'step_timeline': {
      const lines = [`## ${block.heading}`];
      if (block.intro) lines.push('', block.intro);
      for (const step of block.steps) {
        const time = step.timestampLabel ? `（${step.timestampLabel}）` : '';
        lines.push('', `### ${step.stepNumber}. ${step.title}${time}`, '', step.description);
        if (step.expectedResult) lines.push('', `- **预期结果**：${step.expectedResult}`);
        if (step.actualResult) lines.push(`- **实际结果**：${step.actualResult}`);
        if (step.locator) lines.push(`- **定位器**：\`${step.locator}\``);
        const img = formatImageRef(
          step.screenshotId,
          step.screenshotCaption || `步骤 ${step.stepNumber} 截图`,
          screenshots,
          mode,
        );
        if (img) lines.push('', img);
      }
      return lines.join('\n');
    }
    case 'issue_card': {
      const lines = [
        `## [${SEVERITY_LABELS[block.severity]}] ${block.title}`,
        '',
        block.summary,
      ];
      if (block.userImpact) lines.push('', `- **用户影响**：${block.userImpact}`);
      if (block.expected) lines.push('', `- **期望表现**：${block.expected}`);
      if (block.actual) lines.push(`- **实际观察**：${block.actual}`);
      if (block.suggestion) lines.push(`- **改进建议**：${block.suggestion}`);
      if (block.reproSteps?.length) {
        lines.push('', '### 复现步骤', '');
        block.reproSteps.forEach((stepText, idx) => {
          lines.push(`${idx + 1}. ${stepText}`);
        });
      }
      if (block.quote) {
        lines.push('', `> 原话（${block.quote.timestampLabel}）：“${block.quote.text}”`);
      }
      const seenShots = new Set<string>();
      if (block.screenshotId) {
        seenShots.add(block.screenshotId);
        const img = formatImageRef(
          block.screenshotId,
          block.focus?.pinLabel || block.title,
          screenshots,
          mode,
        );
        if (img) lines.push('', img);
      }
      for (const shot of block.screenshots ?? []) {
        if (seenShots.has(shot.screenshotId)) continue;
        seenShots.add(shot.screenshotId);
        const img = formatImageRef(
          shot.screenshotId,
          shot.caption || shot.focus?.pinLabel || block.title,
          screenshots,
          mode,
        );
        if (img) lines.push('', img);
      }
      if (block.techDetails) {
        const techLines: string[] = [];
        if (block.techDetails.sourceLabel) {
          techLines.push(`- 证据来源：${block.techDetails.sourceLabel}`);
        }
        if (block.techDetails.filePath) {
          techLines.push(`- 源码路径：\`${block.techDetails.filePath}\``);
        }
        if (block.techDetails.componentStack) {
          techLines.push(`- 组件链路：\`${block.techDetails.componentStack}\``);
        }
        if (block.techDetails.apiEndpoint) {
          techLines.push(`- 相关接口：\`${block.techDetails.apiEndpoint}\``);
        }
        if (block.techDetails.errorMessage) {
          techLines.push(`- 异常信息：\`${block.techDetails.errorMessage}\``);
        }
        if (block.techDetails.locator) {
          techLines.push(`- 定位器：\`${block.techDetails.locator}\``);
        }
        if (techLines.length > 0) {
          lines.push('', '<details>', '<summary>技术线索</summary>', '', ...techLines, '', '</details>');
        }
      }
      return lines.join('\n');
    }
    case 'before_after': {
      const lines = [`## ${block.heading}`];
      for (const side of [block.left, block.right]) {
        lines.push('', `### ${side.label}`);
        if (side.description) lines.push('', side.description);
        const img = formatImageRef(side.screenshotId, side.label, screenshots, mode);
        if (img) lines.push('', img);
      }
      return lines.join('\n');
    }
    case 'comparison_table': {
      const sanitizeCell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      const header = `| ${block.columns.map(sanitizeCell).join(' | ')} |`;
      const divider = `| ${block.columns.map(() => '---').join(' | ')} |`;
      const rows = block.rows.map(
        (row) =>
          `| ${block.columns.map((_col, idx) => sanitizeCell(row[idx] ?? '')).join(' | ')} |`,
      );
      return [`## ${block.heading}`, '', header, divider, ...rows].join('\n');
    }
    case 'code_evidence':
      return [
        `## ${block.title}`,
        '',
        `\`\`\`${block.language ?? ''}`,
        block.code,
        '```',
      ].join('\n');
    case 'quote_highlight': {
      const prefix = block.timestampLabel ? `（${block.timestampLabel}）` : '';
      const lines = [`> ${prefix}“${block.quote}”`];
      if (block.interpretation) lines.push('', `> 解读：${block.interpretation}`);
      return lines.join('\n');
    }
    case 'action_checklist': {
      const lines = [`## ${block.heading}`, ''];
      for (const item of block.items) {
        const priority = item.priority ? `**[${item.priority}]**` : '';
        const owner = item.ownerHint ? `（${item.ownerHint}）` : '';
        const prefix = `${priority}${owner}${priority || owner ? ' ' : ''}`;
        lines.push(`- [ ] ${prefix}${item.text}`);
      }
      return lines.join('\n');
    }
  }
}

export function reportToMarkdown(
  report: ReportDocument,
  screenshots: ReportMarkdownScreenshot[],
  mode: ScreenshotLinkMode = 'files',
): string {
  const rendered = report.blocks
    .map((block) => renderBlockMarkdown(block, screenshots, mode))
    .filter(Boolean)
    .join('\n\n');
  return mode === 'data' ? rendered : stripInlineDataUrls(rendered);
}

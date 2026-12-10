import { parseReportDocument } from '../report/schema';
import { reportToMarkdown, stripInlineDataUrls } from '../report/toMarkdown';
import type { GeneratedDocument, StructuredItem } from '../types/schema';
import type { ExportScreenshot, ExportScreenshotMetadata, ScreenshotLinkMode } from './types';

const exportedStatuses = new Set(['confirmed', 'edited', 'pending']);
type MarkdownScreenshot = ExportScreenshotMetadata & Partial<Pick<ExportScreenshot, 'dataUrl'>>;

export function stripInlineImageData(markdown: string): string {
  return stripInlineDataUrls(markdown);
}

function findScreenshot(id: string, screenshots: MarkdownScreenshot[]) {
  return screenshots.find(
    (candidate) => candidate.id === id || candidate.aliases?.includes(id),
  );
}

function sourceLabel(item: StructuredItem): string | undefined {
  if (item.source === 'probe') return '探针实测';
  if (item.source === 'inferred') return 'AI 推理';
  const reason = item.suspectedCodeLocations?.[0]?.reason ?? '';
  if (!reason) return undefined;
  return /实测|探针|runtime|probe/i.test(reason) ? '探针实测' : 'AI 推理';
}

function imageReference(
  screenshotId: string,
  alt: string,
  screenshots: MarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  const screenshot = findScreenshot(screenshotId, screenshots);
  if (!screenshot) return `> 截图缺失：${screenshotId}`;
  const path = `./screenshots/${screenshot.fileName}`;
  if (mode === 'handoff') {
    const seconds = Math.floor(screenshot.timestampMs / 1000);
    const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    return `[截图 ${screenshot.fileName.replace(/\.png$/i, '')} · ${time}](${path})`;
  }
  const source = mode === 'files' ? path : screenshot.dataUrl;
  if (!source) return `> 截图缺失：${screenshotId}`;
  return `![${alt.replace(/[\]\n]/g, ' ')}](${source})`;
}

export function createItemMarkdown(
  item: StructuredItem,
  screenshots: MarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  const lines = [
    `## ${item.index}. ${item.title}`,
    '',
    `- 类型：${item.kind}`,
    `- 置信度：${Math.round(item.confidence * 100)}%`,
  ];
  if (item.severity) lines.push(`- 严重度：${item.severity}`);
  const origin = sourceLabel(item);
  if (origin) lines.push(`- 代码路径来源：${origin}`);
  if (item.summary) lines.push('', item.summary);
  if (item.steps.length > 0) {
    lines.push('', '复现步骤：');
    for (const step of item.steps) {
      const locator = step.locator ? `（定位器：\`${step.locator}\`）` : '';
      const expected = step.expectedResult ? `，预期：${step.expectedResult}` : '';
      lines.push(`${step.stepNumber}. ${step.action}${locator}${expected}`);
      if (step.screenshotId) {
        lines.push(
          `${' '.repeat(String(step.stepNumber).length + 2)}${imageReference(step.screenshotId, `步骤 ${step.stepNumber} 截图`, screenshots, mode)}`,
        );
      }
    }
  }
  if (item.suspectedCodeLocations?.length) {
    lines.push('', '疑似代码位置：');
    for (const location of item.suspectedCodeLocations) {
      const path = location.filePath
        ? `${location.filePath}${location.line === undefined ? '' : `:${location.line}`}`
        : '未定位到源码文件';
      lines.push(
        `- \`${path}\` · ${location.reason} · 置信度 ${Math.round(location.confidence * 100)}%`,
      );
      if (location.componentName) lines.push(`  - 组件：${location.componentName}`);
      if (location.apiEndpoint) lines.push(`  - 接口：${location.apiEndpoint}`);
    }
  }
  if (item.sourceQuote) {
    lines.push(
      '',
      `原话（${Math.round(item.sourceQuote.startMs / 1000)}s）：“${item.sourceQuote.quote}”`,
    );
  }
  if (item.screenshotIds.length > 0) {
    lines.push('', '关联截图：');
    item.screenshotIds.forEach((id, index) =>
      lines.push(imageReference(id, `截图 ${index + 1}`, screenshots, mode)),
    );
  }
  const markdown = lines.join('\n');
  return mode === 'handoff' ? stripInlineImageData(markdown) : markdown;
}

export function createChecklistMarkdown(
  items: StructuredItem[],
  screenshots: MarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  const sections = items
    .filter((item) => exportedStatuses.has(item.reviewStatus))
    .sort((left, right) => left.index - right.index)
    .map((item) => createItemMarkdown(item, screenshots, mode));
  return [
    '# 走查事项',
    '',
    sections.length ? sections.join('\n\n') : '没有可导出的事项。',
  ].join('\n');
}

export function createDocumentMarkdown(
  document: GeneratedDocument | undefined,
  screenshots: MarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  const parsedReport = parseReportDocument(document?.reportJson);
  if (parsedReport) {
    return reportToMarkdown(parsedReport, screenshots, mode);
  }
  const source =
    document?.markdown || `# ${document?.title ?? '走查报告'}\n\n暂无报告内容。`;
  const text = stripInlineImageData(source);
  return text.replace(
    /!\[([^\]]*)\]\(screenshot:([^)]+)\)/g,
    (_match, alt: string, id: string) => imageReference(id, alt, screenshots, mode),
  );
}

export function createSessionMarkdown(
  document: GeneratedDocument | undefined,
  items: StructuredItem[],
  screenshots: MarkdownScreenshot[],
  mode: ScreenshotLinkMode,
): string {
  if (document) return createDocumentMarkdown(document, screenshots, mode);
  return createChecklistMarkdown(items, screenshots, mode);
}

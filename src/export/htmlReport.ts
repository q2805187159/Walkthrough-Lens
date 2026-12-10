import { resolveSessionReport } from '../report/fromLegacy';
import { renderHtmlReport, type ReportSessionMeta } from '../report/renderHtmlReport';
import { buildAiHandoffMarkdown } from '../report/toAiHandoff';
import type { GeneratedDocument } from '../types/schema';
import type { SessionExportData } from './types';

export function resolveDocumentVersion(
  document: GeneratedDocument | undefined,
  selectedVersion?: number,
): GeneratedDocument | undefined {
  if (!document || selectedVersion === undefined) return document;
  const chosen = document.versions.find((entry) => entry.version === selectedVersion);
  if (!chosen) return document;
  return {
    ...document,
    markdown: chosen.markdown,
    reportJson: chosen.reportJson,
    currentVersion: chosen.version,
    updatedAt: chosen.createdAt,
  };
}

function formatDurationMmSs(durationMs: number | undefined): string | undefined {
  if (!durationMs || durationMs <= 0) return undefined;
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

export function buildReportSessionMeta(input: Pick<SessionExportData, 'session'>): ReportSessionMeta {
  const pageCtx = input.session.pageContext;
  return {
    url: pageCtx?.url || undefined,
    viewport:
      pageCtx?.viewport?.width && pageCtx?.viewport?.height
        ? `${pageCtx.viewport.width}x${pageCtx.viewport.height}`
        : undefined,
    framework: pageCtx?.frameworkDetected || undefined,
    durationLabel: formatDurationMmSs(input.session.durationMs),
  };
}

/**
 * 统一通过 V3 组件化报告渲染器生成离线自包含的交互式 HTML 报告（含三视图切换与内嵌无损 JSON）。
 */
export function createStandaloneHtml(
  input: SessionExportData,
  options?: {
    initialTheme?: 'light' | 'dark';
    initialAudience?: 'reader' | 'engineer' | 'ai';
    hideTopbar?: boolean;
  },
): string {
  const report = resolveSessionReport(input);
  const sessionMeta = buildReportSessionMeta(input);
  const aiHandoffMarkdown = buildAiHandoffMarkdown({
    report,
    session: input.session,
    screenshots: input.screenshots,
    events: input.events,
    linkMode: 'clipboard',
  });

  return renderHtmlReport({
    report,
    screenshots: input.screenshots,
    sessionMeta,
    aiHandoffMarkdown,
    initialTheme: options?.initialTheme ?? 'light',
    initialAudience: options?.initialAudience ?? 'reader',
    hideTopbar: options?.hideTopbar ?? false,
    includeAllRawScreenshots: input.includeAllRawScreenshots ?? false,
  });
}

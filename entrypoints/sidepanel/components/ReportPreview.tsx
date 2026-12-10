import { Bot, Download, ExternalLink, Printer, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildReportSessionMeta } from '../../../src/export/htmlReport';
import { resolveSessionReport } from '../../../src/report/fromLegacy';
import { renderHtmlReport, type ReportScreenshotAsset } from '../../../src/report/renderHtmlReport';
import { attachReportRuntime } from '../../../src/report/reportRuntime';
import { parseReportDocument, type ReportDocument } from '../../../src/report/schema';
import { buildAiHandoffMarkdown } from '../../../src/report/toAiHandoff';
import type {
  CapturedEvent,
  GeneratedDocument,
  StructuredItem,
  WalkthroughSession,
} from '../../../src/types/schema';

export interface ReportPreviewProps {
  session?: WalkthroughSession;
  document?: GeneratedDocument;
  items: StructuredItem[];
  events: CapturedEvent[];
  assets: ReportScreenshotAsset[];
  selectedVersion?: number;
  onSelectVersion: (version: number | undefined) => void;
  onRestoreVersion?: (version: number) => void;
  onGoToChat: () => void;
  onOpenFullscreen: (version?: number, theme?: 'light' | 'dark') => void;
  onCopyAiHandoff: () => void;
  onDownloadHtml: () => void;
  onSeekVideo?: (timestampMs: number) => void;
}

function useDocumentTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' && window.document.documentElement.dataset.theme === 'dark'
      ? 'dark'
      : 'light',
  );
  useEffect(() => {
    const root = window.document.documentElement;
    const sync = () => setTheme(root.dataset.theme === 'dark' ? 'dark' : 'light');
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

function formatVersionTime(ts: number): string {
  const date = new Date(ts);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function ReportPreview({
  session,
  document,
  items,
  events,
  assets,
  selectedVersion,
  onSelectVersion,
  onRestoreVersion,
  onGoToChat,
  onOpenFullscreen,
  onCopyAiHandoff,
  onDownloadHtml,
  onSeekVideo,
}: ReportPreviewProps) {
  const theme = useDocumentTheme();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const runtimeCleanupRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => runtimeCleanupRef.current?.(), []);

  useEffect(() => {
    if (!onSeekVideo) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (!event.data || typeof event.data !== 'object') return;
      const msg = event.data as { type?: unknown; timestampMs?: unknown };
      if (msg.type === 'wl-report-seek' && typeof msg.timestampMs === 'number' && Number.isFinite(msg.timestampMs)) {
        onSeekVideo(Math.max(0, Math.round(msg.timestampMs)));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onSeekVideo]);

  const versions = useMemo(() => {
    if (!document) return [];
    if (document.versions.length > 0) return document.versions;
    return [
      {
        version: document.currentVersion,
        markdown: document.markdown,
        reportJson: document.reportJson,
        createdAt: document.updatedAt,
        summary: '当前版本',
      },
    ];
  }, [document]);

  const activeVersionNumber =
    selectedVersion && versions.some((v) => v.version === selectedVersion)
      ? selectedVersion
      : (document?.currentVersion ?? versions.at(-1)?.version);

  const isHistoricalVersion =
    activeVersionNumber !== undefined &&
    document !== undefined &&
    activeVersionNumber !== document.currentVersion;

  const activeReport: ReportDocument | undefined = useMemo(() => {
    if (!session || (!document && items.length === 0)) return undefined;
    const chosen = versions.find((v) => v.version === activeVersionNumber);
    if (chosen) {
      const parsed = parseReportDocument(chosen.reportJson);
      if (parsed) return parsed;
      return resolveSessionReport({
        session,
        document: document
          ? { ...document, markdown: chosen.markdown, reportJson: chosen.reportJson }
          : undefined,
        items,
      });
    }
    return resolveSessionReport({ session, document, items });
  }, [session, document, items, versions, activeVersionNumber]);

  const renderedHtml = useMemo(() => {
    if (!activeReport || !session) return '';
    const sessionMeta = buildReportSessionMeta({ session });
    const aiHandoffMarkdown = buildAiHandoffMarkdown({
      report: activeReport,
      session,
      screenshots: assets,
      events,
      linkMode: 'clipboard',
    });
    return renderHtmlReport({
      report: activeReport,
      screenshots: assets,
      sessionMeta,
      aiHandoffMarkdown,
      initialTheme: theme,
      hideTopbar: true,
      includeScript: false,
    });
  }, [activeReport, session, assets, events, theme]);

  if (!activeReport) {
    return (
      <div className="report-preview-empty">
        <div className="report-preview-empty-card">
          <Sparkles size={24} className="report-preview-empty-icon" aria-hidden />
          <h3>尚未生成报告</h3>
          <p>在「Agent 对话」点击一键生成，即可在此实时预览人机双可读交互式报告。</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={onGoToChat}>
            返回 Agent 对话
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="report-preview" aria-label="报告预览">
      <div className="report-preview-bar">
        <div className="report-preview-version">
          {versions.length > 0 && (
            <label className="report-version-select">
              <span className="sr-only">报告版本</span>
              <select
                aria-label="报告版本"
                className="input input-sm"
                value={activeVersionNumber ?? 1}
                onChange={(event) => onSelectVersion(Number(event.target.value))}
              >
                {[...versions].reverse().map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} · {formatVersionTime(v.createdAt)}
                    {v.summary ? ` ${v.summary.slice(0, 10)}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isHistoricalVersion && onRestoreVersion && activeVersionNumber !== undefined && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => onRestoreVersion(activeVersionNumber)}
            >
              <RotateCcw size={11} aria-hidden />
              恢复此版本
            </button>
          )}
        </div>
        <div className="report-preview-actions">
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => onOpenFullscreen(activeVersionNumber, theme)}
            title="在新标签页全屏查看双栏报告"
          >
            <ExternalLink size={12} aria-hidden />
            全屏
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={onCopyAiHandoff}
            title="复制面向 Cursor / Claude / Codex 的高信噪比 AI 交接包"
          >
            <Bot size={12} aria-hidden />
            复制给 AI
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onDownloadHtml}
            title="下载离线单文件 HTML 报告"
          >
            <Download size={12} aria-hidden />
            HTML
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => iframeRef.current?.contentWindow?.print()}
            title="打印或导出为 PDF"
          >
            <Printer size={12} aria-hidden />
            PDF
          </button>
        </div>
      </div>
      <iframe
        ref={iframeRef}
        title="报告实时预览"
        sandbox="allow-same-origin allow-modals"
        srcDoc={renderedHtml}
        className="report-preview-frame"
        onLoad={() => {
          runtimeCleanupRef.current?.();
          const doc = iframeRef.current?.contentDocument;
          if (doc) runtimeCleanupRef.current = attachReportRuntime(doc);
        }}
      />
    </div>
  );
}

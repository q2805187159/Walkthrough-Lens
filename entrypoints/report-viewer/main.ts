import { buildReportSessionMeta } from '../../src/export/htmlReport';
import { prepareReportScreenshots } from '../../src/export/images';
import { resolveSessionReport } from '../../src/report/fromLegacy';
import { renderHtmlReport } from '../../src/report/renderHtmlReport';
import { attachReportRuntime } from '../../src/report/reportRuntime';
import { parseReportDocument, type ReportDocument } from '../../src/report/schema';
import { buildAiHandoffMarkdown } from '../../src/report/toAiHandoff';
import { reportToMarkdown } from '../../src/report/toMarkdown';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import {
  createStorage,
  getSession,
  listDocumentsBySession,
  listEventsBySession,
  listItemsBySession,
  listScreenshotsBySession,
  openWalkthroughDB,
} from '../../src/storage/db';
import { getSettings } from '../../src/storage/settings';

async function copyClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok: boolean;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

function flashButtonLabel(button: HTMLButtonElement, message: string): void {
  const prev = button.textContent;
  button.textContent = message;
  window.setTimeout(() => {
    button.textContent = prev;
  }, 1800);
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

async function mountReportViewer(): Promise<void> {
  const statusEl = document.getElementById('viewer-status');
  const toolbarEl = document.getElementById('rv-toolbar');
  const titleEl = document.getElementById('rv-title');
  const versionSelect = document.getElementById('rv-version-select') as HTMLSelectElement | null;
  const copyAiBtn = document.getElementById('rv-copy-ai') as HTMLButtonElement | null;
  const printBtn = document.getElementById('rv-print') as HTMLButtonElement | null;
  const downloadHtmlBtn = document.getElementById('rv-download-html') as HTMLButtonElement | null;
  const copyMdBtn = document.getElementById('rv-copy-md') as HTMLButtonElement | null;
  const frameEl = document.getElementById('viewer-frame') as HTMLIFrameElement | null;
  if (!statusEl || !frameEl) return;

  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId')?.trim();
  const versionParam = params.get('version');
  const requestedVersion = versionParam ? Number(versionParam) : undefined;
  const themeParam = params.get('theme');

  if (!sessionId) {
    statusEl.textContent = '缺少会话标识，请从 Walkthrough Lens 侧栏打开报告。';
    return;
  }

  let db: Awaited<ReturnType<typeof openWalkthroughDB>> | undefined;
  try {
    db = await openWalkthroughDB();
    const storage = createStorage(db);
    const [session, items, documents, records, events, settings] = await Promise.all([
      getSession(storage, sessionId),
      listItemsBySession(storage, sessionId),
      listDocumentsBySession(storage, sessionId),
      listScreenshotsBySession(storage, sessionId),
      listEventsBySession(storage, sessionId),
      getSettings().catch(() => undefined),
    ]);

    if (!session) {
      statusEl.textContent = '未找到该录屏会话，可能已被清理。';
      return;
    }

    const doc = documents[0];
    const screenshots = await prepareReportScreenshots(records, {
      format: 'webp',
      includeDataUrl: true,
    });
    const sessionMeta = buildReportSessionMeta({ session });
    const overrideTheme = themeParam === 'dark' || themeParam === 'light' ? themeParam : undefined;
    let currentTheme: 'light' | 'dark' =
      overrideTheme ??
      (settings?.theme === 'dark' ||
        (settings?.theme === 'system' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches)
        ? 'dark'
        : 'light');

    subscribeExtensionTheme(
      (resolved) => {
        currentTheme = resolved;
        const innerRoot = frameEl.contentDocument?.documentElement;
        if (innerRoot) innerRoot.dataset.theme = resolved;
      },
      overrideTheme ? { overrideTheme } : undefined,
    );

    let currentReport: ReportDocument;
    let currentAiHandoff = '';
    let currentMarkdown = '';
    let currentStandaloneHtml = '';
    let runtimeCleanup: (() => void) | undefined;

    const resolveVersionReport = (versionNum: number | undefined): ReportDocument => {
      const chosen =
        versionNum && Number.isFinite(versionNum)
          ? doc?.versions.find((entry) => entry.version === versionNum)
          : undefined;
      const effectiveDoc =
        chosen && doc
          ? { ...doc, markdown: chosen.markdown, reportJson: chosen.reportJson }
          : doc;
      return (
        (chosen ? parseReportDocument(chosen.reportJson) : undefined) ??
        resolveSessionReport({ session, document: effectiveDoc, items })
      );
    };

    const renderVersion = (versionNum: number | undefined) => {
      currentReport = resolveVersionReport(versionNum);
      currentAiHandoff = buildAiHandoffMarkdown({
        report: currentReport,
        session,
        screenshots,
        events,
        linkMode: 'clipboard',
      });
      currentMarkdown = reportToMarkdown(currentReport, screenshots, 'handoff');

      const iframeHtml = renderHtmlReport({
        report: currentReport,
        screenshots,
        sessionMeta,
        aiHandoffMarkdown: currentAiHandoff,
        initialTheme: currentTheme,
        hideTopbar: false,
        includeScript: false,
      });

      currentStandaloneHtml = renderHtmlReport({
        report: currentReport,
        screenshots,
        sessionMeta,
        aiHandoffMarkdown: currentAiHandoff,
        initialTheme: currentTheme,
        hideTopbar: false,
        includeScript: true,
      });

      document.title = `${currentReport.title} - Walkthrough Lens`;
      if (titleEl) titleEl.textContent = currentReport.title;
      frameEl.srcdoc = iframeHtml;
    };

    let themeObserver: MutationObserver | undefined;
    frameEl.addEventListener('load', () => {
      runtimeCleanup?.();
      themeObserver?.disconnect();
      const innerDoc = frameEl.contentDocument;
      if (innerDoc) {
        runtimeCleanup = attachReportRuntime(innerDoc);
        const syncOuterTheme = () => {
          const innerTheme = innerDoc.documentElement.dataset.theme;
          if (innerTheme === 'dark' || innerTheme === 'light') {
            currentTheme = innerTheme;
            document.documentElement.dataset.theme = innerTheme;
          }
        };
        syncOuterTheme();
        themeObserver = new MutationObserver(syncOuterTheme);
        themeObserver.observe(innerDoc.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme'],
        });
      }
    });

    if (versionSelect && doc && doc.versions.length > 1) {
      versionSelect.innerHTML = '';
      const sorted = [...doc.versions].sort((a, b) => b.version - a.version);
      for (const entry of sorted) {
        const opt = document.createElement('option');
        opt.value = String(entry.version);
        opt.textContent = `v${entry.version}${entry.version === doc.currentVersion ? '（当前）' : ''}`;
        versionSelect.appendChild(opt);
      }
      const initialVer =
        requestedVersion && doc.versions.some((v) => v.version === requestedVersion)
          ? requestedVersion
          : doc.currentVersion;
      versionSelect.value = String(initialVer);
      versionSelect.hidden = false;
      versionSelect.addEventListener('change', () => {
        const nextVer = Number(versionSelect.value);
        renderVersion(Number.isFinite(nextVer) ? nextVer : undefined);
      });
    }

    copyAiBtn?.addEventListener('click', () => {
      void copyClipboard(currentAiHandoff).then((ok) => {
        flashButtonLabel(copyAiBtn, ok ? '已复制给 AI' : '复制失败');
      });
    });

    printBtn?.addEventListener('click', () => {
      frameEl.contentWindow?.focus();
      frameEl.contentWindow?.print();
    });

    downloadHtmlBtn?.addEventListener('click', () => {
      const safeName = (currentReport?.title || 'walkthrough-report')
        .replace(/[\\/:*?"<>|]+/g, '_')
        .slice(0, 60);
      downloadBlob(
        new Blob([currentStandaloneHtml], { type: 'text/html;charset=utf-8' }),
        `${safeName}.html`,
      );
      flashButtonLabel(downloadHtmlBtn, '已开始下载');
    });

    copyMdBtn?.addEventListener('click', () => {
      void copyClipboard(currentMarkdown).then((ok) => {
        flashButtonLabel(copyMdBtn, ok ? '已复制 Markdown' : '复制失败');
      });
    });

    renderVersion(requestedVersion);
    if (toolbarEl) toolbarEl.hidden = false;
    frameEl.hidden = false;
    statusEl.hidden = true;
  } catch (error) {
    statusEl.textContent =
      error instanceof Error ? `报告加载失败：${error.message}` : '报告加载失败，请重试。';
  } finally {
    db?.close();
  }
}

void mountReportViewer();

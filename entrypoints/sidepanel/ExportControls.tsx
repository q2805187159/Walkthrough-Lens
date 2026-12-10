import { Activity, Bot, Copy, Download, ExternalLink, FileArchive } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { buildRedactedDiagnosticBundle } from '../../src/background/agentTelemetry';
import { createMachineReadableData, createSessionArchive } from '../../src/export/archive';
import { createStandaloneHtml, resolveDocumentVersion } from '../../src/export/htmlReport';
import { describeScreenshots, prepareReportScreenshots } from '../../src/export/images';
import {
  scanSensitiveText,
  type SensitiveCategory,
  type SensitiveFinding,
} from '../../src/export/securityScan';
import type { SessionExportData } from '../../src/export/types';
import { resolveSessionReport } from '../../src/report/fromLegacy';
import { buildAiHandoffMarkdown } from '../../src/report/toAiHandoff';
import { reportToMarkdown } from '../../src/report/toMarkdown';
import {
  getSession,
  listAgentRunsBySession,
  listAgentTranscript,
  listChatMessagesBySession,
  listDocumentsBySession,
  listEventsBySession,
  listItemsBySession,
  listScreenshotsBySession,
  listSessionCheckpoints,
  listTranscriptsBySession,
  type Storage,
} from '../../src/storage/db';

export type ExportActionKind = 'fullscreen' | 'html' | 'archive' | 'clipboard' | 'ai-handoff' | 'trace';

interface PreparedExport {
  kind: Exclude<ExportActionKind, 'fullscreen'>;
  payload: string | Blob;
  fileName: string;
  findings: SensitiveFinding[];
}

export interface ExportControlsProps {
  sessionId: string;
  storage: Storage;
  selectedVersion?: number;
  disabled?: boolean;
  onStatus: (status: string) => void;
  onActionDone?: () => void;
  triggerAction?: { kind: ExportActionKind; seq: number };
}

const findingLabels: Record<SensitiveCategory, string> = {
  password: '可能包含明文密码',
  'bearer-token': '可能包含 Bearer Token',
  jwt: '可能包含 JWT',
  'provider-token': '可能包含服务商密钥/Token',
  'api-secret': '可能包含 API Key 或 Secret',
  'private-key': '可能包含 PEM 私钥',
  email: '可能包含邮箱地址',
  phone: '可能包含手机号',
  'id-card': '可能包含身份证号',
  'bank-card': '可能包含银行卡号',
};

function safeFilePart(value: string): string {
  const unsafeCharacters = new Set(['\\', '/', ':', '*', '?', '"', '<', '>', '|']);
  const safe = Array.from(value.normalize('NFKC'), (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return unsafeCharacters.has(character) || codePoint < 32 || codePoint === 127
      ? '-'
      : character;
  }).join('');
  return safe.trim().slice(0, 64) || 'walkthrough';
}

function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function openReportViewerTab(
  sessionId: string,
  options?: { version?: number; theme?: 'light' | 'dark' },
): void {
  const params = new URLSearchParams({ sessionId });
  if (options?.version !== undefined) params.set('version', String(options.version));
  if (options?.theme) params.set('theme', options.theme);
  const url = `${chrome.runtime.getURL('report-viewer.html')}?${params.toString()}`;
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    void chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

async function loadSessionExportData(
  storage: Storage,
  sessionId: string,
  images: 'files' | 'data' | 'none',
  selectedVersion?: number,
): Promise<SessionExportData> {
  const [session, events, transcripts, items, messages, documents, records] = await Promise.all([
    getSession(storage, sessionId),
    listEventsBySession(storage, sessionId),
    listTranscriptsBySession(storage, sessionId),
    listItemsBySession(storage, sessionId),
    listChatMessagesBySession(storage, sessionId),
    listDocumentsBySession(storage, sessionId),
    images === 'none' ? [] : listScreenshotsBySession(storage, sessionId),
  ]);
  if (!session) throw new Error('当前会话不存在，无法导出');
  const screenshots =
    images === 'none'
      ? []
      : await prepareReportScreenshots(records, {
          format: images === 'files' ? 'png' : 'webp',
          includeDataUrl: images === 'data',
        });
  return {
    session,
    events,
    transcripts,
    items,
    messages,
    document: resolveDocumentVersion(documents[0], selectedVersion),
    screenshots,
  };
}

function scanExportData(input: SessionExportData, artifact: string): string {
  return `${JSON.stringify(createMachineReadableData(input))}\n${artifact}`;
}

export function ExportControls({
  sessionId,
  storage,
  selectedVersion,
  disabled = false,
  onStatus,
  onActionDone,
  triggerAction,
}: ExportControlsProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<PreparedExport>();
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (pending && dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
    }
  }, [pending]);

  useEffect(() => {
    if (!triggerAction) return;
    void runAction(triggerAction.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerAction?.seq]);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (
        disabled ||
        event.repeat ||
        event.isComposing ||
        !event.ctrlKey ||
        !event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        event.key.toLowerCase() !== 'c'
      ) {
        return;
      }
      const workbench = controlsRef.current?.closest('[aria-label="工作台"]');
      if (!workbench?.contains(window.document.activeElement)) return;
      event.preventDefault();
      void runAction('clipboard');
    }
    window.document.addEventListener('keydown', handleShortcut);
    return () => window.document.removeEventListener('keydown', handleShortcut);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, busy, pending, disabled, selectedVersion]);

  async function executeDelivery(prepared: Pick<PreparedExport, 'kind' | 'payload' | 'fileName'>) {
    try {
      if (prepared.kind === 'clipboard' || prepared.kind === 'ai-handoff') {
        await navigator.clipboard.writeText(prepared.payload as string);
        onStatus(
          prepared.kind === 'ai-handoff'
            ? '已复制给 AI（Cursor / Claude / Codex）'
            : '精简 Markdown 已复制到剪贴板',
        );
      } else {
        const content =
          prepared.payload instanceof Blob
            ? prepared.payload
            : new Blob([prepared.payload], { type: 'text/plain;charset=utf-8' });
        downloadBlob(prepared.fileName, content);
        onStatus(`已开始下载 ${prepared.fileName}`);
      }
      dialogRef.current?.close();
      onActionDone?.();
    } catch {
      onStatus(
        prepared.kind === 'clipboard' || prepared.kind === 'ai-handoff'
          ? '无法写入剪贴板，请检查浏览器剪贴板权限'
          : '无法生成下载文件',
      );
    }
  }

  async function runAction(kind: ExportActionKind) {
    if (disabled || busy || pending) return;
    setBusy(true);
    try {
      if (kind === 'fullscreen') {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
        openReportViewerTab(sessionId, { version: selectedVersion, theme });
        onStatus('已在新标签页全屏打开报告');
        onActionDone?.();
        return;
      }

      if (kind === 'trace') {
        const [session, runs, checkpoints, transcript] = await Promise.all([
          getSession(storage, sessionId),
          listAgentRunsBySession(storage, sessionId),
          listSessionCheckpoints(storage, sessionId),
          listAgentTranscript(storage, sessionId),
        ]);
        if (!session) throw new Error('当前会话不存在，无法导出诊断轨迹');
        const traceJson = buildRedactedDiagnosticBundle({
          session,
          runs,
          checkpointsCount: checkpoints.length,
          transcriptMessageCount: transcript?.messages.length ?? 0,
        });
        const traceBlob = new Blob([traceJson], { type: 'application/json;charset=utf-8' });
        const traceFileName = `${safeFilePart(session.title)}-agent-trace.json`;
        await executeDelivery({ kind: 'trace', payload: traceBlob, fileName: traceFileName });
        return;
      }

      const imageMode = kind === 'archive' ? 'files' : kind === 'html' ? 'data' : 'none';
      const input = await loadSessionExportData(storage, sessionId, imageMode, selectedVersion);
      const report = resolveSessionReport(input);
      let payload: string | Blob;
      let fileName = '';
      let scanText: string;

      if (kind === 'ai-handoff') {
        const metadata = describeScreenshots(await listScreenshotsBySession(storage, sessionId));
        payload = buildAiHandoffMarkdown({
          report,
          session: input.session,
          screenshots: metadata,
          events: input.events,
          linkMode: 'clipboard',
        });
        scanText = payload;
      } else if (kind === 'clipboard') {
        const metadata = describeScreenshots(await listScreenshotsBySession(storage, sessionId));
        payload = reportToMarkdown(report, metadata, 'handoff');
        scanText = payload;
      } else if (kind === 'archive') {
        payload = await createSessionArchive({ ...input, report });
        scanText = scanExportData(input, reportToMarkdown(report, input.screenshots, 'files'));
        fileName = `${safeFilePart(report.title)}-交付包.zip`;
      } else {
        const html = createStandaloneHtml({ ...input, report });
        payload = new Blob([html], { type: 'text/html;charset=utf-8' });
        scanText = scanExportData(input, html);
        fileName = `${safeFilePart(report.title)}-报告.html`;
      }

      const findings = scanSensitiveText(scanText);
      // 零摩擦安全导出：未检出敏感信息直接交付；仅命中敏感模式时弹窗展示打码片段
      if (findings.length === 0) {
        await executeDelivery({ kind, payload, fileName });
        return;
      }

      setAttested(false);
      setPending({ kind, payload, fileName, findings });
      onStatus(`导出前扫描发现 ${findings.length} 类疑似敏感信息，请确认`);
    } catch (error) {
      onStatus(error instanceof Error ? `导出准备失败：${error.message}` : '导出准备失败');
    } finally {
      setBusy(false);
    }
  }

  function cancelPrivacyDialog() {
    onStatus('');
    dialogRef.current?.close();
  }

  return (
    <div ref={controlsRef} className="export-popover-list" aria-label="导出菜单">
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('ai-handoff')}
      >
        <Bot size={13} aria-hidden />
        <span>复制给 AI（Cursor / Claude / Codex）</span>
      </button>
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('fullscreen')}
      >
        <ExternalLink size={13} aria-hidden />
        <span>在新标签页全屏查看报告</span>
      </button>
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('html')}
      >
        <Download size={13} aria-hidden />
        <span>下载离线 HTML 报告</span>
      </button>
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('archive')}
      >
        <FileArchive size={13} aria-hidden />
        <span>下载交付包 (.zip)</span>
      </button>
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('clipboard')}
        title="Ctrl+Shift+C"
      >
        <Copy size={13} aria-hidden />
        <span>复制精简 Markdown</span>
      </button>
      <button
        type="button"
        className="export-popover-item"
        disabled={disabled || busy}
        onClick={() => void runAction('trace')}
      >
        <Activity size={13} aria-hidden />
        <span>导出 Agent 诊断轨迹 (.json)</span>
      </button>

      {typeof window !== 'undefined' &&
        createPortal(
          <dialog
            ref={dialogRef}
            aria-labelledby={`privacy-title-${sessionId}`}
            className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/50"
            onClick={(event) => {
              if (event.target === dialogRef.current) cancelPrivacyDialog();
            }}
            onCancel={() => {
              onStatus('');
            }}
            onClose={() => {
              setPending(undefined);
              setAttested(false);
            }}
          >
            <div className="space-y-4 p-5">
              <h2 id={`privacy-title-${sessionId}`} className="text-base font-semibold">
                导出前隐私检查
              </h2>
              <div className="space-y-2.5 text-sm text-[var(--text-secondary)]">
                <p className="text-[var(--danger-text)]">
                  扫描发现以下疑似敏感内容（已自动脱敏预览），请确认是否返回打码或继续导出：
                </p>
                <ul className="space-y-2">
                  {pending?.findings.map((finding) => (
                    <li
                      key={finding.category}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-0)] p-2.5 text-xs"
                    >
                      <div className="font-semibold text-[var(--text-primary)]">
                        {findingLabels[finding.category]}（{finding.count} 处）
                      </div>
                      {finding.samples.length > 0 && (
                        <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                          {finding.samples.map((sample, idx) => (
                            <li key={idx} className="break-all">
                              {sample}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-[var(--text-secondary)]">
                  自动扫描不会识别图片像素，请同时确认截图中不含未打码的密钥或隐私信息。
                </p>
              </div>
              <label className="flex items-start gap-2 text-sm leading-5">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={attested}
                  onChange={(event) => setAttested(event.target.checked)}
                />
                <span>我已核对上述敏感片段，确认仍需继续导出</span>
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={cancelPrivacyDialog}
                >
                  返回打码
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!attested}
                  onClick={() => {
                    if (pending && attested) void executeDelivery(pending);
                  }}
                >
                  {pending?.kind === 'clipboard' || pending?.kind === 'ai-handoff'
                    ? '确认继续复制'
                    : '确认继续导出'}
                </button>
              </div>
            </div>
          </dialog>,
          window.document.body,
        )}
    </div>
  );
}

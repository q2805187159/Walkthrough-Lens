import { CheckCircle2, Film, Pencil, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { WalkthroughSession } from '../../../src/types/schema';
import { formatTimelineTime } from '../workbenchTimeline';

export type HistoryFilter = 'all' | 'reported' | 'pending';

export interface StorageEstimateSummary {
  usage: number;
  quota: number;
}

export function nextRenameStateOnKey(key: string, currentEditingId: string | undefined): string | undefined {
  return key === 'Escape' ? undefined : currentEditingId;
}

export function formatSessionCreatedAt(startedAt: number, now = Date.now()): string {
  const date = new Date(startedAt);
  const current = new Date(now);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return `今天 ${hh}:${mm}`;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}/${day} ${hh}:${mm}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function filterHistorySessions(
  sessions: ReadonlyArray<WalkthroughSession>,
  processedSessionIds: ReadonlySet<string> | undefined,
  filter: HistoryFilter,
  query: string,
): WalkthroughSession[] {
  const needle = query.trim().toLocaleLowerCase();
  return sessions.filter((session) => {
    const hasReport = processedSessionIds?.has(session.id) ?? false;
    if (filter === 'reported' && !hasReport) return false;
    if (filter === 'pending' && hasReport) return false;
    if (!needle) return true;
    return [
      session.title,
      session.pageContext.title,
      session.pageContext.url,
      textMode(session),
      new Date(session.startedAt).toLocaleString(),
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(needle);
  });
}

export function SessionHistory({
  sessions,
  activeSessionId,
  processedSessionIds,
  frameCounts,
  hasConfiguredModel = true,
  storageEstimate,
  onOpen,
  onRename,
  onDelete,
}: {
  sessions: WalkthroughSession[];
  activeSessionId?: string;
  processedSessionIds?: ReadonlySet<string>;
  frameCounts?: Readonly<Record<string, number>>;
  hasConfiguredModel?: boolean;
  storageEstimate?: StorageEstimateSummary;
  onOpen: (sessionId: string) => void;
  onRename: (session: WalkthroughSession, title: string) => void;
  onDelete: (session: WalkthroughSession) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [editingId, setEditingId] = useState<string>();
  const [title, setTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();

  const reportedCount = sessions.filter((session) => processedSessionIds?.has(session.id)).length;
  const pendingCount = sessions.length - reportedCount;
  const visibleSessions = filterHistorySessions(sessions, processedSessionIds, filter, query);

  const storagePercent =
    storageEstimate && storageEstimate.quota > 0
      ? Math.min(100, Math.round((storageEstimate.usage / storageEstimate.quota) * 100))
      : undefined;

  return (
    <section className="space-y-2.5" aria-label="历史会话">
      {sessions.length > 0 && (
        <>
          <label className="sr-only" htmlFor="session-search">
            搜索会话
          </label>
          <input
            id="session-search"
            type="search"
            className="input input-sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索会话标题、网页地址或录制模式"
          />
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按报告状态筛选">
            {(
              [
                ['all', `全部 (${sessions.length})`],
                ['reported', `已生成 (${reportedCount})`],
                ['pending', `待生成 (${pendingCount})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  filter === id
                    ? 'bg-[var(--brand)] text-white'
                    : 'border border-[var(--border-subtle)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                }`}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}

      {storageEstimate && storageEstimate.quota > 0 && (
        <div
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-1)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]"
          aria-label="本地存储容量"
        >
          <div className="flex items-center justify-between gap-2">
            <span>本地存储占用</span>
            <span className="font-mono text-[var(--text-muted)]">
              {formatBytes(storageEstimate.usage)} / {formatBytes(storageEstimate.quota)}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${Math.max(2, storagePercent ?? 0)}%`,
                background: (storagePercent ?? 0) > 80 ? 'var(--warning)' : 'var(--brand)',
              }}
            />
          </div>
        </div>
      )}

      {sessions.length === 0 && (
        <div
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-1)] p-4 text-xs"
          aria-label="新手引导"
        >
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Sparkles size={15} style={{ color: 'var(--brand)' }} aria-hidden />
            <span>3 步开启你的第一次录屏走查</span>
          </div>
          <ol className="space-y-2.5 text-[var(--text-secondary)]">
            <li className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-subtle)] text-[10px] font-bold text-[var(--accent-text)]">
                1
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                {hasConfiguredModel ? (
                  <p className="flex items-center gap-1 font-medium text-[var(--success-text)]">
                    <CheckCircle2 size={13} aria-hidden />
                    AI 模型连接已就绪
                  </p>
                ) : (
                  <>
                    <p className="text-[var(--text-primary)]">尚未配置 AI 模型连接</p>
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => void chrome.runtime.openOptionsPage()}
                    >
                      去配置模型
                    </button>
                  </>
                )}
              </div>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-subtle)] text-[10px] font-bold text-[var(--accent-text)]">
                2
              </span>
              <p className="leading-relaxed">
                点击浏览器右上角 <strong className="text-[var(--text-primary)]">Walkthrough Lens</strong> 图标即可开始录制（或按 <kbd>Alt+Shift+R</kbd>）。
              </p>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-subtle)] text-[10px] font-bold text-[var(--accent-text)]">
                3
              </span>
              <p className="leading-relaxed">
                边操作边口述问题，结束录制后在此一键生成人机双可读可视化报告。
              </p>
            </li>
          </ol>
        </div>
      )}

      {sessions.length > 0 && visibleSessions.length === 0 && (
        <p className="py-4 text-center text-xs text-[var(--text-muted)]">
          没有符合当前筛选或搜索条件的录屏会话。
        </p>
      )}

      <ul className="space-y-2">
        {visibleSessions.map((session) => {
          const hasReport = processedSessionIds?.has(session.id) ?? false;
          const modeShort = session.mode === 'tab' ? '标签页' : '桌面';
          const status =
            session.status === 'cancelled'
              ? '已取消'
              : hasReport
                ? '已生成报告'
                : '待生成';
          const frameCount = frameCounts?.[session.id];
          return (
            <li
              key={session.id}
              className={`space-y-2 rounded-xl border bg-[var(--surface-1)] p-3 shadow-xs transition-colors ${
                session.id === activeSessionId
                  ? 'border-[var(--brand)]'
                  : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              {editingId === session.id ? (
                <form
                  className="flex flex-wrap items-center gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!title.trim()) return;
                    onRename(session, title.trim());
                    setEditingId(undefined);
                  }}
                >
                  <label className="sr-only" htmlFor={`session-title-${session.id}`}>
                    会话标题
                  </label>
                  <input
                    id={`session-title-${session.id}`}
                    autoFocus
                    className="input input-sm flex-1"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setEditingId(nextRenameStateOnKey(event.key, editingId));
                      }
                    }}
                    maxLength={200}
                    required
                  />
                  <button className="btn btn-primary btn-xs" type="submit" disabled={!title.trim()}>
                    保存
                  </button>
                  <button
                    className="btn btn-secondary btn-xs"
                    type="button"
                    onClick={() => setEditingId(undefined)}
                  >
                    取消
                  </button>
                </form>
              ) : (
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => onOpen(session.id)}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 break-words text-sm font-semibold text-[var(--text-primary)]">
                        {session.title || '未命名会话'}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">
                      {session.pageContext.title && session.pageContext.title !== session.title
                        ? `${session.pageContext.title} · `
                        : ''}
                      {session.pageContext.url}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-xs"
                    aria-label="重命名会话"
                    title="重命名会话"
                    onClick={() => {
                      setEditingId(session.id);
                      setTitle(session.title);
                    }}
                  >
                    <Pencil size={13} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-xs text-[var(--danger-text)]"
                    aria-label="删除会话"
                    title="删除会话"
                    onClick={() => setConfirmDeleteId(session.id)}
                  >
                    <Trash2 size={13} aria-hidden />
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <span className={hasReport ? 'badge badge-success' : 'badge badge-neutral'}>
                  {status}
                </span>
                <span className="text-[var(--text-muted)]">
                  {formatSessionCreatedAt(session.startedAt)}
                </span>
                <span aria-hidden>·</span>
                <time className="font-mono text-[var(--text-muted)]">
                  {formatTimelineTime(session.durationMs)}
                </time>
                <span aria-hidden>·</span>
                <span>{modeShort}</span>
                {typeof frameCount === 'number' && (
                  <>
                    <span aria-hidden>·</span>
                    <span className="inline-flex items-center gap-0.5">
                      <Film size={11} aria-hidden />
                      {frameCount} 帧
                    </span>
                  </>
                )}
              </div>
              {confirmDeleteId === session.id && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--danger-bg)] p-2 text-xs text-[var(--danger-text)]">
                  <p className="min-w-0 flex-1">删除此会话及其录屏与报告？</p>
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    onClick={() => {
                      onDelete(session);
                      setConfirmDeleteId(undefined);
                    }}
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => setConfirmDeleteId(undefined)}
                  >
                    取消
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function textMode(session: WalkthroughSession) {
  return session.mode === 'tab' ? '标签页录制' : '桌面录制';
}

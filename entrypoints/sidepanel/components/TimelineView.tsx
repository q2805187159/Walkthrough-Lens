import { Check, Pencil, Search, X } from 'lucide-react';
import { useState } from 'react';
import type { CapturedEvent } from '../../../src/types/schema';
import type { SessionArtifacts } from '../hooks/useWorkbenchSession';
import { buildTimelineEntries, formatTimelineTime } from '../workbenchTimeline';

const eventLabels: Record<CapturedEvent['kind'], string> = {
  click: '点击',
  input: '输入',
  navigation: '导航',
  manual_mark: '手动打点',
  annotation_draw: '标注',
  console_error: '控制台错误',
  network_error: '网络失败',
};

type TimelineFilter = 'all' | 'transcript' | 'page' | 'error';

function describeEventText(event: CapturedEvent): string {
  const parts: string[] = [eventLabels[event.kind]];
  if (event.target?.textSnippet) parts.push(event.target.textSnippet);
  if (event.value) parts.push(event.value);
  if (event.errorDetail?.message) parts.push(event.errorDetail.message);
  return parts.join(' · ');
}

export function TimelineView({
  artifacts,
  session,
  clock,
  onSeek,
  onUpdateTranscript,
}: {
  artifacts: SessionArtifacts;
  session?: Parameters<typeof buildTimelineEntries>[2];
  clock: Parameters<typeof buildTimelineEntries>[3];
  onSeek: (timestampMs: number) => void;
  onUpdateTranscript?: (segmentId: string, text: string) => Promise<void> | void;
}) {
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string>();
  const [draftText, setDraftText] = useState('');
  const [savingId, setSavingId] = useState<string>();

  const allEntries = buildTimelineEntries(artifacts.events, artifacts.transcripts, session, clock);

  let transcriptCount = 0;
  let pageCount = 0;
  let errorCount = 0;
  for (const entry of allEntries) {
    if (entry.kind === 'transcript') {
      transcriptCount += 1;
    } else if (entry.value.kind === 'console_error' || entry.value.kind === 'network_error') {
      errorCount += 1;
    } else {
      pageCount += 1;
    }
  }

  const needle = query.trim().toLocaleLowerCase();
  const entries = allEntries.filter((entry) => {
    const isError =
      entry.kind === 'event' &&
      (entry.value.kind === 'console_error' || entry.value.kind === 'network_error');
    if (filter === 'transcript' && entry.kind !== 'transcript') return false;
    if (filter === 'error' && !isError) return false;
    if (filter === 'page' && (entry.kind !== 'event' || isError)) return false;

    if (!needle) return true;
    const haystack =
      entry.kind === 'transcript'
        ? entry.value.text
        : [
            describeEventText(entry.value),
            entry.value.target?.playwrightLocator,
            entry.value.target?.cssSelector,
            entry.value.errorDetail?.requestUrl,
            entry.value.sourceHint?.filePath,
          ]
            .filter(Boolean)
            .join(' ');
    return haystack.toLocaleLowerCase().includes(needle);
  });

  async function commitEdit(segmentId: string) {
    const trimmed = draftText.trim();
    if (!trimmed || !onUpdateTranscript) {
      setEditingId(undefined);
      return;
    }
    setSavingId(segmentId);
    try {
      await onUpdateTranscript(segmentId, trimmed);
      setEditingId(undefined);
    } finally {
      setSavingId(undefined);
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="relative">
        <Search
          size={13}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--text-muted)]"
        />
        <input
          type="search"
          aria-label="搜索时间轴线索"
          className="input input-sm pl-7"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索语音转写、网址、点击控件或报错…"
        />
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="时间轴分类筛选">
        {(
          [
            ['all', `全部 (${allEntries.length})`],
            ['transcript', `语音转写 (${transcriptCount})`],
            ['page', `网页操作 (${pageCount})`],
            ['error', `异常报错 (${errorCount})`],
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

      <ol className="space-y-1.5" aria-label="会话时间轴">
        {entries.map((entry) => {
          const event = entry.kind === 'event' ? entry.value : undefined;
          const source = event?.sourceHint;
          const error = event?.errorDetail;
          const isEditing = entry.kind === 'transcript' && editingId === entry.value.id;
          const isError = event?.kind === 'console_error' || event?.kind === 'network_error';
          const text =
            entry.kind === 'transcript' ? entry.value.text : describeEventText(entry.value);

          return (
            <li
              key={entry.value.id}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-1)] px-2.5 py-2 text-xs"
            >
              {isEditing ? (
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    void commitEdit(entry.value.id);
                  }}
                >
                  <input
                    aria-label="编辑转写文案"
                    autoFocus
                    className="input input-sm min-w-0 flex-1"
                    value={draftText}
                    disabled={savingId === entry.value.id}
                    onChange={(ev) => setDraftText(ev.target.value)}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Escape') {
                        ev.preventDefault();
                        setEditingId(undefined);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-icon btn-xs"
                    aria-label="保存转写"
                    disabled={savingId === entry.value.id || !draftText.trim()}
                  >
                    <Check size={12} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-icon btn-xs"
                    aria-label="取消编辑"
                    onClick={() => setEditingId(undefined)}
                  >
                    <X size={12} aria-hidden />
                  </button>
                </form>
              ) : (
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-start gap-2 break-words text-left hover:underline"
                    onClick={() => onSeek(entry.timeMs)}
                  >
                    <time
                      className="shrink-0 font-mono text-[11px] font-semibold"
                      style={{ color: isError ? 'var(--danger-text)' : 'var(--accent-text)' }}
                    >
                      {formatTimelineTime(entry.timeMs)}
                    </time>
                    <span
                      className="min-w-0 break-words leading-5"
                      style={{ color: isError ? 'var(--danger-text)' : 'var(--text-primary)' }}
                    >
                      {text}
                    </span>
                  </button>
                  {entry.kind === 'transcript' && onUpdateTranscript && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-xs shrink-0"
                      aria-label="编辑转写错字"
                      title="行内修正转写错字"
                      onClick={() => {
                        setEditingId(entry.value.id);
                        setDraftText(entry.value.text);
                      }}
                    >
                      <Pencil size={12} aria-hidden />
                    </button>
                  )}
                </div>
              )}

              {(event?.target?.playwrightLocator ||
                event?.target?.cssSelector ||
                source ||
                error?.requestUrl ||
                error?.stack) && (
                <details className="mt-1.5 space-y-1 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] text-[var(--text-secondary)]">
                  <summary className="cursor-pointer font-medium">证据详情</summary>
                  {event?.target?.playwrightLocator && (
                    <p className="break-all">
                      定位器 <code>{event.target.playwrightLocator}</code>
                    </p>
                  )}
                  {event?.target?.cssSelector && !event.target.playwrightLocator && (
                    <p className="break-all">
                      选择器 <code>{event.target.cssSelector}</code>
                    </p>
                  )}
                  {source && (
                    <p className="break-all">
                      源码{' '}
                      <code>
                        {[source.filePath, source.line].filter(Boolean).join(':') ||
                          source.componentStack.join(' → ')}
                      </code>
                    </p>
                  )}
                  {error?.requestUrl && (
                    <p className="break-all">
                      请求 <code>{error.requestUrl}</code>
                      {error.httpStatus ? ` · HTTP ${error.httpStatus}` : ''}
                    </p>
                  )}
                  {error?.stack && (
                    <pre className="overflow-auto rounded bg-[var(--surface-2)] p-1.5 text-[10.5px]">
                      {error.stack}
                    </pre>
                  )}
                </details>
              )}
            </li>
          );
        })}
        {entries.length === 0 && (
          <li className="rounded-lg border border-dashed border-[var(--border-strong)] py-4 text-center text-xs text-[var(--text-muted)]">
            没有符合当前条件的线索
          </li>
        )}
      </ol>
    </div>
  );
}

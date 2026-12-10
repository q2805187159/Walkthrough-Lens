import { ArrowLeft, Download, Film, Settings } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Storage } from '../../../src/storage/db';
import { ExportControls, type ExportActionKind } from '../ExportControls';
import type { View } from '../workbenchTypes';

const TABS: Array<{ id: View; label: string }> = [
  { id: 'chat', label: 'Agent 对话' },
  { id: 'report', label: '报告预览' },
];

export interface WorkbenchHeaderProps {
  sessionId: string;
  title?: string;
  onBack?: () => void;
  onRename?: (title: string) => void;
  view: View;
  documentVersion?: number;
  selectedVersion?: number;
  hasReport?: boolean;
  agentRunning: boolean;
  hasNewReport: boolean;
  rawDrawerOpen: boolean;
  storage?: Storage;
  exportTrigger?: { kind: ExportActionKind; seq: number };
  onToggleRawDrawer: () => void;
  onView: (view: View) => void;
  onStatus: (value: string) => void;
  onOpenFullscreen?: () => void;
}

export function WorkbenchHeader(props: WorkbenchHeaderProps) {
  const { view, onView } = props;
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [focused, setFocused] = useState<View>(view);
  const [insideTabs, setInsideTabs] = useState(false);
  const tabRefs = useRef<Partial<Record<View, HTMLButtonElement>>>({});
  const exportDetailsRef = useRef<HTMLDetailsElement>(null);
  const fallback = '未命名会话';

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const details = exportDetailsRef.current;
      if (!details?.open) return;
      if (event.target instanceof Node && !details.contains(event.target)) {
        details.open = false;
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const details = exportDetailsRef.current;
      if (event.key === 'Escape' && details?.open) {
        details.open = false;
      }
    };
    window.document.addEventListener('pointerdown', onPointerDown);
    window.document.addEventListener('keydown', onKeyDown);
    return () => {
      window.document.removeEventListener('pointerdown', onPointerDown);
      window.document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  function moveTab(event: KeyboardEvent<HTMLElement>) {
    const current = TABS.findIndex(({ id }) => id === focused);
    const len = TABS.length;
    const order: Record<string, number> = {
      Home: 0,
      End: len - 1,
      ArrowRight: (current + 1) % len,
      ArrowLeft: (current + len - 1) % len,
    };
    const nextIndex = order[event.key];
    if (nextIndex === undefined) return;
    event.preventDefault();
    const next = TABS[nextIndex];
    if (next) tabRefs.current[next.id]?.focus();
  }

  function commitTitle() {
    if (titleDraft.trim()) props.onRename?.(titleDraft.trim());
    setEditing(false);
  }

  return (
    <header className="workbench-header">
      <div className="workbench-topbar">
        {props.onBack && (
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm workbench-header-icon"
            aria-label="返回历史列表"
            title="返回历史列表"
            onClick={props.onBack}
          >
            <ArrowLeft size={16} aria-hidden />
          </button>
        )}
        {editing ? (
          <form
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              commitTitle();
            }}
          >
            <input
              aria-label="会话标题"
              autoFocus
              className="input input-sm w-full"
              value={titleDraft}
              maxLength={200}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={() => commitTitle()}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setEditing(false);
              }}
            />
          </form>
        ) : props.onRename ? (
          <button
            type="button"
            className="workbench-title"
            title="点击重命名会话"
            onClick={() => {
              setTitleDraft(props.title ?? '');
              setEditing(true);
            }}
          >
            {props.title || fallback}
          </button>
        ) : (
          <h3 className="workbench-title" title={props.title || fallback}>
            {props.title || fallback}
          </h3>
        )}

        <div className="workbench-topbar-actions">
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm workbench-header-icon${props.rawDrawerOpen ? ' is-active' : ''}`}
            aria-label="查看原始录屏与素材"
            title="查看原始录屏、逐字稿与截图打码"
            aria-pressed={props.rawDrawerOpen}
            onClick={props.onToggleRawDrawer}
          >
            <Film size={16} aria-hidden />
          </button>

          {props.storage && (
            <details ref={exportDetailsRef} className="relative shrink-0">
              <summary
                aria-label="导出"
                aria-disabled={props.hasReport === false}
                title={props.hasReport === false ? '生成报告后可导出' : '查看或导出报告'}
                className={`btn btn-ghost btn-icon btn-sm workbench-header-icon list-none ${
                  props.hasReport === false ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'
                }`}
                onClick={(event) => {
                  if (props.hasReport === false) {
                    event.preventDefault();
                    props.onStatus('生成报告后可导出');
                  }
                }}
              >
                <Download size={16} aria-hidden />
              </summary>
              <div className="workbench-header-menu">
                <ExportControls
                  sessionId={props.sessionId}
                  storage={props.storage}
                  selectedVersion={props.selectedVersion}
                  disabled={props.hasReport === false}
                  onStatus={props.onStatus}
                  triggerAction={props.exportTrigger}
                  onActionDone={() => {
                    if (exportDetailsRef.current) exportDetailsRef.current.open = false;
                  }}
                />
              </div>
            </details>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm workbench-header-icon"
            aria-label="打开设置"
            title="打开设置"
            onClick={() => void chrome.runtime.openOptionsPage()}
          >
            <Settings size={16} aria-hidden />
          </button>
        </div>
      </div>

      <div className="workbench-nav-wrap">
        <div
          className="workbench-segments"
          role="tablist"
          aria-label="工作台视图"
          onKeyDown={moveTab}
          onFocus={() => setInsideTabs(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setInsideTabs(false);
          }}
        >
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              id={`workbench-tab-${props.sessionId}-${id}`}
              type="button"
              role="tab"
              aria-label={label}
              aria-selected={view === id}
              aria-controls={`workbench-panel-${props.sessionId}`}
              tabIndex={(insideTabs ? focused : view) === id ? 0 : -1}
              ref={(node) => {
                if (node) tabRefs.current[id] = node;
              }}
              className="workbench-segment"
              onFocus={() => setFocused(id)}
              onClick={() => onView(id)}
            >
              {id === 'chat' && props.agentRunning && (
                <span className="workbench-running-dot" aria-hidden />
              )}
              <span>{label}</span>
              {id === 'report' && props.hasNewReport && (
                <span className="workbench-new-report-dot" aria-label="有新报告" />
              )}
              {id === 'report' && props.documentVersion && (
                <span className="workbench-segment-badge" aria-hidden>
                  v{props.documentVersion}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

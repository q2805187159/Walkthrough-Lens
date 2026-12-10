import {
  Blocks,
  Camera,
  CheckCircle2,
  CircleSlash,
  FileSearch,
  LayoutTemplate,
  PencilLine,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useRef } from 'react';
import { humanizeToolAction, type ToolIconName } from '../../../src/shared/humanizeToolUi';
import type { ResultView, ToolEntry } from './agentTranscriptModel';

function ActionIcon({ icon, size = 13 }: { icon: ToolIconName; size?: number }) {
  switch (icon) {
    case 'FileSearch':
      return <FileSearch size={size} aria-hidden />;
    case 'LayoutTemplate':
      return <LayoutTemplate size={size} aria-hidden />;
    case 'Blocks':
      return <Blocks size={size} aria-hidden />;
    case 'PencilLine':
      return <PencilLine size={size} aria-hidden />;
    case 'Trash2':
      return <Trash2 size={size} aria-hidden />;
    case 'Camera':
      return <Camera size={size} aria-hidden />;
    default:
      return <Sparkles size={size} aria-hidden />;
  }
}

function formatStepDuration(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return undefined;
  if (durationMs < 1000) return '<1s';
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function ToolCallCard({
  tool,
  onJump,
}: {
  tool: ToolEntry;
  onJump?: (view: ResultView) => void;
}) {
  const preview = useRef<HTMLDialogElement>(null);
  const { pending, aborted, error, image, durationMs, name, args, jumpTab, jumpLabel } = tool;
  const status = pending ? 'running' : aborted ? 'aborted' : error ? 'error' : 'done';
  const action = humanizeToolAction(name, args, pending, error);
  const text = aborted ? `${action.label}已停止` : action.text;

  const dataUrl =
    image &&
    /^image\/(?:png|webp|jpeg)$/i.test(image.mimeType) &&
    /^[A-Za-z0-9+/=]+$/.test(image.data)
      ? `data:${image.mimeType};base64,${image.data}`
      : undefined;

  const duration = formatStepDuration(durationMs);

  return (
    <div
      data-testid="transcript-tool"
      aria-label={action.label}
      aria-busy={pending}
      className={`tool-card tool-card-${status}`}
    >
      <span className={`copilot-tool-icon copilot-tool-icon-${status}`} aria-hidden>
        {pending ? (
          <span className="copilot-tool-spinner" />
        ) : aborted ? (
          <CircleSlash size={13} />
        ) : error ? (
          <XCircle size={13} />
        ) : (
          <ActionIcon icon={action.icon} />
        )}
      </span>
      <div className="copilot-tool-details">
        <p className="tool-desc">{text}</p>
      </div>
      {(dataUrl || duration || (jumpTab && onJump) || status === 'done') && (
        <div className="copilot-tool-meta">
          {dataUrl && (
            <>
              <button
                type="button"
                className="copilot-tool-thumbnail"
                onClick={() => preview.current?.showModal()}
                aria-label="放大补抽画面"
              >
                <img src={dataUrl} alt="补抽高清画面" className="tool-thumb" />
              </button>
              <dialog ref={preview} className="copilot-tool-preview" aria-label="高清画面预览">
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-label="关闭画面预览"
                  onClick={() => preview.current?.close()}
                >
                  <X size={14} aria-hidden />
                </button>
                <img src={dataUrl} alt="补抽高清画面" />
              </dialog>
            </>
          )}
          <div className="copilot-tool-meta-row">
            {duration && <span className="copilot-tool-time">{duration}</span>}
            {status === 'done' && !jumpTab && (
              <CheckCircle2 size={12} className="copilot-tool-check" aria-hidden />
            )}
            {jumpTab && onJump && (
              <button
                type="button"
                className="btn btn-xs copilot-tool-jump"
                onClick={() => onJump(jumpTab)}
              >
                {jumpLabel ?? '预览报告'} →
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

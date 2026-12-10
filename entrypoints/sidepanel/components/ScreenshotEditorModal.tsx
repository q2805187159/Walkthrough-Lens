import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import {
  ArrowUpRight,
  CircleDot,
  EyeOff,
  Grid2X2,
  Pencil,
  Redo2,
  RotateCcw,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  ANNOTATION_COLORS,
  annotationPoint,
  createAnnotationHistory,
  drawAnnotation,
  type AnnotationColor,
  type AnnotationOp,
} from '../../../src/media/screenshotAnnotations';
import {
  saveScreenshotAnnotation,
  type ScreenshotRecord,
  type Storage,
} from '../../../src/storage/db';

interface Props {
  frame: ScreenshotRecord;
  storage: Storage;
  onClose: () => void;
  onSaved?: (frame: ScreenshotRecord) => void;
}

const TOOLS = [
  { name: 'mosaic', label: '马赛克', key: 'M', Icon: Grid2X2 },
  { name: 'redact_solid', label: '涂黑', key: 'B', Icon: EyeOff },
  { name: 'rect', label: '红框', key: 'R', Icon: Square },
  { name: 'arrow', label: '箭头', key: 'A', Icon: ArrowUpRight },
  { name: 'pen', label: '画笔', key: 'P', Icon: Pencil },
  { name: 'pin', label: '编号', key: 'N', Icon: CircleDot },
  { name: 'text', label: '文字', key: 'T', Icon: Type },
] as const;

const STROKE_WIDTHS = [
  { label: '细', value: 2 },
  { label: '中', value: 4 },
  { label: '粗', value: 6 },
] as const;

const MOSAIC_SIZES = [12, 20, 32] as const;

const control = 'btn btn-secondary btn-sm';

function encodeCanvasBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (value) => {
        if (value) resolve(value);
        else reject(new Error('截图编码失败'));
      },
      mimeType,
      quality,
    );
  });
}

async function renderScaledWebp(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
  quality: number,
): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(1, srcWidth, srcHeight));
  const targetW = Math.max(1, Math.round(srcWidth * scale));
  const targetH = Math.max(1, Math.round(srcHeight * scale));
  const canvas = window.document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化缩放画布');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, targetW, targetH);
  try {
    return await encodeCanvasBlob(canvas, 'image/webp', quality);
  } catch {
    return encodeCanvasBlob(canvas, 'image/png');
  }
}

export function ScreenshotEditorModal({ frame, storage, onClose, onSaved }: Props) {
  const titleId = useId();
  const helpId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const committed = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const bitmaps = useRef<{ original: ImageBitmap; legacy?: ImageBitmap } | undefined>(undefined);
  const draft = useRef<{ id: number; operation: AnnotationOp } | undefined>(undefined);
  const previewRequest = useRef<number | undefined>(undefined);
  const legacySource =
    frame.annotationBase ?? (frame.annotationOps?.length ? undefined : frame.annotated);
  const historyRef = useRef(createAnnotationHistory(frame.annotationOps ?? []));
  const useLegacy = useRef(Boolean(legacySource));
  const [hasLegacy, setHasLegacy] = useState(Boolean(legacySource));

  const [historyState, setHistoryState] = useState(() => ({
    count: (frame.annotationOps ?? []).length,
    canUndo: (frame.annotationOps ?? []).length > 0,
    canRedo: false,
  }));
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [tool, setTool] = useState<AnnotationOp['type']>('rect');
  const [color, setColor] = useState<AnnotationColor>('#EF4444');
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [mosaicSize, setMosaicSize] = useState<number>(12);
  const [pendingText, setPendingText] = useState<{ x: number; y: number; value: string }>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    const opened: ImageBitmap[] = [];
    async function readImage(blob: Blob) {
      const result = await createImageBitmap(blob);
      if (active) opened.push(result);
      else result.close();
      return result;
    }
    void (async () => {
      try {
        const original = await readImage(frame.original);
        const legacy = legacySource && (await readImage(legacySource));
        if (!active) return;
        bitmaps.current = { original, legacy };
        setDimensions({ width: original.width, height: original.height });
      } catch {
        if (active) setError('无法读取截图');
      }
    })();
    return () => {
      active = false;
      if (previewRequest.current !== undefined) cancelAnimationFrame(previewRequest.current);
      for (const image of opened) image.close();
    };
  }, [frame.original, legacySource]);

  function layerContexts() {
    const baseContext = committed.current?.getContext('2d', { willReadFrequently: true });
    const overlayContext = preview.current?.getContext('2d');
    return baseContext && overlayContext && { baseContext, overlayContext };
  }

  function renderCommitted() {
    const contexts = layerContexts();
    const sources = bitmaps.current;
    if (!contexts || !sources) return;
    const { baseContext, overlayContext } = contexts;
    const { width, height } = baseContext.canvas;
    const source = useLegacy.current ? sources.legacy ?? sources.original : sources.original;
    baseContext.clearRect(0, 0, width, height);
    overlayContext.clearRect(0, 0, width, height);
    baseContext.drawImage(source, 0, 0, width, height);
    for (const operation of historyRef.current.ops) {
      drawAnnotation(overlayContext, baseContext, operation, true);
    }
  }

  useLayoutEffect(renderCommitted, [dimensions]);

  function syncHistoryState(markDirty = true) {
    setHistoryState({
      count: historyRef.current.ops.length,
      canUndo: historyRef.current.canUndo,
      canRedo: historyRef.current.canRedo,
    });
    if (markDirty) {
      setDirty(true);
      setMessage('');
    }
  }

  function commitOperation(operation: AnnotationOp) {
    const contexts = layerContexts();
    if (!contexts) return;
    historyRef.current.push(operation);
    drawAnnotation(contexts.overlayContext, contexts.baseContext, operation, true);
    syncHistoryState(true);
  }

  function updateDraft(event: PointerEvent<HTMLCanvasElement>) {
    const current = draft.current;
    if (current?.id !== event.pointerId) return;
    const canvas = event.currentTarget;
    const point = annotationPoint(
      event.clientX,
      event.clientY,
      canvas.getBoundingClientRect(),
      canvas.width,
      canvas.height,
    );
    const operation = current.operation;
    if (operation.type === 'pen') {
      operation.points.push(point);
    } else if (
      operation.type === 'rect' ||
      operation.type === 'arrow' ||
      operation.type === 'mosaic' ||
      operation.type === 'redact_solid'
    ) {
      operation.width = point.x - operation.x;
      operation.height = point.y - operation.y;
    }
  }

  function schedulePreview() {
    if (previewRequest.current !== undefined) return;
    previewRequest.current = requestAnimationFrame(() => {
      previewRequest.current = undefined;
      const contexts = layerContexts();
      if (contexts && draft.current) {
        drawAnnotation(contexts.overlayContext, contexts.baseContext, draft.current.operation);
      }
    });
  }

  function startStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (busy || !dimensions || draft.current || event.button !== 0) return;
    const canvas = event.currentTarget;
    const point = annotationPoint(
      event.clientX,
      event.clientY,
      canvas.getBoundingClientRect(),
      canvas.width,
      canvas.height,
    );
    if (tool === 'pin') {
      const nextNumber =
        historyRef.current.ops.filter((op) => op.type === 'pin').length + 1;
      commitOperation({
        type: 'pin',
        x: point.x,
        y: point.y,
        number: nextNumber,
        color,
        styleVersion: 2,
      });
      return;
    }
    if (tool === 'text') {
      setPendingText({ x: point.x, y: point.y, value: '' });
      return;
    }
    const operation: AnnotationOp =
      tool === 'pen'
        ? { type: 'pen', points: [point], color, strokeWidth, styleVersion: 2 }
        : tool === 'mosaic'
          ? { type: 'mosaic', ...point, width: 0, height: 0, mosaicSize, styleVersion: 2 }
          : { type: tool, ...point, width: 0, height: 0, color, strokeWidth, styleVersion: 2 };
    draft.current = { id: event.pointerId, operation };
    canvas.setPointerCapture(event.pointerId);
    schedulePreview();
  }

  function finishStroke(event: PointerEvent<HTMLCanvasElement>, commit: boolean) {
    if (draft.current?.id !== event.pointerId) return;
    if (commit) updateDraft(event);
    const { operation } = draft.current;
    draft.current = undefined;
    const contexts = layerContexts();
    if (!contexts) return;
    const { overlayContext } = contexts;
    overlayContext.clearRect(0, 0, overlayContext.canvas.width, overlayContext.canvas.height);
    if (!commit) return;
    if (
      (operation.type === 'mosaic' || operation.type === 'redact_solid') &&
      (!operation.width || !operation.height)
    ) {
      return;
    }
    if (
      (operation.type === 'rect' || operation.type === 'arrow') &&
      operation.width === 0 &&
      operation.height === 0
    ) {
      return;
    }
    commitOperation(operation);
  }

  function undo() {
    if (!historyRef.current.canUndo) return;
    historyRef.current.undo();
    syncHistoryState(true);
    renderCommitted();
  }

  function redo() {
    if (!historyRef.current.canRedo) return;
    historyRef.current.redo();
    syncHistoryState(true);
    renderCommitted();
  }

  function restore() {
    historyRef.current.clear();
    useLegacy.current = false;
    setHasLegacy(false);
    syncHistoryState(true);
    renderCommitted();
  }

  function requestClose() {
    if (busy) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    dialog.current?.close();
  }

  async function save() {
    const canvas = committed.current;
    const sources = bitmaps.current;
    if (!canvas || !sources || !dirty || busy || draft.current) return;
    setBusy(true);
    setError('');
    try {
      const annotationOps = historyRef.current.ops;
      let updated: ScreenshotRecord;
      if (annotationOps.length > 0 || useLegacy.current) {
        const [annotated, compressed] = await Promise.all([
          encodeCanvasBlob(canvas, 'image/png'),
          renderScaledWebp(canvas, canvas.width, canvas.height, 1280, 0.82),
        ]);
        updated = await saveScreenshotAnnotation(storage, frame.sessionId, frame.id, {
          annotated,
          compressed,
          annotationOps,
          annotationBase: useLegacy.current ? legacySource : undefined,
        });
      } else {
        const [cleanWebp, compressed] = await Promise.all([
          renderScaledWebp(sources.original, sources.original.width, sources.original.height, 1600, 0.86),
          renderScaledWebp(sources.original, sources.original.width, sources.original.height, 1280, 0.82),
        ]);
        updated = await saveScreenshotAnnotation(storage, frame.sessionId, frame.id, null, {
          cleanWebp,
          compressed,
        });
      }
      onSaved?.(updated);
      setDirty(false);
      setConfirmDiscard(false);
      setMessage('标注已保存');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法保存标注');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={helpId}
      onCancel={(event) => {
        if (busy) {
          event.preventDefault();
          return;
        }
        if (dirty) {
          event.preventDefault();
          setConfirmDiscard(true);
        }
      }}
      onClose={onClose}
      onKeyDown={(event) => {
        if (busy || event.isDefaultPrevented()) return;
        const inInput =
          event.target instanceof HTMLElement &&
          Boolean(event.target.closest('input, textarea, select, [contenteditable]'));
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !inInput) {
          const lower = event.key.toLowerCase();
          if (lower === 'z' && !event.shiftKey) {
            event.preventDefault();
            undo();
            return;
          }
          if (lower === 'y' || (lower === 'z' && event.shiftKey)) {
            event.preventDefault();
            redo();
            return;
          }
        }
        if (event.ctrlKey || event.metaKey || event.altKey || inInput) return;
        const shortcuts: Record<string, AnnotationOp['type']> = {
          m: 'mosaic',
          b: 'redact_solid',
          r: 'rect',
          a: 'arrow',
          p: 'pen',
          n: 'pin',
          t: 'text',
        };
        const choice = shortcuts[event.key.toLowerCase()];
        if (choice && dimensions) {
          event.preventDefault();
          setTool(choice);
        }
      }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-5xl overflow-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-3 text-[var(--text-primary)] shadow-xl backdrop:bg-black/60 sm:p-4"
    >
      <header className="mb-2 flex items-center justify-between gap-2">
        <h1 id={titleId} className="text-base font-semibold">
          编辑截图
        </h1>
        <button
          type="button"
          className={control}
          disabled={busy}
          aria-label="关闭截图编辑器"
          onClick={requestClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <p id={helpId} className="mb-2.5 text-xs text-[var(--text-secondary)]">
        支持马赛克/涂黑隐私遮盖、红框/箭头/画笔/编号/文字标注，Ctrl+Z 撤销、Ctrl+Y 重做。
      </p>

      <div
        className="mb-2 flex flex-wrap gap-1.5"
        role="group"
        aria-label="截图标注工具"
      >
        {TOOLS.map(({ name, label, key, Icon }) => (
          <button
            type="button"
            key={name}
            className={`${control} whitespace-nowrap`}
            style={
              tool === name
                ? { background: 'var(--accent)', color: 'var(--text-inverse)', borderColor: 'transparent' }
                : undefined
            }
            aria-pressed={tool === name}
            title={`${label}（快捷键 ${key}）`}
            disabled={!dimensions || busy}
            onClick={() => setTool(name)}
          >
            <Icon size={13} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      <div className="mb-2.5 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1.5" role="group" aria-label="标注颜色">
          <span className="text-[var(--text-secondary)]">颜色</span>
          {ANNOTATION_COLORS.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              aria-label={`颜色 ${swatch.label}`}
              aria-pressed={color === swatch.value}
              onClick={() => setColor(swatch.value)}
              className="h-5 w-5 rounded-full border-2 transition-transform"
              style={{
                background: swatch.value,
                borderColor: color === swatch.value ? 'var(--text-primary)' : 'transparent',
                transform: color === swatch.value ? 'scale(1.12)' : undefined,
              }}
            />
          ))}
        </div>

        {tool === 'mosaic' ? (
          <div className="flex items-center gap-1" role="group" aria-label="马赛克强度">
            <span className="text-[var(--text-secondary)]">块大小</span>
            {MOSAIC_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={mosaicSize === size}
                className={`btn btn-xs ${mosaicSize === size ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setMosaicSize(size)}
              >
                {size}px
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-1" role="group" aria-label="线条粗细">
            <span className="text-[var(--text-secondary)]">粗细</span>
            {STROKE_WIDTHS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={strokeWidth === item.value}
                className={`btn btn-xs ${strokeWidth === item.value ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setStrokeWidth(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {pendingText && (
        <form
          className="mb-2.5 flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-0)] p-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            const text = pendingText.value.trim();
            if (text) {
              commitOperation({
                type: 'text',
                x: pendingText.x,
                y: pendingText.y,
                text,
                color,
                styleVersion: 2,
              });
            }
            setPendingText(undefined);
          }}
        >
          <input
            aria-label="标注文字内容"
            autoFocus
            className="input input-sm flex-1"
            placeholder="输入标注文字，按 Enter 放置…"
            value={pendingText.value}
            onChange={(ev) => setPendingText({ ...pendingText, value: ev.target.value })}
            onKeyDown={(ev) => {
              if (ev.key === 'Escape') {
                ev.preventDefault();
                setPendingText(undefined);
              }
            }}
          />
          <button type="submit" className="btn btn-primary btn-xs" disabled={!pendingText.value.trim()}>
            放置
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => setPendingText(undefined)}
          >
            取消
          </button>
        </form>
      )}

      {dimensions && (
        <div
          className="mx-auto grid max-w-full overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[#0f172a]"
          style={{
            width: `min(100%, ${dimensions.width}px, ${(52 * dimensions.width) / dimensions.height}dvh)`,
          }}
        >
          <canvas
            ref={committed}
            width={dimensions.width}
            height={dimensions.height}
            data-layer="committed"
            className="col-start-1 row-start-1 h-auto w-full"
            aria-hidden="true"
          />
          <canvas
            ref={preview}
            width={dimensions.width}
            height={dimensions.height}
            data-layer="preview"
            className="col-start-1 row-start-1 h-auto w-full touch-none cursor-crosshair"
            aria-label="截图标注画布"
            onPointerDown={startStroke}
            onPointerMove={(event) => {
              updateDraft(event);
              if (draft.current) schedulePreview();
            }}
            onPointerUp={(event) => finishStroke(event, true)}
            onPointerCancel={(event) => finishStroke(event, false)}
            onLostPointerCapture={(event) => finishStroke(event, false)}
          />
        </div>
      )}

      {confirmDiscard && (
        <div
          role="alert"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warning)] bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning-text)]"
        >
          <span>有未保存的标注修改，是否放弃？</span>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ background: 'var(--surface-1)' }}
              onClick={() => setConfirmDiscard(false)}
            >
              继续编辑
            </button>
            <button
              type="button"
              className="btn btn-danger btn-xs"
              onClick={() => {
                setDirty(false);
                setConfirmDiscard(false);
                dialog.current?.close();
              }}
            >
              放弃并关闭
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs text-[var(--danger-text)]">
          {error}
        </p>
      )}

      <footer className="mt-3 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className={control}
          disabled={!historyState.canUndo || busy}
          title="撤销（Ctrl+Z）"
          onClick={undo}
        >
          <Undo2 size={14} aria-hidden="true" />
          撤销
        </button>
        <button
          type="button"
          className={control}
          disabled={!historyState.canRedo || busy}
          title="重做（Ctrl+Y）"
          onClick={redo}
        >
          <Redo2 size={14} aria-hidden="true" />
          重做
        </button>
        <button
          type="button"
          className={control}
          disabled={!dimensions || (!historyState.count && !hasLegacy) || busy}
          onClick={restore}
        >
          <RotateCcw size={14} aria-hidden="true" />
          还原原图
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm ml-auto"
          disabled={!dirty || !dimensions || busy}
          onClick={() => void save()}
        >
          {busy ? '保存中…' : '保存标注'}
        </button>
      </footer>
      {message && (
        <p role="status" className="mt-2 text-xs text-[var(--success-text)]">
          {message}
        </p>
      )}
    </dialog>
  );
}

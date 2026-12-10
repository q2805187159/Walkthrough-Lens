import type { EventCollector } from './event-collector';

export interface CapsulePositionInput {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface CapsulePosition {
  left: number;
  top: number;
}

export type CapsuleShortcut = 'mute' | 'mark' | 'draw' | 'draw-rectangle' | 'pause' | 'finish';
export type CapsuleState = 'recording' | 'paused' | 'finished' | 'failed';
export const CAPSULE_POS_STORAGE_KEY = 'wl:capsule-pos';

export function dockEdgeForTop(top: number): 'top' | 'bottom' {
  return top < 36 ? 'top' : 'bottom';
}

export interface PositionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function saveCapsulePosition(
  storage: Pick<PositionStorageLike, 'setItem'> | undefined,
  position: CapsulePosition,
): void {
  if (!storage) return;
  try {
    storage.setItem(CAPSULE_POS_STORAGE_KEY, JSON.stringify({ x: position.left, y: position.top }));
  } catch {
    // Ignore storage failures in sandboxed contexts.
  }
}

export function loadCapsulePosition(
  storage: Pick<PositionStorageLike, 'getItem'> | undefined,
  bounds: Pick<CapsulePositionInput, 'width' | 'height' | 'viewportWidth' | 'viewportHeight'>,
): CapsulePosition | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(CAPSULE_POS_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const record = parsed as { x?: unknown; y?: unknown; left?: unknown; top?: unknown };
    const left = typeof record.x === 'number' ? record.x : typeof record.left === 'number' ? record.left : undefined;
    const top = typeof record.y === 'number' ? record.y : typeof record.top === 'number' ? record.top : undefined;
    if (left === undefined || top === undefined || !Number.isFinite(left) || !Number.isFinite(top)) return undefined;
    return clampPosition({ left, top, ...bounds });
  } catch {
    return undefined;
  }
}

export interface DrawingFadeController {
  scheduleFade(delayMs?: number): void;
  cancel(): void;
}

export function createDrawingFadeController(options: {
  setTimer(fn: () => void, ms: number): number;
  clearTimer(id: number): void;
  onFadeComplete(): void;
}): DrawingFadeController {
  let timerId: number | undefined;
  return {
    scheduleFade(delayMs = 2500) {
      if (timerId !== undefined) options.clearTimer(timerId);
      timerId = options.setTimer(() => {
        timerId = undefined;
        options.onFadeComplete();
      }, delayMs);
    },
    cancel() {
      if (timerId !== undefined) {
        options.clearTimer(timerId);
        timerId = undefined;
      }
    },
  };
}

export function formatElapsedMs(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  const minutes = String(Math.floor(totalSeconds / 60) % 60).padStart(2, '0');
  const hours = Math.floor(totalSeconds / 3600);
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export function capsuleOpacity(hovered: boolean, lastActivityAt: number, now: number): number {
  return hovered || now - lastActivityAt < 3000 ? 1 : 0.78;
}

export function clampPosition(input: CapsulePositionInput): CapsulePosition {
  return {
    left: Math.max(0, Math.min(input.left, Math.max(0, input.viewportWidth - input.width))),
    top: Math.max(0, Math.min(input.top, Math.max(0, input.viewportHeight - input.height))),
  };
}

export function snapToViewportEdge(
  input: CapsulePositionInput,
  threshold = 24,
): CapsulePosition {
  const position = clampPosition(input);
  const maxLeft = Math.max(0, input.viewportWidth - input.width);
  const maxTop = Math.max(0, input.viewportHeight - input.height);
  if (position.left <= threshold) position.left = 0;
  else if (maxLeft - position.left <= threshold) position.left = maxLeft;
  if (position.top <= threshold) position.top = 0;
  else if (maxTop - position.top <= threshold) position.top = maxTop;
  return position;
}

export function shortcutAction(event: { altKey: boolean; shiftKey: boolean; key: string }): CapsuleShortcut | undefined {
  if (!event.altKey) return undefined;
  switch (event.key.toLowerCase()) {
    case 'v': return 'mute';
    case 'm': return 'mark';
    case 'd': return event.shiftKey ? 'draw-rectangle' : 'draw';
    case 'p': return 'pause';
    case 's': return 'finish';
    default: return undefined;
  }
}

export const CAPSULE_CSS = `
:host { all: initial !important; color-scheme: dark; }
* { box-sizing: border-box; letter-spacing: 0; }
.wl-layer { position: absolute; top: 0px; right: 0px; bottom: 0px; left: 0px; z-index: 2147483647; pointer-events: none; color: #F1F5F9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; font-size: 13px; line-height: 1; }
.wl-canvas { position: absolute; top: 0px; left: 0px; pointer-events: none; transition: opacity 220ms ease; }
.wl-canvas.is-drawing { pointer-events: auto; cursor: crosshair; touch-action: none; }
.wl-caption { position: fixed; top: 0px; left: 0px; width: 360px; height: 30px; display: flex; align-items: center; gap: 6px; padding: 0 10px; border: 1px solid rgba(248,250,252,.14); border-radius: 8px; background: #12161F; box-shadow: 0 6px 22px rgba(0,0,0,.34); color: #F1F5F9; pointer-events: auto; }
.wl-caption[hidden], .wl-mark-toast[hidden] { display: none; }
.wl-caption-toggle { flex: 0 0 18px; width: 18px; height: 22px; padding: 0; border: 0; background: transparent; color: #94A3B8; font-size: 14px; cursor: pointer; }
.wl-caption-text { overflow: hidden; flex: 1; white-space: nowrap; text-overflow: ellipsis; }
.wl-caption.is-collapsed { width: 34px; padding: 0 8px; justify-content: center; }
.wl-caption.is-collapsed .wl-caption-text { display: none; }
.wl-capsule { position: fixed; top: 0px; left: 0px; width: 514px; height: 50px; display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 6px 8px; border: 1px solid rgba(248,250,252,.14); border-radius: 25px; background: #0B0E14; background: rgba(11,14,20,.94); backdrop-filter: blur(14px); box-shadow: 0 10px 28px rgba(0,0,0,.46); pointer-events: auto; transition: opacity 200ms ease; }
.wl-grip { position: relative; overflow: hidden; flex: 0 0 22px; width: 22px; height: 38px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: #94A3B8; cursor: grab; touch-action: none; -webkit-user-select: none; user-select: none; }
.wl-grip.is-dragging { color: #F1F5F9; cursor: grabbing; }
.wl-status { flex: 0 0 86px; height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 4px; border-right: 1px solid rgba(248,250,252,.12); }
.wl-lamp { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 4px; background: #EF4444; animation: wl-breathe 1500ms ease-out infinite; }
.wl-capsule.is-paused .wl-lamp { background: #F59E0B; box-shadow: none; animation: none; }
.wl-paused-badge { display: none; position: absolute; top: -22px; left: 36px; padding: 4px 6px; border: 1px solid rgba(245,158,11,.55); border-radius: 6px; background: #1A202C; color: #FBBF24; font-size: 11px; white-space: nowrap; }
.wl-capsule[data-dock="top"] .wl-paused-badge { top: auto; bottom: -24px; }
.wl-capsule.is-paused .wl-paused-badge { display: block; }
.wl-timer { width: 58px; padding: 5px 2px; border: 1px solid transparent; border-radius: 4px; color: #F1F5F9; font-family: ui-monospace, 'Cascadia Mono', 'Courier New', monospace; font-size: 14px; font-variant-numeric: tabular-nums; text-align: center; }
.wl-capsule.is-paused .wl-timer { border: 1px dashed #F59E0B; color: #FBBF24; }
.wl-mic { flex: 0 0 104px; height: 38px; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 0 6px; border-right: 1px solid rgba(248,250,252,.12); }
.wl-wave { width: 32px; height: 26px; display: flex; align-items: center; justify-content: center; gap: 3px; }
.wl-wave i { display: block; width: 4px; height: 4px; border-radius: 3px; background: #10B981; transition: height 120ms ease; }
.wl-capsule.is-muted .wl-wave i { height: 3px !important; background: #64748B; }
.wl-icon-button { position: relative; overflow: hidden; flex: 0 0 34px; width: 34px; height: 36px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid transparent; border-radius: 7px; background: transparent; color: #F1F5F9; font-size: 16px; cursor: pointer; }
.wl-icon-button:hover, .wl-icon-button:focus-visible { border-color: rgba(248,250,252,.16); background: #1A202C; outline: none; }
.wl-mic-button { color: #CBD5E1; font-size: 14px; }
.wl-mark-group { display: inline-flex; align-items: center; gap: 1px; flex: 0 0 50px; }
.wl-mark-badge { position: absolute; top: 2px; right: 2px; min-width: 14px; height: 14px; padding: 0 3px; border-radius: 7px; background: #2563EB; color: #FFFFFF; font-size: 9px; font-weight: 700; line-height: 14px; text-align: center; pointer-events: none; }
.wl-mark-badge[hidden] { display: none; }
.wl-mark-menu-trigger { flex: 0 0 15px; width: 15px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: #94A3B8; cursor: pointer; }
.wl-mark-menu-trigger:hover, .wl-mark-menu-trigger:focus-visible { border-color: rgba(248,250,252,.16); background: #1A202C; color: #F1F5F9; outline: none; }
.wl-mark-menu { position: fixed; display: inline-flex; align-items: center; gap: 4px; padding: 4px 6px; border: 1px solid rgba(248,250,252,.16); border-radius: 8px; background: #12161F; box-shadow: 0 8px 24px rgba(0,0,0,.44); pointer-events: auto; }
.wl-mark-menu[hidden] { display: none; }
.wl-mark-tag-btn { height: 24px; padding: 0 8px; border: 1px solid rgba(248,250,252,.16); border-radius: 6px; background: #1A202C; color: #F1F5F9; font-size: 11px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.wl-mark-tag-btn:hover, .wl-mark-tag-btn:focus-visible { border-color: rgba(59,130,246,.65); background: rgba(59,130,246,.22); color: #93C5FD; outline: none; }
.wl-separator { flex: 0 0 1px; width: 1px; height: 28px; background: rgba(248,250,252,.14); }
.wl-finish { flex-basis: 56px; width: 56px; gap: 4px; background: rgba(16,185,129,.22); color: #34D399; font-size: 12px; font-weight: 600; }
.wl-finish:hover, .wl-finish:focus-visible { background: rgba(16,185,129,.34); }
.wl-mark-toast { position: fixed; padding: 6px 9px; border: 1px solid rgba(59,130,246,.42); border-radius: 7px; background: #12161F; color: #F1F5F9; white-space: nowrap; }
.wl-layer button:focus-visible { outline: 2px solid #3B82F6; outline-offset: 1px; }
.wl-layer svg { display: block; flex: none; }
.wl-cancel { color: #94A3B8; }
.wl-cancel:hover, .wl-cancel:focus-visible { border-color: rgba(239,68,68,.42); background: rgba(239,68,68,.16); color: #FCA5A5; }
.wl-capsule.is-drawing-free .wl-draw, .wl-capsule.is-drawing-rect .wl-draw-rect { border-color: rgba(59,130,246,.6); background: rgba(59,130,246,.2); color: #93C5FD; }
.wl-ripple { position: absolute; width: 12px; height: 12px; border: 2px solid rgba(59,130,246,.85); border-radius: 6px; pointer-events: none; animation: wl-ripple 300ms ease-out forwards; }
.wl-cancel-dialog { position: fixed; right: auto; bottom: auto; left: 0px; width: 276px; margin: 0; padding: 14px; border: 1px solid rgba(248,250,252,.16); border-radius: 10px; background: #12161F; color: #F1F5F9; box-shadow: 0 10px 28px rgba(0,0,0,.48); pointer-events: auto; }
.wl-cancel-dialog::backdrop { background: transparent; }
.wl-cancel-dialog h1 { margin: 0 0 8px; color: #F1F5F9; font-size: 14px; font-weight: 600; }
.wl-cancel-dialog p { margin: 0 0 12px; color: #94A3B8; font-size: 12px; line-height: 16px; }
.wl-dialog-actions { display: flex; justify-content: flex-end; gap: 6px; }
.wl-dialog-actions button { height: 30px; padding: 0 10px; border: 1px solid rgba(248,250,252,.16); border-radius: 6px; background: #1A202C; color: #F1F5F9; font-size: 12px; cursor: pointer; }
.wl-dialog-actions .wl-discard { border-color: #B91C1C; background: #B91C1C; color: #FFFFFF; }
.wl-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }
@keyframes wl-breathe { 0% { box-shadow: 0 0 0 0 rgba(239,68,68,.48); } 70% { box-shadow: 0 0 0 7px rgba(239,68,68,0); } 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0); } }
@keyframes wl-ripple { from { transform: scale(.35); opacity: .95; } to { transform: scale(4.2); opacity: 0; } }
@media (max-width: 480px) {
  .wl-capsule { width: 344px; height: 52px; gap: 1px; padding: 4px; border-radius: 11px; }
  .wl-grip { flex-basis: 16px; width: 16px; height: 34px; font-size: 14px; }
  .wl-status { flex-basis: 53px; height: 34px; gap: 2px; padding: 0 3px 0 0; }
  .wl-lamp { flex-basis: 7px; width: 7px; height: 7px; }
  .wl-timer { width: 45px; font-size: 12px; }
  .wl-mic { flex-basis: 44px; height: 34px; gap: 2px; padding: 0 1px; }
  .wl-wave { width: 16px; gap: 1px; }
  .wl-wave i { width: 2px; }
  .wl-mark-group { flex-basis: 38px; }
  .wl-mark-menu-trigger { flex-basis: 13px; width: 13px; }
  .wl-icon-button { flex-basis: 24px; width: 24px; height: 32px; font-size: 14px; }
  .wl-finish { flex-basis: 29px; width: 29px; }
  .wl-finish-label { display: none; }
  .wl-separator { height: 24px; }
  .wl-caption { width: 292px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
  .wl-ripple { display: none; }
}
`;

export interface CapsuleUiOptions {
  sessionId: string;
  startedAt: number;
  state: CapsuleState;
  durationMs?: number;
  micMuted?: boolean;
  collector: EventCollector;
  sendCommand(type: string, payload: unknown): Promise<unknown>;
  captureAnnotation(timestampMs: number): Promise<{ screenshotId?: string } | undefined>;
}

export interface CapsuleUiController {
  setState(state: CapsuleState, durationMs?: number): void;
  setAudioLevel(level: number): void;
  setMicMuted(muted: boolean): void;
  setCaption(text: string): void;
  showMarkToast(text: string): void;
  showClickRipple(x: number, y: number): void;
  destroy(): void;
}

function svgIcon(path: string, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

const ICONS = {
  grip: svgIcon('<path d="M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01" stroke-width="3"/>'),
  mic: svgIcon('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>'),
  muted: svgIcon('<path d="m3 3 18 18M9 9v3a3 3 0 0 0 4.4 2.7M9 5a3 3 0 0 1 6 0v5M5 10v2a7 7 0 0 0 12 4M19 10v2M12 19v3"/>'),
  mark: svgIcon('<path d="M6 5h12a1 1 0 0 1 1 1v15l-7-4-7 4V6a1 1 0 0 1 1-1zM12 8v5m-2.5-2.5h5"/>'),
  chevron: svgIcon('<path d="m6 9 6 6 6-6"/>', 11),
  draw: svgIcon('<path d="m15 5 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"/>'),
  rect: svgIcon('<rect x="4" y="5" width="16" height="14" rx="2"/>'),
  pause: svgIcon('<path d="M9 5v14m6-14v14" stroke-width="3"/>'),
  play: svgIcon('<path d="m9 5 11 7-11 7z"/>'),
  finish: svgIcon('<path d="m5 12 4 4L19 6"/>'),
  cancel: svgIcon('<path d="m6 6 12 12M18 6 6 18"/>'),
  caption: svgIcon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h10M7 14h5m3 0h2"/>', 14),
};

const CAPSULE_MARKUP = `
<div class="wl-layer" data-walkthrough-ignore="true">
  <canvas class="wl-canvas" aria-hidden="true"></canvas>
  <div class="wl-capsule is-recording" role="toolbar" aria-label="录制控制" data-dock="bottom">
    <button class="wl-grip" type="button" data-action="grip" aria-label="拖动控制胶囊。可使用方向键移动" title="拖动胶囊 · 方向键移动">${ICONS.grip}</button>
    <div class="wl-status"><span class="wl-lamp" aria-hidden="true"></span><output class="wl-timer" aria-label="录制时长">00:00</output><span class="wl-paused-badge">已暂停</span></div>
    <div class="wl-mic"><span class="wl-wave" aria-label="麦克风音量"><i></i><i></i><i></i><i></i></span><button class="wl-icon-button wl-mic-button" type="button" data-action="mute" aria-label="静音麦克风" title="静音麦克风 · Alt+V">${ICONS.mic}</button></div>
    <div class="wl-mark-group">
      <button class="wl-icon-button" type="button" data-action="mark" aria-label="手动打点" title="手动打点 · Alt+M">${ICONS.mark}<span class="wl-mark-badge" hidden>0</span></button>
      <button class="wl-mark-menu-trigger" type="button" data-action="mark-menu" aria-label="选择打点标签" aria-expanded="false" title="选择打点标签">${ICONS.chevron}</button>
    </div>
    <button class="wl-icon-button wl-draw" type="button" data-action="draw" aria-label="开启临时画笔" aria-pressed="false" title="临时画笔 · Alt+D">${ICONS.draw}</button>
    <button class="wl-icon-button wl-draw-rect" type="button" data-action="draw-rectangle" aria-label="开启矩形框选" aria-pressed="false" title="矩形框选 · Alt+Shift+D">${ICONS.rect}</button>
    <button class="wl-icon-button" type="button" data-action="pause" aria-label="暂停录制" title="暂停或继续 · Alt+P">${ICONS.pause}</button>
    <button class="wl-icon-button wl-finish" type="button" data-action="finish" aria-label="完成录制" title="完成 · Alt+S">${ICONS.finish}<span class="wl-finish-label">完成</span></button>
    <span class="wl-separator" aria-hidden="true"></span>
    <button class="wl-icon-button wl-cancel" type="button" data-action="cancel" aria-label="取消录制" title="取消录制">${ICONS.cancel}</button>
  </div>
  <div class="wl-mark-menu" role="menu" aria-label="快捷打点标签" hidden>
    <button class="wl-mark-tag-btn" type="button" data-action="mark-tag" data-tag="Bug">Bug</button>
    <button class="wl-mark-tag-btn" type="button" data-action="mark-tag" data-tag="重点">重点</button>
    <button class="wl-mark-tag-btn" type="button" data-action="mark-tag" data-tag="体验">体验</button>
  </div>
  <div class="wl-caption" hidden>
    <button class="wl-caption-toggle" type="button" data-action="caption" aria-controls="wl-caption-text" aria-expanded="true" aria-label="折叠实时字幕">${ICONS.caption}</button>
    <span id="wl-caption-text" class="wl-caption-text" aria-live="polite"></span>
  </div>
  <div class="wl-mark-toast" role="status" hidden></div>
  <dialog class="wl-cancel-dialog" aria-labelledby="wl-cancel-heading">
    <h1 id="wl-cancel-heading">放弃本次录制？</h1>
    <p>录制片段将被清除。</p>
    <div class="wl-dialog-actions">
      <button type="button" data-action="keep" autofocus>继续录制</button>
      <button class="wl-discard" type="button" data-action="discard">放弃录制</button>
    </div>
  </dialog>
  <div class="wl-live" aria-live="polite"></div>
</div>`;

export function mountCapsuleUi(container: HTMLElement, options: CapsuleUiOptions): CapsuleUiController {
  container.setAttribute('data-walkthrough-ignore', 'true');
  container.innerHTML = CAPSULE_MARKUP;
  const root = container.querySelector<HTMLElement>('.wl-layer')!;
  const capsule = container.querySelector<HTMLElement>('.wl-capsule')!;
  const grip = container.querySelector<HTMLButtonElement>('.wl-grip')!;
  const timer = container.querySelector<HTMLOutputElement>('.wl-timer')!;
  const canvas = container.querySelector<HTMLCanvasElement>('.wl-canvas')!;
  const dialog = container.querySelector<HTMLDialogElement>('.wl-cancel-dialog')!;
  const live = container.querySelector<HTMLElement>('.wl-live')!;
  const toast = container.querySelector<HTMLElement>('.wl-mark-toast')!;
  const markBadge = container.querySelector<HTMLElement>('.wl-mark-badge')!;
  const markMenu = container.querySelector<HTMLElement>('.wl-mark-menu')!;
  const markMenuTrigger = container.querySelector<HTMLButtonElement>('.wl-mark-menu-trigger')!;
  const caption = container.querySelector<HTMLElement>('.wl-caption')!;
  const captionText = container.querySelector<HTMLElement>('.wl-caption-text')!
    .attachShadow({ mode: 'closed' });
  const captionToggle = container.querySelector<HTMLButtonElement>('.wl-caption-toggle')!;
  const waveBars = [...container.querySelectorAll<HTMLElement>('.wl-wave i')];
  let state = options.state;
  let muted = options.micMuted ?? false;
  let drawing = false;
  let drawRectangle = false;
  let markCount = 0;
  let elapsedMs = options.durationMs ?? Math.max(0, Date.now() - options.startedAt);
  let runStartedAt = state === 'recording' ? performance.now() : undefined;
  let lastActivityAt = Date.now();
  let hovered = false;
  let micBusy = false;
  let ending = false;
  const annotations = new Set<Promise<void>>();
  let draggedPosition: CapsulePosition | undefined;
  let dragOffset = { x: 0, y: 0 };
  let pointerId: number | undefined;
  let drawStart: { x: number; y: number } | undefined;
  let drawBounds: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  let activePathPoints: Array<{ x: number; y: number }> = [];
  type DrawnStroke =
    | { kind: 'path'; points: Array<{ x: number; y: number }> }
    | { kind: 'rect'; x: number; y: number; w: number; h: number };
  let committedStrokes: DrawnStroke[] = [];
  let toastTimer: number | undefined;
  const rippleTimers = new Set<number>();
  const ctx = canvas.getContext('2d');
  const drawingFade = createDrawingFadeController({
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (id) => window.clearTimeout(id),
    onFadeComplete: () => {
      canvas.style.opacity = '0';
      committedStrokes = [];
      ctx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
      setDrawing(false);
    },
  });

  function elapsedNow(): number {
    return elapsedMs + (runStartedAt === undefined ? 0 : performance.now() - runStartedAt);
  }

  function resizeCanvas(): void {
    const ratio = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function setWidth(): void {
    capsule.style.width = '';
    capsule.style.width = `${Math.max(1, Math.min(capsule.offsetWidth, window.innerWidth - 16))}px`;
  }

  function positionCancelDialog(): void {
    const width = Math.min(276, window.innerWidth - 16);
    dialog.style.width = `${Math.max(1, width)}px`;
    const rect = dialog.getBoundingClientRect();
    const bar = capsule.getBoundingClientRect();
    dialog.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, bar.right - width))}px`;
    dialog.style.top = `${bar.top >= rect.height + 8 ? bar.top - rect.height - 8 : bar.bottom + 8}px`;
  }

  function positionAtDefault(): void {
    const rect = capsule.getBoundingClientRect();
    applyPosition({
      left: Math.max(0, Math.round((window.innerWidth - rect.width) / 2)),
      top: Math.max(0, window.innerHeight - rect.height - 20),
    }, false);
  }

  function applyPosition(position: CapsulePosition, moved = true): void {
    capsule.style.left = `${position.left}px`;
    capsule.style.top = `${position.top}px`;
    capsule.style.right = 'auto';
    capsule.style.bottom = 'auto';
    capsule.style.transform = 'none';
    capsule.dataset.dock = dockEdgeForTop(position.top);
    positionNotice(caption, 38);
    positionNotice(toast, 36);
    positionNotice(markMenu, 38);
    if (moved) draggedPosition = position;
  }

  function positionNotice(notice: HTMLElement, offset: number): void {
    if (notice.hidden) return;
    const rect = capsule.getBoundingClientRect();
    const width = notice.offsetWidth;
    const left = rect.left + (rect.width - width) / 2;
    notice.style.left = `${Math.max(4, Math.min(left, window.innerWidth - width - 4))}px`;
    notice.style.top = `${rect.top > offset ? rect.top - offset : rect.bottom + 5}px`;
  }

  function setCaption(text: string): void {
    captionText.textContent = state === 'recording' && !muted ? text : '';
    caption.hidden = !captionText.textContent;
    positionNotice(caption, 38);
  }

  function clampCurrentPosition(left: number, top: number): CapsulePosition {
    const rect = capsule.getBoundingClientRect();
    return clampPosition({
      left,
      top,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
  }

  function announceDock(position: CapsulePosition): void {
    const rect = capsule.getBoundingClientRect();
    const rightDistance = window.innerWidth - position.left - rect.width;
    if (position.left === 0) live.textContent = '控制胶囊已停靠左侧';
    else if (rightDistance === 0) live.textContent = '控制胶囊已停靠右侧';
    else if (position.top === 0) live.textContent = '控制胶囊已停靠顶部';
    else if (position.top + rect.height === window.innerHeight) live.textContent = '控制胶囊已停靠底部';
  }

  function refreshTimer(): void {
    timer.textContent = formatElapsedMs(elapsedNow());
    capsule.style.opacity = String(capsuleOpacity(hovered, lastActivityAt, Date.now()));
  }

  function setState(next: CapsuleState, durationMs?: number): void {
    if (durationMs !== undefined) {
      elapsedMs = durationMs;
      runStartedAt = next === 'recording' ? performance.now() : undefined;
    } else if (state === 'recording' && next !== 'recording' && runStartedAt !== undefined) {
      elapsedMs += performance.now() - runStartedAt;
      runStartedAt = undefined;
    } else if (state !== 'recording' && next === 'recording') {
      runStartedAt = performance.now();
    }
    state = next;
    capsule.classList.toggle('is-paused', state === 'paused');
    capsule.classList.toggle('is-recording', state === 'recording');
    timer.setAttribute('aria-label', state === 'paused' ? '已暂停时长' : '录制时长');
    const pauseButton = container.querySelector<HTMLButtonElement>('[data-action="pause"]')!;
    pauseButton.innerHTML = state === 'paused' ? ICONS.play : ICONS.pause;
    pauseButton.setAttribute('aria-label', state === 'paused' ? '继续录制' : '暂停录制');
    if (state !== 'recording') setCaption('');
  }

  async function sendCommand(type: string, payload: unknown = { sessionId: options.sessionId }): Promise<boolean> {
    try {
      await options.sendCommand(type, payload);
      return true;
    } catch {
      live.textContent = '控制命令未发送';
      return false;
    }
  }

  async function endRecording(reason: 'finish' | 'cancel'): Promise<void> {
    if (ending) return;
    ending = true;
    if (reason === 'finish') await Promise.allSettled([...annotations]);
    await options.collector.stop().catch(() => { live.textContent = '部分走查事件未保存'; });
    if (!(await sendCommand(reason, { sessionId: options.sessionId, reason }))) {
      ending = false;
      options.collector.start();
    }
  }

  function applyStrokeStyle(): void {
    if (!ctx) return;
    ctx.strokeStyle = 'rgba(255, 39, 71, 0.86)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(255, 20, 58, 0.82)';
    ctx.shadowBlur = 7;
  }

  function redrawStrokes(preview?: DrawnStroke): void {
    if (!ctx) return;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    applyStrokeStyle();
    const list = preview ? [...committedStrokes, preview] : committedStrokes;
    for (const stroke of list) {
      if (stroke.kind === 'rect') {
        ctx.strokeRect(stroke.x, stroke.y, stroke.w, stroke.h);
      } else if (stroke.points.length > 0) {
        ctx.beginPath();
        ctx.moveTo(stroke.points[0]!.x, stroke.points[0]!.y);
        for (let index = 1; index < stroke.points.length; index += 1) {
          ctx.lineTo(stroke.points[index]!.x, stroke.points[index]!.y);
        }
        ctx.stroke();
      }
    }
  }

  function setDrawing(enabled: boolean, rectangle = false): void {
    drawing = enabled;
    drawRectangle = enabled ? rectangle : false;
    capsule.classList.toggle('is-drawing', drawing);
    capsule.classList.toggle('is-drawing-free', drawing && !drawRectangle);
    capsule.classList.toggle('is-drawing-rect', drawing && drawRectangle);
    canvas.classList.toggle('is-drawing', drawing);
    const drawButton = container.querySelector<HTMLButtonElement>('.wl-draw')!;
    const rectButton = container.querySelector<HTMLButtonElement>('.wl-draw-rect')!;
    drawButton.setAttribute('aria-pressed', String(drawing && !drawRectangle));
    drawButton.setAttribute('aria-label', drawing && !drawRectangle ? '关闭临时画笔' : '开启临时画笔');
    rectButton.setAttribute('aria-pressed', String(drawing && drawRectangle));
    rectButton.setAttribute('aria-label', drawing && drawRectangle ? '关闭矩形框选' : '开启矩形框选');
    if (!drawing) {
      drawingFade.cancel();
      drawStart = undefined;
      drawBounds = undefined;
      activePathPoints = [];
    }
  }

  function toggleDrawing(rectangle = false): void {
    const nextEnabled = !drawing || drawRectangle !== rectangle;
    if (!nextEnabled) {
      committedStrokes = [];
      ctx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
      canvas.style.opacity = '0';
    } else {
      canvas.style.opacity = '1';
    }
    setDrawing(nextEnabled, rectangle);
    live.textContent = nextEnabled ? (rectangle ? '矩形框选已开启' : '画笔已开启') : '画笔已关闭';
  }

  async function captureCleanAnnotation(timestampMs: number): Promise<{ screenshotId?: string } | undefined> {
    const prevVisibility = capsule.style.visibility;
    capsule.style.visibility = 'hidden';
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      capsule.style.visibility = prevVisibility;
    };
    const safetyTimer = window.setTimeout(restore, 300);
    try {
      await new Promise<void>((resolve) => {
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => resolve());
        } else {
          resolve();
        }
      });
      return await options.captureAnnotation(timestampMs);
    } finally {
      window.clearTimeout(safetyTimer);
      restore();
    }
  }

  function showMarkToast(text: string): void {
    markCount += 1;
    markBadge.textContent = String(markCount);
    markBadge.hidden = false;
    toast.textContent = text;
    toast.hidden = false;
    positionNotice(toast, caption.hidden ? 36 : 72);
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, 1200);
  }

  function setMarkMenuOpen(open: boolean): void {
    markMenu.hidden = !open;
    markMenuTrigger.setAttribute('aria-expanded', String(open));
    if (open) positionNotice(markMenu, caption.hidden ? 38 : 74);
  }

  function recordMark(tag?: string): void {
    setMarkMenuOpen(false);
    const time = Math.max(0, Date.now() - options.startedAt);
    const capture = captureCleanAnnotation(time).then(
      (result) => options.collector.recordManualMark(tag, undefined, result?.screenshotId, time),
      () => options.collector.recordManualMark(tag, undefined, undefined, time),
    );
    annotations.add(capture);
    void capture.finally(() => annotations.delete(capture));
    const label = tag
      ? `已打点 [${tag}] · ${formatElapsedMs(elapsedNow())}`
      : `已打点 · ${formatElapsedMs(elapsedNow())}`;
    showMarkToast(label);
  }

  function startDrawing(event: PointerEvent): void {
    if (ending || !drawing || event.button !== 0 || !ctx || pointerId !== undefined) return;
    event.preventDefault();
    drawingFade.cancel();
    canvas.style.opacity = '1';
    pointerId = event.pointerId;
    drawStart = { x: event.clientX, y: event.clientY };
    drawBounds = {
      minX: event.clientX,
      minY: event.clientY,
      maxX: event.clientX,
      maxY: event.clientY,
    };
    activePathPoints = drawRectangle ? [] : [{ x: event.clientX, y: event.clientY }];
    canvas.setPointerCapture(event.pointerId);
    redrawStrokes(drawRectangle ? undefined : { kind: 'path', points: activePathPoints });
  }

  function moveDrawing(event: PointerEvent): void {
    if (pointerId !== event.pointerId || !drawStart || !ctx) return;
    if (drawRectangle) {
      drawBounds = {
        minX: Math.min(drawStart.x, event.clientX),
        minY: Math.min(drawStart.y, event.clientY),
        maxX: Math.max(drawStart.x, event.clientX),
        maxY: Math.max(drawStart.y, event.clientY),
      };
      redrawStrokes({
        kind: 'rect',
        x: drawStart.x,
        y: drawStart.y,
        w: event.clientX - drawStart.x,
        h: event.clientY - drawStart.y,
      });
    } else {
      if (drawBounds) {
        drawBounds.minX = Math.min(drawBounds.minX, event.clientX);
        drawBounds.minY = Math.min(drawBounds.minY, event.clientY);
        drawBounds.maxX = Math.max(drawBounds.maxX, event.clientX);
        drawBounds.maxY = Math.max(drawBounds.maxY, event.clientY);
      }
      activePathPoints.push({ x: event.clientX, y: event.clientY });
      redrawStrokes({ kind: 'path', points: activePathPoints });
    }
  }

  function endDrawing(event: PointerEvent): void {
    if (pointerId !== event.pointerId || !drawStart) return;
    moveDrawing(event);
    const bounds = drawBounds ?? {
      minX: Math.min(drawStart.x, event.clientX),
      minY: Math.min(drawStart.y, event.clientY),
      maxX: Math.max(drawStart.x, event.clientX),
      maxY: Math.max(drawStart.y, event.clientY),
    };
    if (drawRectangle) {
      committedStrokes.push({
        kind: 'rect',
        x: drawStart.x,
        y: drawStart.y,
        w: event.clientX - drawStart.x,
        h: event.clientY - drawStart.y,
      });
    } else if (activePathPoints.length > 0) {
      committedStrokes.push({ kind: 'path', points: [...activePathPoints] });
    }
    redrawStrokes();
    pointerId = undefined;
    drawStart = undefined;
    drawBounds = undefined;
    activePathPoints = [];
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const vw = Math.max(1, document.documentElement?.clientWidth || window.innerWidth || 1);
    const vh = Math.max(1, document.documentElement?.clientHeight || window.innerHeight || 1);
    const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
    const boxW = Math.max(1, bounds.maxX - bounds.minX);
    const boxH = Math.max(1, bounds.maxY - bounds.minY);
    const cx = bounds.minX + boxW / 2;
    const cy = bounds.minY + boxH / 2;
    const coords = {
      x: cx,
      y: cy,
      viewportW: vw,
      viewportH: vh,
      dpr: window.devicePixelRatio || 1,
      nx: clamp01(cx / vw),
      ny: clamp01(cy / vh),
      scrollX: window.scrollX || 0,
      scrollY: window.scrollY || 0,
    };
    const target = {
      tag: 'canvas',
      boundingBox: {
        x: bounds.minX,
        y: bounds.minY,
        width: boxW,
        height: boxH,
        norm: {
          x: clamp01(bounds.minX / vw),
          y: clamp01(bounds.minY / vh),
          w: clamp01(boxW / vw),
          h: clamp01(boxH / vh),
        },
      },
    };
    const timestampMs = Math.max(0, Date.now() - options.startedAt);
    const capture = captureCleanAnnotation(timestampMs).then(
      (result) => options.collector.recordAnnotation(coords, result?.screenshotId, timestampMs, target),
      () => options.collector.recordAnnotation(coords, undefined, timestampMs, target),
    );
    annotations.add(capture);
    void capture.finally(() => annotations.delete(capture));
    drawingFade.scheduleFade(2500);
  }

  function buttonAction(event: Event): void {
    const target = event.target;
    if (!event.isTrusted || !(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button?.dataset.action) {
      if (!markMenu.hidden && !target.closest('.wl-mark-menu')) setMarkMenuOpen(false);
      return;
    }
    if (button.dataset.action === 'mark-tag') {
      recordMark(button.dataset.tag);
      return;
    }
    runAction(button.dataset.action);
  }

  function runAction(action: string): void {
    if (ending) return;
    lastActivityAt = Date.now();
    switch (action) {
      case 'mute':
        if (micBusy) return;
        micBusy = true;
        void sendCommand('set-mic-muted', { sessionId: options.sessionId, muted: !muted }).then(() => {
          micBusy = false;
        });
        break;
      case 'mark':
        recordMark();
        break;
      case 'mark-menu':
        setMarkMenuOpen(markMenu.hidden);
        break;
      case 'caption': {
        const collapsed = caption.classList.toggle('is-collapsed');
        captionToggle.setAttribute('aria-expanded', String(!collapsed));
        captionToggle.setAttribute('aria-label', collapsed ? '展开实时字幕' : '折叠实时字幕');
        positionNotice(caption, 38);
        break;
      }
      case 'draw':
        toggleDrawing();
        break;
      case 'draw-rectangle':
        toggleDrawing(true);
        break;
      case 'pause':
        void sendCommand(state === 'paused' ? 'resume' : 'pause', { sessionId: options.sessionId });
        break;
      case 'finish':
        void endRecording('finish');
        break;
      case 'cancel':
        if (elapsedNow() > 5000) {
          dialog.showModal();
          positionCancelDialog();
        }
        else void endRecording('cancel');
        break;
      case 'keep':
        dialog.close();
        break;
      case 'discard':
        dialog.close();
        void endRecording('cancel');
        break;
    }
  }

  function showClickRipple(x: number, y: number): void {
    const ripple = document.createElement('span');
    ripple.className = 'wl-ripple';
    ripple.setAttribute('data-walkthrough-ignore', 'true');
    ripple.style.left = `${x - 6}px`;
    ripple.style.top = `${y - 6}px`;
    root.append(ripple);
    const timer = window.setTimeout(() => {
      ripple.remove();
      rippleTimers.delete(timer);
    }, 300);
    rippleTimers.add(timer);
  }

  function pointerDown(event: PointerEvent): void {
    if (!event.isTrusted || ending || pointerId !== undefined || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-action="grip"]');
    if (!button) {
      if (event.target === canvas) startDrawing(event);
      return;
    }
    if (event.button !== 0) {
      return;
    }
    const rect = capsule.getBoundingClientRect();
    dragOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    pointerId = event.pointerId;
    button.classList.add('is-dragging');
    button.setPointerCapture(event.pointerId);
    event.preventDefault();
    lastActivityAt = Date.now();
  }

  function pointerMove(event: PointerEvent): void {
    if (!event.isTrusted) return;
    if (pointerId === event.pointerId && grip.hasPointerCapture(event.pointerId)) {
      const next = clampCurrentPosition(event.clientX - dragOffset.x, event.clientY - dragOffset.y);
      applyPosition(next);
      return;
    }
    moveDrawing(event);
  }

  function pointerUp(event: PointerEvent): void {
    if (!event.isTrusted) return;
    if (pointerId === event.pointerId && grip.hasPointerCapture(event.pointerId)) {
      const rect = capsule.getBoundingClientRect();
      const snapped = snapToViewportEdge({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      applyPosition(snapped);
      saveCapsulePosition(window.sessionStorage, snapped);
      grip.classList.remove('is-dragging');
      grip.releasePointerCapture(event.pointerId);
      pointerId = undefined;
      announceDock(snapped);
      return;
    }
    endDrawing(event);
  }

  function cancelPointer(event: PointerEvent): void {
    if (!event.isTrusted || pointerId !== event.pointerId) return;
    pointerId = undefined;
    grip.classList.remove('is-dragging');
    if (drawStart) {
      drawStart = undefined;
      drawBounds = undefined;
      activePathPoints = [];
      redrawStrokes();
    }
  }

  function moveByKeyboard(event: KeyboardEvent): void {
    if (!event.isTrusted || event.target !== grip || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const rect = capsule.getBoundingClientRect();
    const delta = 15;
    const left = rect.left + (event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0);
    const top = rect.top + (event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0);
    const position = clampCurrentPosition(left, top);
    applyPosition(position);
    saveCapsulePosition(window.sessionStorage, position);
    announceDock(position);
  }

  function globalShortcut(event: KeyboardEvent): void {
    if (!event.isTrusted || ending || dialog.open || event.repeat || event.isComposing || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') {
      if (!markMenu.hidden) {
        event.preventDefault();
        setMarkMenuOpen(false);
        return;
      }
      if (drawing) {
        event.preventDefault();
        committedStrokes = [];
        ctx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
        canvas.style.opacity = '0';
        setDrawing(false);
        return;
      }
    }
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
    const action = shortcutAction(event);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    runAction(action);
  }

  function onPointerActivity(): void {
    hovered = true;
    lastActivityAt = Date.now();
    refreshTimer();
  }
  function onPointerLeave(): void {
    hovered = false;
    lastActivityAt = Date.now();
  }
  function onResize(): void {
    setWidth();
    resizeCanvas();
    if (draggedPosition) applyPosition(clampCurrentPosition(draggedPosition.left, draggedPosition.top));
    else positionAtDefault();
  }

  setWidth();
  resizeCanvas();
  const initialRect = capsule.getBoundingClientRect();
  const restoredPosition = loadCapsulePosition(window.sessionStorage, {
    width: initialRect.width,
    height: initialRect.height,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  if (restoredPosition) applyPosition(restoredPosition, true);
  else positionAtDefault();
  setState(state);
  root.addEventListener('click', buttonAction);
  root.addEventListener('pointerdown', pointerDown);
  root.addEventListener('pointermove', pointerMove);
  root.addEventListener('pointerup', pointerUp);
  root.addEventListener('pointercancel', cancelPointer);
  root.addEventListener('lostpointercapture', cancelPointer);
  capsule.addEventListener('pointerenter', onPointerActivity);
  capsule.addEventListener('pointerleave', onPointerLeave);
  grip.addEventListener('keydown', moveByKeyboard);
  document.addEventListener('keydown', globalShortcut, true);
  window.addEventListener('resize', onResize);
  const timerInterval = window.setInterval(refreshTimer, 500);
  if (state === 'recording' || state === 'paused') options.collector.start();

  function setMicMuted(value: boolean): void {
    muted = value;
    capsule.classList.toggle('is-muted', muted);
    const button = container.querySelector<HTMLButtonElement>('[data-action="mute"]')!;
    button.innerHTML = muted ? ICONS.muted : ICONS.mic;
    button.setAttribute('aria-label', muted ? '取消麦克风静音' : '静音麦克风');
    button.setAttribute('aria-pressed', String(muted));
    if (muted) setCaption('');
  }
  setMicMuted(muted);
  refreshTimer();

  return {
    setState,
    showClickRipple,
    showMarkToast,
    setAudioLevel(level) {
      const bounded = Math.max(0, Math.min(1, level));
      const heights = [8, 16, 22, 12];
      waveBars.forEach((bar, index) => {
        bar.style.height = `${Math.max(3, heights[index]! * bounded)}px`;
      });
    },
    setMicMuted,
    setCaption,
    destroy() {
      if (timerInterval !== undefined) window.clearInterval(timerInterval);
      for (const timer of rippleTimers) window.clearTimeout(timer);
      drawingFade.cancel();
      window.clearTimeout(toastTimer);
      document.removeEventListener('keydown', globalShortcut, true);
      window.removeEventListener('resize', onResize);
      root.removeEventListener('click', buttonAction);
      root.removeEventListener('pointerdown', pointerDown);
      root.removeEventListener('pointermove', pointerMove);
      root.removeEventListener('pointerup', pointerUp);
      root.removeEventListener('pointercancel', cancelPointer);
      root.removeEventListener('lostpointercapture', cancelPointer);
      capsule.removeEventListener('pointerenter', onPointerActivity);
      capsule.removeEventListener('pointerleave', onPointerLeave);
      grip.removeEventListener('keydown', moveByKeyboard);
      if (dialog.open) dialog.close();
      void options.collector.stop().catch(() => undefined);
      container.replaceChildren();
    },
  };
}

/**
 * popup 状态轮询合并（Stage 2 真机 bug：录制中 popup 在「正在录制」与启动前之间闪烁）。
 *
 * 根因：SW 在录制期间可能被回收再冷启动，冷启动窗口内 get-status 没有响应（undefined）。
 * popup 若把无效响应当成新状态渲染，就会闪回。正确做法：无效响应保持上一次状态。
 */
export interface Status {
  state?: string;
  sessionId?: string;
  detail?: string;
  mode?: 'tab' | 'screen';
  durationMs?: number;
  micMuted?: boolean;
  micDeviceFallback?: boolean;
}

export function isValidStatus(s: unknown): s is Status {
  return typeof s === 'object' && s !== null && typeof (s as Status).state === 'string';
}

export function mergePolledStatus(prev: Status | undefined, incoming: unknown): Status {
  if (isValidStatus(incoming)) return incoming;
  return prev ?? { state: 'idle' };
}

export type ControlAction = 'pause' | 'resume' | 'finish' | 'cancel';
export type CaptureMode = 'tab' | 'screen';
export type RecordingFailureCategory = 'mic' | 'tab' | 'other';

export function resolveCaptureMode(preferred: CaptureMode, protectedPage: boolean): CaptureMode {
  return protectedPage ? 'screen' : preferred;
}

export function classifyRecordingFailure(detail: string | undefined): RecordingFailureCategory {
  if (!detail) return 'other';
  if (/\[wl:mic\]|麦克风|microphone|NotAllowedError|NotFoundError|mic-denied/i.test(detail)) {
    return 'mic';
  }
  if (/tabCapture|streamId|Cannot capture a tab|Extension has not been invoked|标签页|受保护/i.test(detail)) {
    return 'tab';
  }
  return 'other';
}

/**
 * 按录制状态决定 popup 显示哪些控制按钮。
 * 真机 bug：暂停后仍显示「暂停」、没有「继续」；processing 时取消按钮无效。
 */
export function controlsForState(state: string | undefined): ControlAction[] {
  switch (state) {
    case 'recording':
      return ['pause', 'finish', 'cancel'];
    case 'paused':
      return ['resume', 'finish', 'cancel'];
    case 'preparing':
      return ['cancel']; // 尚未真正开始：仅允许取消（需存在 sessionId）
    case 'processing':
    default:
      return []; // processing 正在收尾不可取消；idle / ready / failed / cancelled / 未知无控制按钮
  }
}

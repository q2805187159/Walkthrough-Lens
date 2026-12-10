/**
 * 录制状态机（用户 Stage 2 指令 §1 + RFC §5.1）。
 *
 * 纯函数 transition：非法迁移抛可辨识错误。快照持久化由 SessionStore（Task 2）承接，
 * 本模块不触碰任何浏览器 API——SW 冷启动后凭快照 + reconcile 恢复。
 */

export type RecorderState =
  | 'idle'
  | 'preparing'
  | 'recording'
  | 'paused'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'cancelled';

export type RecorderEvent =
  | 'START_REQUESTED'
  | 'PREPARE_DONE'
  | 'PREPARE_FAILED'
  | 'RECORDING_STARTED'
  | 'PAUSE'
  | 'RESUME'
  | 'FINISH_REQUESTED'
  | 'FINISH_DONE'
  | 'CANCEL_REQUESTED'
  | 'CANCEL_DONE'
  | 'FAIL';

/** (from, event) → to 的合法迁移表；表外一律非法。 */
const TRANSITIONS: Partial<Record<RecorderEvent, Partial<Record<RecorderState, RecorderState>>>> = {
  START_REQUESTED: {
    idle: 'preparing',
    // 终态可重新开始新会话（上一次已结束/失败/取消）。
    ready: 'preparing',
    failed: 'preparing',
    cancelled: 'preparing',
  },
  PREPARE_DONE: { preparing: 'recording' },
  PREPARE_FAILED: { preparing: 'failed' },
  RECORDING_STARTED: {}, // 与 PREPARE_DONE 语义重叠的别名，保留给引擎事件入口
  PAUSE: { recording: 'paused' },
  RESUME: { paused: 'recording' },
  FINISH_REQUESTED: { recording: 'processing', paused: 'processing' },
  FINISH_DONE: { processing: 'ready' },
  CANCEL_REQUESTED: {
    preparing: 'cancelled',
    recording: 'cancelled',
    paused: 'cancelled',
    // 终态幂等：ready/failed 允许补一次 CANCEL（清理残留资源用）
    ready: 'cancelled',
    failed: 'cancelled',
  },
  CANCEL_DONE: { cancelled: 'cancelled' },
  FAIL: {
    recording: 'failed',
    processing: 'failed',
    preparing: 'failed',
  },
};

export function transition(state: RecorderState, event: RecorderEvent): RecorderState {
  const next = TRANSITIONS[event]?.[state];
  if (!next) {
    throw new Error(`非法状态迁移: ${state} × ${event}`);
  }
  return next;
}

/** SW 持久化快照（chrome.storage.session 的载荷形状）。 */
export interface RecorderSnapshot {
  state: RecorderState;
  sessionId?: string;
  updatedAt: number;
  detail?: string;
}

export function makeSnapshot(
  state: RecorderState,
  sessionId?: string,
  detail?: string,
): RecorderSnapshot {
  return { state, sessionId, updatedAt: Date.now(), detail };
}

/** 快照的宽松校验（storage 里可能是旧版本/手改 JSON）。 */
export function isValidSnapshot(v: unknown): v is RecorderSnapshot {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Partial<RecorderSnapshot>;
  return (
    typeof s.state === 'string' &&
    (ALL_STATES as string[]).includes(s.state) &&
    typeof s.updatedAt === 'number' &&
    (s.sessionId === undefined || typeof s.sessionId === 'string')
  );
}

const ALL_STATES: RecorderState[] = [
  'idle', 'preparing', 'recording', 'paused', 'processing', 'ready', 'failed', 'cancelled',
];

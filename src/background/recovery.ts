/**
 * SW 冷启动恢复（用户 Stage 2 验收 §3：手动重启 SW 后仍能正常收尾）。
 *
 * 规则（纯函数，便于 TDD）：
 * - 快照 null / idle / 终态 → none（无事可做）。
 * - 活动态（preparing/recording/paused/processing）且 offscreen 存活且引擎会话匹配
 *   → none（状态机继续，快照原样传递）。
 * - 活动态但 offscreen 已死 / 引擎会话不匹配 → salvage：录制引擎已丢失，
 *   已写盘分片仍在 IndexedDB（分片不经 SW 中转），把快照置 ready，
 *   session 状态从分片收尾（durationMs 按最后分片时间戳估计）。
 */
import { makeSnapshot, type RecorderSnapshot } from '../state/recorderState';

export interface EngineStatusInfo {
  sessionId: string;
  state: string;
}

export interface ReconcileResult {
  next: RecorderSnapshot;
  action: 'none' | 'salvage' | 'cancel' | 'fail';
}

const ACTIVE_STATES = new Set(['preparing', 'recording', 'paused', 'processing']);

export function reconcileOnStartup(
  snapshot: RecorderSnapshot | null,
  offscreenAlive: boolean,
  engineStatus: EngineStatusInfo | null,
  chunkCount = 0,
): ReconcileResult {
  if (!snapshot) return { next: makeSnapshot('idle'), action: 'none' };
  if (snapshot.state === 'idle') return { next: snapshot, action: 'none' };
  if (!ACTIVE_STATES.has(snapshot.state)) return { next: snapshot, action: 'none' };

  const engineMatches =
    offscreenAlive &&
    engineStatus !== null &&
    engineStatus.sessionId === snapshot.sessionId;

  if (engineMatches) {
    return { next: snapshot, action: 'none' };
  }

  if (snapshot.state === 'preparing' && chunkCount === 0) {
    return {
      next: makeSnapshot(
        'cancelled',
        snapshot.sessionId,
        'SW 重启前录制尚未开始，已自动取消',
      ),
      action: 'cancel',
    };
  }

  // 引擎丢失 → salvage：分片已落盘，从分片收尾。
  return {
    next: makeSnapshot(
      'ready',
      snapshot.sessionId,
      'salvage：引擎随 offscreen 消失，已录分片保留于 IndexedDB，从分片收尾',
    ),
    action: 'salvage',
  };
}

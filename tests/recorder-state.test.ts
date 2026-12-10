import { describe, expect, it } from 'vitest';
import { transition, type RecorderEvent, type RecorderState } from '../src/state/recorderState';

const ALL_STATES: RecorderState[] = [
  'idle', 'preparing', 'recording', 'paused', 'processing', 'ready', 'failed', 'cancelled',
];

const LEGAL: Array<[RecorderState, RecorderEvent, RecorderState]> = [
  // 主链
  ['idle', 'START_REQUESTED', 'preparing'],
  ['preparing', 'PREPARE_DONE', 'recording'],
  ['preparing', 'PREPARE_FAILED', 'failed'],
  ['preparing', 'CANCEL_REQUESTED', 'cancelled'],
  ['recording', 'PAUSE', 'paused'],
  ['recording', 'FINISH_REQUESTED', 'processing'],
  ['recording', 'CANCEL_REQUESTED', 'cancelled'],
  ['recording', 'FAIL', 'failed'],
  ['paused', 'RESUME', 'recording'],
  ['paused', 'FINISH_REQUESTED', 'processing'],
  ['paused', 'CANCEL_REQUESTED', 'cancelled'],
  ['processing', 'FINISH_DONE', 'ready'],
  ['processing', 'FAIL', 'failed'],
  // 终态允许自持（重复 CANCEL 等幂等操作）
  ['ready', 'CANCEL_REQUESTED', 'cancelled'],
  ['failed', 'CANCEL_REQUESTED', 'cancelled'],
  // 终态可重新开始新会话（上一次失败/取消/完成后）
  ['ready', 'START_REQUESTED', 'preparing'],
  ['failed', 'START_REQUESTED', 'preparing'],
  ['cancelled', 'START_REQUESTED', 'preparing'],
];

describe('transition 合法迁移（表驱动）', () => {
  it.each(LEGAL)('%s × %s → %s', (from, event, expected) => {
    expect(transition(from, event)).toBe(expected);
  });
});

describe('transition 非法迁移抛可辨识错误', () => {
  const TERMINAL_HOLD: RecorderState[] = ['ready', 'cancelled', 'failed'];
  it.each(
    ALL_STATES.flatMap((s) =>
      (['START_REQUESTED', 'RECORDING_STARTED', 'PAUSE', 'RESUME', 'FINISH_REQUESTED', 'PREPARE_DONE'] as RecorderEvent[])
        .filter((e) => !LEGAL.some(([from, ev]) => from === s && ev === e))
        .map((e) => [s, e] as const),
    ),
  )('%s × %s → 抛错', (from, event) => {
    expect(() => transition(from, event)).toThrow(/非法状态迁移/);
  });

  it('终态不再接受录制事件（cancelled/failed 不可 resume/pause）', () => {
    for (const s of TERMINAL_HOLD) {
      expect(() => transition(s, 'RESUME')).toThrow(/非法状态迁移/);
      expect(() => transition(s, 'PAUSE')).toThrow(/非法状态迁移/);
    }
  });
});

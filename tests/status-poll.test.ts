import { describe, expect, it } from 'vitest';
import { mergePolledStatus, type Status } from '../src/background/statusPoll';

describe('mergePolledStatus（popup 轮询状态合并；SW 冷启动窗口无响应）', () => {
  it('正常响应 → 覆盖', () => {
    const prev: Status = { state: 'preparing' };
    expect(mergePolledStatus(prev, { state: 'recording' })).toEqual({ state: 'recording' });
  });

  it('SW 无响应（undefined/null）→ 保持上一次状态，不闪回（真机 bug：录制中在两态间闪烁）', () => {
    const prev: Status = { state: 'recording', sessionId: 's1' };
    expect(mergePolledStatus(prev, undefined)).toEqual(prev);
    expect(mergePolledStatus(prev, null)).toEqual(prev);
  });

  it('响应缺 state 字段 → 视为无效，保持上一次', () => {
    const prev: Status = { state: 'recording' };
    expect(mergePolledStatus(prev, {} as Status)).toEqual(prev);
    expect(mergePolledStatus(prev, { detail: 'x' } as Status)).toEqual(prev);
  });

  it('从未有过有效状态时无效响应 → idle（初始态）', () => {
    expect(mergePolledStatus(undefined, undefined)).toEqual({ state: 'idle' });
  });

  it('保留 detail（失败原因）与 sessionId', () => {
    const prev: Status = { state: 'idle' };
    expect(mergePolledStatus(prev, { state: 'failed', detail: 'boom', sessionId: 's' })).toEqual({
      state: 'failed',
      detail: 'boom',
      sessionId: 's',
    });
  });
});

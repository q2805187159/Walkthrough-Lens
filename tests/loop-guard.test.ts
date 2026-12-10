import { describe, expect, it, vi } from 'vitest';
import {
  createLoopGuard,
  fingerprintToolCall,
  withToolTimeout,
} from '../src/ai/loopGuard';

describe('loopGuard (Phase C)', () => {
  it('produces canonical key-order-independent fingerprints for tool calls', () => {
    expect(fingerprintToolCall('add_report_block', { b: 2, a: 1 })).toBe(
      fingerprintToolCall('add_report_block', { a: 1, b: 2 }),
    );
    expect(
      fingerprintToolCall('update_report_block', { blockId: 'x', payload: { z: 1, a: 2 } }),
    ).toBe(
      fingerprintToolCall('update_report_block', { payload: { a: 2, z: 1 }, blockId: 'x' }),
    );
  });

  it('enforces the 3-level Doom-Loop ladder: allow -> warn on 2nd repeat -> block on 3rd repeat', () => {
    const guard = createLoopGuard({ maxTurns: 20 });

    // 1st identical call: allowed cleanly
    expect(guard.checkBeforeToolCall('get_current_report', {}, 1)).toEqual({ action: 'allow' });
    expect(guard.recordAfterToolCall('get_current_report', {}, false)).toEqual({});

    // 2nd identical call: allowed, but triggers corrective warning on afterToolCall
    expect(guard.checkBeforeToolCall('get_current_report', {}, 2)).toEqual({ action: 'allow' });
    const after2 = guard.recordAfterToolCall('get_current_report', {}, false);
    expect(after2.warningMessage).toContain('重复调用');

    // 3rd identical call: BLOCKED!
    const check3 = guard.checkBeforeToolCall('get_current_report', {}, 3);
    expect(check3.action).toBe('block');
    if (check3.action === 'block') {
      expect(check3.reason).toContain('循环熔断');
    }
  });

  it('detects and blocks A <-> B ping-pong oscillation loops', () => {
    const guard = createLoopGuard({ maxTurns: 20 });

    // A -> B -> A -> B (4th call completes A-B-A-B oscillation!)
    expect(guard.checkBeforeToolCall('get_current_report', {}, 1).action).toBe('allow');
    guard.recordAfterToolCall('get_current_report', {}, false);

    expect(guard.checkBeforeToolCall('get_session_evidence', { fromMs: 0 }, 2).action).toBe('allow');
    guard.recordAfterToolCall('get_session_evidence', { fromMs: 0 }, false);

    expect(guard.checkBeforeToolCall('get_current_report', {}, 3).action).toBe('allow');
    guard.recordAfterToolCall('get_current_report', {}, false);

    const check4 = guard.checkBeforeToolCall('get_session_evidence', { fromMs: 0 }, 4);
    expect(check4.action).toBe('block');
    if (check4.action === 'block') {
      expect(check4.reason).toContain('交替');
    }
  });

  it('blocks a tool after 3 consecutive failures even with varying arguments', () => {
    const guard = createLoopGuard({ maxTurns: 20 });

    for (let i = 1; i <= 3; i += 1) {
      expect(guard.checkBeforeToolCall('add_report_block', { blockType: 'callout', i }, i).action).toBe('allow');
      guard.recordAfterToolCall('add_report_block', { blockType: 'callout', i }, true);
    }

    const blocked = guard.checkBeforeToolCall('add_report_block', { blockType: 'callout', i: 4 }, 4);
    expect(blocked.action).toBe('block');
    if (blocked.action === 'block') {
      expect(blocked.reason).toContain('连续多次失败');
    }
  });

  it('triggers graceful wrap-up before maxTurns and blocks write tools during wrap-up', () => {
    const guard = createLoopGuard({ maxTurns: 10 });
    expect(guard.shouldInjectWrapUp(8)).toBe(false);
    expect(guard.shouldInjectWrapUp(9)).toBe(true);
    // Only injects once
    expect(guard.shouldInjectWrapUp(9)).toBe(false);

    // During wrap-up mode, write tools are blocked while read tools or prose can wrap up
    const blockedWrite = guard.checkBeforeToolCall('add_report_block', { blockType: 'narrative' }, 10);
    expect(blockedWrite.action).toBe('block');
  });

  it('enforces per-tool timeout and clears timer cleanly on fast resolution', async () => {
    const fast = await withToolTimeout(async () => 'ok', 200, 'get_current_report');
    expect(fast).toBe('ok');

    vi.useFakeTimers();
    try {
      const slow = withToolTimeout(
        () => new Promise<string>(() => undefined),
        5_000,
        'request_extra_frame',
      );
      const assertion = expect(slow).rejects.toThrow(/超时/);
      await vi.advanceTimersByTimeAsync(5_050);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

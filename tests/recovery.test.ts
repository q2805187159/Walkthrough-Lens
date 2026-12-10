import { describe, expect, it } from 'vitest';
import { reconcileOnStartup } from '../src/background/recovery';
import { makeSnapshot, type RecorderSnapshot } from '../src/state/recorderState';

const uuid = '0190a5e6-0000-7000-8000-000000000001';
const other = '0190a5e6-0000-7000-8000-000000000002';

describe('reconcileOnStartup（SW 冷启动恢复）', () => {
  it('快照 null / idle → none（不动状态）', () => {
    expect(reconcileOnStartup(null, false, null).action).toBe('none');
    expect(reconcileOnStartup(makeSnapshot('idle'), false, null).action).toBe('none');
  });

  it('活动态 + offscreen 活 + engine 同 sessionId → none（续用）', () => {
    const snap = makeSnapshot('recording', uuid);
    const r = reconcileOnStartup(snap, true, { sessionId: uuid, state: 'recording' });
    expect(r.action).toBe('none');
    expect(r.next.state).toBe('recording');
  });

  it('活动态 + offscreen 活 + engine 不匹配（别的会话）→ salvage', () => {
    const snap = makeSnapshot('paused', uuid);
    const r = reconcileOnStartup(snap, true, { sessionId: other, state: 'recording' });
    expect(r.action).toBe('salvage');
    expect(r.next.state).toBe('ready');
    expect(r.next.sessionId).toBe(uuid);
  });

  it('活动态 + offscreen 死（SW 重启期间被杀）：recording/paused/processing → salvage；0 分片 preparing → cancel', () => {
    for (const state of ['recording', 'paused', 'processing'] as const) {
      const snap = makeSnapshot(state, uuid);
      const r = reconcileOnStartup(snap, false, null);
      expect(r.action).toBe('salvage');
      expect(r.next.state).toBe('ready');
    }

    const preparingZeroChunks = reconcileOnStartup(makeSnapshot('preparing', uuid), false, null, 0);
    expect(preparingZeroChunks.action).toBe('cancel');
    expect(preparingZeroChunks.next.state).toBe('cancelled');
    expect(preparingZeroChunks.next.sessionId).toBe(uuid);

    const preparingWithChunks = reconcileOnStartup(makeSnapshot('preparing', uuid), false, null, 2);
    expect(preparingWithChunks.action).toBe('salvage');
    expect(preparingWithChunks.next.state).toBe('ready');
  });

  it('终态快照 → none', () => {
    for (const state of ['ready', 'failed', 'cancelled'] as const) {
      expect(reconcileOnStartup(makeSnapshot(state, uuid), false, null).action).toBe('none');
    }
  });

  it('salvage 快照带 detail 说明来源', () => {
    const r = reconcileOnStartup(makeSnapshot('recording', uuid), false, null);
    expect(r.next.detail).toMatch(/salvage|分片/);
  });

  it('none 时快照原样传递', () => {
    const snap: RecorderSnapshot = makeSnapshot('recording', uuid);
    const r = reconcileOnStartup(snap, true, { sessionId: uuid, state: 'paused' });
    expect(r.next).toEqual(snap);
  });
});

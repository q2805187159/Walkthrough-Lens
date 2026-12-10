import { describe, expect, it, vi } from 'vitest';
import { createSessionStore, type StorageAreaLike } from '../src/state/sessionStore';
import { isValidSnapshot, makeSnapshot } from '../src/state/recorderState';

class FakeArea implements StorageAreaLike {
  store = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return this.store.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.store.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.store.delete(key);
  }
}

const uuid = '0190a5e6-0000-7000-8000-000000000001';

describe('SessionStore（chrome.storage.session 注入版）', () => {
  it('save → load round-trip', async () => {
    const area = new FakeArea();
    const store = createSessionStore(area);
    await store.save(makeSnapshot('recording', uuid));
    const loaded = await store.load();
    expect(loaded?.state).toBe('recording');
    expect(loaded?.sessionId).toBe(uuid);
    expect(typeof loaded?.updatedAt).toBe('number');
  });

  it('clear 后 load 返回 null', async () => {
    const area = new FakeArea();
    const store = createSessionStore(area);
    await store.save(makeSnapshot('recording', uuid));
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it('storage 里坏 JSON → load 返回 null 且不抛（warn 记录）', async () => {
    const area = new FakeArea();
    area.store.set('wl:recorderSnapshot', { state: 'bogus-state', updatedAt: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = createSessionStore(area);
      expect(await store.load()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('isValidSnapshot', () => {
  it('接受合法快照', () => {
    expect(isValidSnapshot(makeSnapshot('idle'))).toBe(true);
  });
  it.each([
    ['state 非法', { state: 'bogus', updatedAt: 1 }],
    ['缺 updatedAt', { state: 'idle' }],
    ['null', null],
    ['字符串', 'idle'],
  ])('拒绝：%s', (_, bad) => {
    expect(isValidSnapshot(bad)).toBe(false);
  });
});

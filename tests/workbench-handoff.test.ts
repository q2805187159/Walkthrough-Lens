import { describe, expect, it } from 'vitest';
import { createWorkbenchHandoff, createWorkbenchHandoffStore } from '../src/shared/workbenchHandoff';

describe('workbench handoff', () => {
  it('persists a session against the window opened by the finish gesture', () => {
    expect(createWorkbenchHandoff('session-1', 42, 123)).toEqual({
      sessionId: 'session-1', windowId: 42, receivedAt: 123,
    });
  });
  it('keeps distinct session handoffs scoped to their target browser window', () => {
    expect(createWorkbenchHandoff('session-a', 42, 123).windowId).not.toBe(createWorkbenchHandoff('session-b', 43, 124).windowId);
  });
});
it('retains the matching completed session until exactly one claimant in its own window reads it', async () => {
  const memory = new Map<string, unknown>();
  const area = {
    get: async (key: string) => memory.get(key),
    set: async (key: string, value: unknown) => { memory.set(key, value); },
    remove: async (key: string) => { memory.delete(key); },
  };
  const sessionId = '017a90b1-cc21-4a82-9470-1afdc21f77f9';
  let isReady = false;
  const store = createWorkbenchHandoffStore(area, async () => isReady);
  await store.offer(sessionId, 22);
  await expect(store.claim(23)).resolves.toBeUndefined();
  await expect(store.claim(22)).resolves.toBeUndefined();
  isReady = true;
  const restored = createWorkbenchHandoffStore(area, async () => isReady);
  const results = await Promise.all([restored.claim(22), restored.claim(22)]);
  expect(results.filter(Boolean)).toEqual([expect.objectContaining({ sessionId, windowId: 22 })]);
});

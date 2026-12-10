import { expect, it, vi } from 'vitest';
import { runStorageHealthCheck } from '../src/background/storageHealthCheck';

it('checks the version and required stores and closes its database', async () => {
  const close = vi.fn();
  const warning = vi.fn();
  const error = vi.fn();
  const db = { version: 5, objectStoreNames: { contains: (name: string) =>
    ['sessions', 'screenshots', 'mediaChunks', 'agentTranscripts', 'agentRuns', 'checkpoints'].includes(name) }, close };
  await runStorageHealthCheck(async () => db, { warn: warning, error });
  expect(warning).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('reports a missing store and old version without interrupting startup', async () => {
  const close = vi.fn();
  const warning = vi.fn();
  const error = vi.fn();
  await expect(runStorageHealthCheck(async () => ({
    version: 3, objectStoreNames: { contains: () => false }, close,
  }), { warn: warning, error })).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalledTimes(6);
  expect(close).toHaveBeenCalledOnce();
});

it('reports an open failure without rejecting startup', async () => {
  const error = vi.fn();
  await expect(runStorageHealthCheck(async () => { throw new Error('unavailable'); },
    { warn: vi.fn(), error })).resolves.toBeUndefined();
  expect(error).toHaveBeenCalledOnce();
});

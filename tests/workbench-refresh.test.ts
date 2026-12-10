import { expect, it, vi } from 'vitest';
import { createRefreshCoordinator } from '../entrypoints/sidepanel/hooks/refreshCoordinator';

it('returns the committed read to its caller even when a later refresh supersedes its UI update', async () => {
  const apply = vi.fn();
  const coordinator = createRefreshCoordinator(apply);
  let completeFirst!: (data: string) => void;
  const first = coordinator.run(() => new Promise<string>((resolve) => { completeFirst = resolve; }));
  const second = coordinator.run(async () => 'newer');
  expect(await second).toBe('newer');
  completeFirst('committed');
  expect(await first).toBe('committed');
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith('newer');
});

it('discards a pending read after its session closes', async () => {
  const apply = vi.fn();
  const coordinator = createRefreshCoordinator(apply);
  let complete!: (data: string) => void;
  const pending = coordinator.run(() => new Promise<string>((resolve) => { complete = resolve; }));
  coordinator.close();
  complete('old session');
  expect(await pending).toBeUndefined();
  expect(apply).not.toHaveBeenCalled();
});

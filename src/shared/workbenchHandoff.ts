export interface PendingWorkbenchHandoff {
  sessionId: string;
  windowId: number;
  receivedAt: number;
}

export function createWorkbenchHandoff(sessionId: string, windowId: number, receivedAt = Date.now()): PendingWorkbenchHandoff {
  return { sessionId, windowId, receivedAt };
}
import { z } from 'zod';
import type { StorageAreaLike } from '../state/sessionStore';

export const WorkbenchHandoffRequestSchema = z.object({ windowId: z.number().int().nonnegative() });
export const WorkbenchHandoffSchema = WorkbenchHandoffRequestSchema.extend({
  sessionId: z.uuid(), receivedAt: z.number().int().nonnegative(),
});


export function createWorkbenchHandoffStore(area: StorageAreaLike, ready: (sessionId: string) => Promise<boolean>) {
  const key = (windowId: number) => 'wl:workbench-handoff:' + windowId;
  let pending: Promise<unknown> = Promise.resolve();
  function serialized<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.catch(() => undefined);
    return result;
  }
  return {
    offer: (sessionId: string, windowId: number) => serialized(() =>
      area.set(key(windowId), createWorkbenchHandoff(sessionId, windowId))),
    claim: (windowId: number) => serialized(async () => {
      const result = WorkbenchHandoffSchema.safeParse(await area.get(key(windowId)));
      if (!result.success || !await ready(result.data.sessionId)) return undefined;
      await area.remove(key(windowId));
      return result.data;
    }),
  };
}

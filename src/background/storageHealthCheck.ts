import { DB_VERSION, openWalkthroughDB } from '../storage/db';

type HealthDatabase = {
  version: number;
  objectStoreNames: { contains(name: string): boolean };
  close(): void;
};

export async function runStorageHealthCheck(
  open: () => Promise<HealthDatabase> = openWalkthroughDB,
  log: Pick<Console, 'warn' | 'error'> = console,
): Promise<void> {
  try {
    const db = await open();
    try {
      if (db.version < DB_VERSION) {
        log.warn('[wl:storage] IndexedDB 版本低于预期，可能需要迁移');
      }
      for (const name of ['sessions', 'screenshots', 'mediaChunks', 'agentTranscripts', 'agentRuns', 'checkpoints']) {
        if (!db.objectStoreNames.contains(name)) {
          log.error(`[wl:storage] 缺少 object store: ${name}`);
        }
      }
    } finally {
      db.close();
    }
  } catch (error) {
    log.error('[wl:storage] 自检失败：', error);
  }
}

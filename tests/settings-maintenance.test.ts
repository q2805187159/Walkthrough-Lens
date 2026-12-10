import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSettingsMaintenance } from '../src/background/settingsMaintenance';
import { createStorage, getSession, openWalkthroughDB, putSession, type Storage } from '../src/storage/db';
import type { KeyValueStorage } from '../src/storage/kvStorage';
import { WalkthroughSessionSchema } from '../src/types/schema';

let storage: Storage;

beforeEach(async () => {
  storage = createStorage(await openWalkthroughDB());
});

afterEach(async () => {
  storage.db.close();
  await new Promise((done) => { indexedDB.deleteDatabase('walkthrough-lens').onsuccess = done; });
});

const oldId = '00000000-0000-4000-8000-000000000041';

async function putOldSession(status: 'ready' | 'recording' | 'paused') {
  await putSession(storage, WalkthroughSessionSchema.parse({
    id: oldId, title: 'Test', mode: 'screen', startedAt: 1, durationMs: 0,
    status, outputTemplateId: 'builtin:walkthrough-review',
    pageContext: { url: 'https://example.test', viewport: { width: 800, height: 600 } },
  }));
}

function fixture() {
  const values = new Map<string, unknown>([
    ['wl:settings', { retentionDays: 7, theme: 'dark' }],
    ['wl:modelProfiles', []],
    ['wl:outputTemplates', []],
    ['other', true],
  ]);
  const preferences: KeyValueStorage = {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
  const clearWhisper = vi.fn(async () => true);
  const maintain = createSettingsMaintenance({ getStorage: async () => storage, preferences, clearWhisper });
  return { maintain, clearWhisper, values };
}

describe('settings data maintenance', () => {
  it('preserves credentials and cache if clearing active recordings fails', async () => {
    const { maintain, clearWhisper, values } = fixture();
    await putOldSession('recording');
    expect(await maintain('clear')).toMatchObject({ ok: false });
    expect(values.has('wl:settings')).toBe(true);
    expect(await getSession(storage, oldId)).toBeDefined();
    expect(clearWhisper).not.toHaveBeenCalled();
  });

  it('preserves expired sessions that are still paused', async () => {
    const { maintain } = fixture();
    await putOldSession('paused');
    expect(await maintain('purge')).toEqual({ ok: true, removed: 0 });
    expect(await maintain('clear')).toMatchObject({ ok: false });
    expect(await getSession(storage, oldId)).toBeDefined();
  });

  it('purges expired sessions and clears only the extension-owned local keys', async () => {
    const { maintain, clearWhisper, values } = fixture();
    await putOldSession('ready');
    expect(await maintain('purge')).toEqual({ ok: true, removed: 1 });
    expect(await getSession(storage, oldId)).toBeUndefined();
    expect(await maintain('clear')).toEqual({ ok: true });
    expect([...values]).toEqual([['other', true]]);
    expect(clearWhisper).toHaveBeenCalledOnce();
  });

  it('clearSessions removes all recordings and reports while preserving model keys, settings, and Skills', async () => {
    const { maintain, clearWhisper, values } = fixture();
    await putOldSession('ready');
    expect(await maintain('clearSessions')).toEqual({ ok: true });
    expect(await getSession(storage, oldId)).toBeUndefined();
    expect(values.get('wl:settings')).toEqual({ retentionDays: 7, theme: 'dark' });
    expect(values.has('wl:modelProfiles')).toBe(true);
    expect(values.has('wl:outputTemplates')).toBe(true);
    expect(clearWhisper).not.toHaveBeenCalled();
  });
});

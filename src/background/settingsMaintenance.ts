import { z } from 'zod';
import { clearAllData, getStorageEstimate, purgeSessionsOlderThan, type Storage } from '../storage/db';
import type { KeyValueStorage } from '../storage/kvStorage';
import { getSettings, LEGACY_PRIVACY_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../storage/settings';

export const StorageMaintenanceRequestSchema = z.object({
  action: z.enum(['estimate', 'purge', 'clearSessions', 'clear']),
});
type Action = z.infer<typeof StorageMaintenanceRequestSchema>['action'];

interface SettingsMaintenanceDeps {
  getStorage(): Promise<Storage>;
  preferences: KeyValueStorage;
  clearWhisper(): Promise<boolean>;
}

const OWNED_KEYS = [
  SETTINGS_STORAGE_KEY,
  LEGACY_PRIVACY_STORAGE_KEY,
  'wl:micGranted',
  'wl:modelProfiles',
  'wl:modelRoles',
  'wl:modelRolesEnabled',
  'wl:outputTemplates',
] as const;

export async function clearSessionsOnly(storage: Storage): Promise<void> {
  await clearAllData(storage);
}

export function createSettingsMaintenance({ getStorage, preferences, clearWhisper }: SettingsMaintenanceDeps) {
  return async (action: Action) => {
    try {
      const storage = await getStorage();
      if (action === 'estimate') return { ok: true, ...await getStorageEstimate(storage) };
      if (action === 'purge') {
        const { retentionDays } = await getSettings(preferences);
        const removed = await purgeSessionsOlderThan(storage, retentionDays);
        return { ok: true, removed: removed.length };
      }
      if (action === 'clearSessions') {
        await clearSessionsOnly(storage);
        return { ok: true };
      }
      await clearAllData(storage);
      await Promise.all([...OWNED_KEYS.map((key) => preferences.remove(key)), clearWhisper()]);
      return { ok: true };
    } catch (error) {
      const isRecording = error instanceof Error && error.message.includes('仍有录制或处理中会话');
      return { ok: false, error: isRecording ? '请先完成录制或整理，再清除本地数据。' : '本地数据维护失败，请重试。' };
    }
  };
}

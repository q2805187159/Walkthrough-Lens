import { getSettings, SETTINGS_STORAGE_KEY, type Settings } from '../storage/settings';

export type ExtensionTheme = Settings['theme'];
export type ResolvedTheme = 'light' | 'dark';

function systemPrefersDark(): boolean {
  return typeof globalThis.matchMedia === 'function'
    ? globalThis.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

export function resolveThemePreference(
  theme: ExtensionTheme,
  prefersDark = systemPrefersDark(),
): ResolvedTheme {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

export function applyThemePreference(
  theme: ExtensionTheme,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
  prefersDark = systemPrefersDark(),
): ResolvedTheme {
  const resolved = resolveThemePreference(theme, prefersDark);
  if (root) {
    root.dataset.theme = resolved;
    root.classList.toggle('dark', resolved === 'dark');
    root.style.colorScheme = resolved;
  }
  return resolved;
}

export interface SubscribeThemeOptions {
  overrideTheme?: ResolvedTheme;
}

/**
 * 统一订阅扩展全局主题偏好：读取 `getSettings().theme`，同步写入
 * `document.documentElement.dataset.theme`、`.dark` class 与 `colorScheme`，
 * 并实时监听 `chrome.storage.onChanged` 与系统 `prefers-color-scheme` 变更。
 */
export function subscribeExtensionTheme(
  onChange?: (resolved: ResolvedTheme) => void,
  options: SubscribeThemeOptions = {},
): () => void {
  if (options.overrideTheme) {
    const resolved = applyThemePreference(options.overrideTheme);
    onChange?.(resolved);
    return () => undefined;
  }

  let active = true;
  let currentPref: ExtensionTheme = 'system';
  const media =
    typeof globalThis.matchMedia === 'function'
      ? globalThis.matchMedia('(prefers-color-scheme: dark)')
      : undefined;

  const apply = (pref: ExtensionTheme) => {
    if (!active) return;
    currentPref = pref;
    const resolved = applyThemePreference(pref, undefined, media?.matches ?? false);
    onChange?.(resolved);
  };

  const syncFromStorage = () => {
    void getSettings()
      .then(({ theme }) => apply(theme))
      .catch(() => apply('system'));
  };

  const handleMediaChange = () => {
    if (currentPref === 'system') apply('system');
  };

  const handleStorageChange = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area === 'local' && SETTINGS_STORAGE_KEY in changes) {
      syncFromStorage();
    }
  };

  syncFromStorage();
  media?.addEventListener('change', handleMediaChange);
  const storageOnChanged = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.onChanged;
  storageOnChanged?.addListener(handleStorageChange);

  return () => {
    active = false;
    media?.removeEventListener('change', handleMediaChange);
    storageOnChanged?.removeListener(handleStorageChange);
  };
}

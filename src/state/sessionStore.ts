/**
 * 录制状态快照持久化（用户 Stage 2 指令 §1：防 SW 30s 休眠丢状态）。
 *
 * StorageAreaLike 抽象 chrome.storage.session（测试注入内存版）。
 * 每次 transition 后调用 save；SW 冷启动时 load + reconcileOnStartup。
 */
import { isValidSnapshot, type RecorderSnapshot } from './recorderState';

export interface StorageAreaLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

const KEY = 'wl:recorderSnapshot';

/**
 * chrome.storage.session 适配（浏览器环境）。
 *
 * 直接使用 @types/chrome 的 StorageArea 类型——Stage 2 真机 bug 的根因是手写了
 * 错误的签名（set(key, value) 两参），真 Chrome 抛「No matching signature」。
 * 真实 API：set(items: object) / get(key) → { [key]: value } / remove(key)。
 */
export function sessionArea(): StorageAreaLike {
  const chromeApi = (globalThis as unknown as { chrome?: typeof chrome }).chrome;
  const area = chromeApi?.storage?.session;
  if (!area) {
    throw new Error('[wl:session-store] chrome.storage.session 不可用（非扩展环境？）');
  }
  return {
    async get(key: string) {
      const result = await area.get(key);
      return result[key];
    },
    async set(key: string, value: unknown) {
      await area.set({ [key]: value });
    },
    async remove(key: string) {
      await area.remove(key);
    },
  };
}

export interface SessionStore {
  save(snapshot: RecorderSnapshot): Promise<void>;
  load(): Promise<RecorderSnapshot | null>;
  clear(): Promise<void>;
}

export function createSessionStore(area: StorageAreaLike = sessionArea()): SessionStore {
  return {
    async save(snapshot) {
      await area.set(KEY, snapshot);
    },
    async load() {
      const raw = await area.get(KEY);
      if (raw === undefined || raw === null) return null;
      if (!isValidSnapshot(raw)) {
        console.warn('[wl:session-store] storage 中的快照不合法，忽略（视为无活动录制）');
        return null;
      }
      return raw;
    },
    async clear() {
      await area.remove(KEY);
    },
  };
}

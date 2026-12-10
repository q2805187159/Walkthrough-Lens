/**
 * chrome.storage.local 的最小 KV 抽象（用户 Stage 1 指令 §5）。
 * 生产实现惰性读 globalThis.chrome；测试注入内存版（KeyValueStorage 接口）。
 */

export interface KeyValueStorage {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
}

interface ChromeLikeStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

/** chrome.storage.local 适配（浏览器扩展环境）。 */
const localStorageAdapter: KeyValueStorage = {
  async get<T>(key: string): Promise<T | undefined> {
    const area = getChromeArea();
    const result = await area.get(key);
    return result[key] as T | undefined;
  },
  async set<T>(key: string, value: T): Promise<void> {
    await getChromeArea().set({ [key]: value });
  },
  async remove(key: string): Promise<void> {
    await getChromeArea().remove(key);
  },
};

export function chromeLocalKeyValueStorage(): KeyValueStorage {
  return localStorageAdapter;
}

const pendingWrites = new WeakMap<KeyValueStorage, Map<string, Promise<void>>>();

export async function withStorageLock<T>(
  storage: KeyValueStorage,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (storage === localStorageAdapter && globalThis.navigator?.locks) {
    return navigator.locks.request(key, operation);
  }
  const writes = pendingWrites.get(storage) ?? new Map<string, Promise<void>>();
  pendingWrites.set(storage, writes);
  const result = (writes.get(key) ?? Promise.resolve()).then(operation);
  const settled = result.then(() => undefined, () => undefined);
  writes.set(key, settled);
  try {
    return await result;
  } finally {
    if (writes.get(key) === settled) writes.delete(key);
  }
}

function getChromeArea(): ChromeLikeStorageArea {
  // 真实类型 chrome.storage.StorageArea（@types/chrome）——手写签名是 Stage 2 真机
  // 「No matching signature」系列 bug 的共同根因，统一改用真实类型让编译器守住。
  const chromeApi = (globalThis as unknown as { chrome?: typeof chrome }).chrome;
  const area = chromeApi?.storage?.local;
  if (!area) throw new Error('[wl:kv] chrome.storage.local 不可用（非扩展环境？）');
  // StorageArea 的真实签名与本接口形状一致（get(key)→{[key]:v} / set(items) / remove(key)）。
  return area as unknown as ChromeLikeStorageArea;
}

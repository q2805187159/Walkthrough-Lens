export const LOCAL_WHISPER_MODEL_ID = 'Xenova/whisper-tiny';
export const LOCAL_WHISPER_CACHE_KEY = 'walkthrough-lens-whisper-cache';
const MODEL_CACHE_MARKER = 'https://walkthrough-lens.invalid/whisper-cache/whisper-tiny-q8';

export interface BrowserCacheStorage {
  delete(cacheName: string): Promise<boolean>;
}

export async function getLocalWhisperCacheStatus(
  storage: Pick<CacheStorage, 'has' | 'match'> = caches,
) {
  const present = await storage.has(LOCAL_WHISPER_CACHE_KEY);
  const marker = present ? await storage.match(MODEL_CACHE_MARKER, { cacheName: LOCAL_WHISPER_CACHE_KEY }) : undefined;
  return { ok: true, present, ready: await marker?.text() === LOCAL_WHISPER_MODEL_ID };
}

export async function markLocalWhisperCacheReady(
  storage: { open(name: string): Promise<Pick<Cache, 'put'>> } = caches,
) {
  const modelCache = await storage.open(LOCAL_WHISPER_CACHE_KEY);
  await modelCache.put(MODEL_CACHE_MARKER, new Response(LOCAL_WHISPER_MODEL_ID));
}

export async function clearLocalWhisperCache(cacheStorage: BrowserCacheStorage = caches): Promise<boolean> {
  return cacheStorage.delete(LOCAL_WHISPER_CACHE_KEY);
}

import { useEffect, useState } from 'react';
import { createStorage, getSession, listMediaChunks, openWalkthroughDB, type MediaChunkRecord } from '../../../src/storage/db';
import { mergeChunksToBlob } from '../../../src/media/blobMerge';
import type { WalkthroughSession } from '../../../src/types/schema';
import { useBlobUrl } from './useBlobUrl';

interface SessionRecording {
  sessionId: string;
  session?: WalkthroughSession;
  blob?: Blob;
  clock: Pick<MediaChunkRecord, 'seq' | 'timestampMs'>[];
}

const emptyClock: SessionRecording['clock'] = [];

export function useSessionRecording(sessionId: string, enabled: boolean) {
  const [current, setCurrent] = useState<SessionRecording>();
  const alreadyLoadedForSession = current?.sessionId === sessionId;

  useEffect(() => {
    if (!enabled || alreadyLoadedForSession) return;
    let mounted = true;
    void (async () => {
      const storage = createStorage(await openWalkthroughDB());
      try {
        const [chunks, session] = await Promise.all([
          listMediaChunks(storage, sessionId, 'av'),
          getSession(storage, sessionId),
        ]);
        if (!mounted) return;
        const blob = chunks.length > 0 ? mergeChunksToBlob(chunks).blob : undefined;
        const clock = chunks.map(({ seq, timestampMs }) => ({ seq, timestampMs }));
        setCurrent({ sessionId, session, blob, clock });
      } finally {
        storage.db.close();
      }
    })().catch(() => {
      if (mounted) setCurrent({ sessionId, clock: emptyClock });
    });
    return () => { mounted = false; };
  }, [sessionId, enabled, alreadyLoadedForSession]);

  // 缓存视频 Blob 与 URL 直到 sessionId 变更，开关抽屉不重复拼接数十 MB 分片
  const recording = current?.sessionId === sessionId ? current : undefined;
  const url = useBlobUrl(recording?.blob);
  return {
    url,
    blob: recording?.blob,
    recording,
    loading: enabled && (!recording || Boolean(recording.blob && !url)),
  };
}

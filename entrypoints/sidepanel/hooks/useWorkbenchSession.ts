import { useEffect, useRef, useState } from 'react';
import {
  createStorage,
  deleteScreenshot,
  getSession,
  listChatMessagesBySession,
  listDocumentsBySession,
  listEventsBySession,
  listItemsBySession,
  listScreenshotsBySession,
  listTranscriptsBySession,
  openWalkthroughDB,
  putGeneratedDocument,
  updateTranscriptSegment,
  type ScreenshotRecord,
  type Storage,
} from '../../../src/storage/db';
import type {
  CapturedEvent,
  ChatMessage,
  GeneratedDocument,
  StructuredItem,
  TranscriptSegment,
  WalkthroughSession,
} from '../../../src/types/schema';
import { makeEnvelope } from '../../../src/shared/protocol';
import { createRefreshCoordinator } from './refreshCoordinator';

export interface SessionArtifacts {
  events: CapturedEvent[];
  transcripts: TranscriptSegment[];
  frames: ScreenshotRecord[];
}

interface WorkbenchData extends SessionArtifacts {
  storage?: Storage;
  session?: WalkthroughSession;
  items: StructuredItem[];
  document?: GeneratedDocument;
  messages: ChatMessage[];
}

const empty: WorkbenchData = { items: [], messages: [], events: [], transcripts: [], frames: [] };

async function readData(storage: Storage, sessionId: string): Promise<WorkbenchData> {
  const [session, items, documents, messages, events, transcripts, frames] = await Promise.all([
    getSession(storage, sessionId),
    listItemsBySession(storage, sessionId),
    listDocumentsBySession(storage, sessionId),
    listChatMessagesBySession(storage, sessionId),
    listEventsBySession(storage, sessionId),
    listTranscriptsBySession(storage, sessionId),
    listScreenshotsBySession(storage, sessionId),
  ]);
  return { storage, session, items, document: documents[0], messages, events, transcripts, frames };
}

export function useWorkbenchSession(sessionId: string, onStatus: (value: string) => void) {
  const [state, setState] = useState<WorkbenchData>(empty);
  const [busy, setBusy] = useState(false);
  const connection = useRef<Storage>(undefined);
  const lock = useRef(false);
  const coordinator = useRef<ReturnType<typeof createRefreshCoordinator<WorkbenchData>>>(undefined);

  useEffect(() => {
    let mounted = true;
    let opened: Storage | undefined;
    const reads = createRefreshCoordinator<WorkbenchData>((data) => {
      setState(data);
    });
    void (async () => {
      opened = createStorage(await openWalkthroughDB());
      if (!mounted) {
        opened.db.close();
        return;
      }
      connection.current = opened;
      coordinator.current = reads;
      await reads.run(() => readData(opened!, sessionId));
    })().catch(() => {
      if (mounted) onStatus('无法读取工作台数据');
    });
    return () => {
      mounted = false;
      reads.close();
      connection.current = undefined;
      coordinator.current = undefined;
      opened?.db.close();
    };
  }, [sessionId, onStatus]);

  async function refresh() {
    const storage = connection.current;
    const reads = coordinator.current;
    if (!storage || !reads) return;
    return reads.run(() => readData(storage, sessionId));
  }

  async function mutate(work: (storage: Storage) => Promise<void>) {
    const storage = connection.current;
    if (!storage || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work(storage);
      await refresh();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '操作未完成，请重试');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function addFrame(timestampMs: number) {
    return mutate(async () => {
      const result: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'request-extra-frame', { sessionId, timestampMs }),
      );
      if (
        !result ||
        typeof result !== 'object' ||
        !('screenshotId' in result) ||
        typeof result.screenshotId !== 'string'
      ) {
        const message =
          result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
            ? result.error
            : '未能截取当前帧';
        throw new Error(message);
      }
      onStatus('已截取当前帧并加入图库');
    });
  }

  function removeFrame(screenshotId: string) {
    return mutate(async (storage) => {
      await deleteScreenshot(storage, screenshotId);
      onStatus('已删除该关键帧');
    });
  }

  function editTranscript(segmentId: string, text: string) {
    return mutate(async (storage) => {
      const updated = await updateTranscriptSegment(storage, segmentId, text);
      if (!updated) throw new Error('该转写片段已不存在');
      onStatus('转写文案已更新');
    });
  }

  function restoreVersion(versionNumber: number) {
    return mutate(async (storage) => {
      const currentDoc = state.document;
      if (!currentDoc) return;
      const target = currentDoc.versions.find((entry) => entry.version === versionNumber);
      if (!target) throw new Error('目标版本不存在');
      const nextVersion = currentDoc.currentVersion + 1;
      const now = Date.now();
      await putGeneratedDocument(storage, {
        ...currentDoc,
        markdown: target.markdown,
        reportJson: target.reportJson,
        currentVersion: nextVersion,
        updatedAt: now,
        versions: [
          ...currentDoc.versions,
          {
            version: nextVersion,
            markdown: target.markdown,
            reportJson: target.reportJson,
            createdAt: now,
            summary: `恢复自 v${versionNumber}`,
          },
        ],
      });
      onStatus(`已恢复 v${versionNumber} 为最新版本 v${nextVersion}`);
    });
  }

  return {
    ...state,
    refresh,
    busy,
    addFrame,
    removeFrame,
    editTranscript,
    restoreVersion,
  };
}

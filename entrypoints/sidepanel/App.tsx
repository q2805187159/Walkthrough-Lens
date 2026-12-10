import { useEffect, useState } from 'react';
import { Settings as SettingsIcon } from 'lucide-react';
import {
  createStorage,
  listDocumentsBySession,
  listScreenshotsBySession,
  listSessions,
  openWalkthroughDB,
  renameReadySession,
} from '../../src/storage/db';
import { makeEnvelope, parseEnvelope } from '../../src/shared/protocol';
import { AsrProgressSchema, type AsrProgress } from '../../src/shared/analysisProtocol';
import { resolveScreenshotPresentation } from '../../src/shared/screenshotPresentation';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import { WorkbenchHandoffSchema } from '../../src/shared/workbenchHandoff';
import type { WalkthroughSession } from '../../src/types/schema';
import { Workbench } from './Workbench';
import { SessionHistory, type StorageEstimateSummary } from './components/SessionHistory';

const shellClasses =
  'flex min-h-screen min-w-0 flex-col bg-[var(--surface-0)] text-[var(--text-primary)]';

export function SidepanelApp() {
  const [sessions, setSessions] = useState<WalkthroughSession[]>([]);
  const [reportSessionIds, setReportSessionIds] = useState<Set<string>>(() => new Set());
  const [frameCounts, setFrameCounts] = useState<Record<string, number>>({});
  const [hasConfiguredModel, setHasConfiguredModel] = useState(true);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateSummary>();
  const [selectedId, setSelectedId] = useState<string>();
  const [handoffId, setHandoffId] = useState<string>();
  const [progress, setProgress] = useState<AsrProgress>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => subscribeExtensionTheme(), []);

  useEffect(() => {
    let active = true;
    let refreshRevision = 0;
    const getWindow = chrome.windows.getCurrent();

    const refreshEnvMeta = () => {
      void chrome.runtime
        .sendMessage(makeEnvelope('wl/panel', 'list-model-profiles', {}))
        .then((raw: unknown) => {
          if (!active || !Array.isArray(raw)) return;
          setHasConfiguredModel(
            raw.some((item) => Boolean(item && typeof item === 'object' && (item as { builtIn?: boolean }).builtIn !== true)),
          );
        })
        .catch(() => undefined);
      void chrome.runtime
        .sendMessage(makeEnvelope('wl/panel', 'settings-storage-maintenance', { action: 'estimate' }))
        .then((raw: unknown) => {
          if (!active || !raw || typeof raw !== 'object') return;
          const est = raw as { ok?: boolean; usage?: number; quota?: number; estimate?: { usage?: number; quota?: number } };
          const usage = est.estimate?.usage ?? est.usage;
          const quota = est.estimate?.quota ?? est.quota;
          if (typeof usage === 'number' && typeof quota === 'number') {
            setStorageEstimate({ usage, quota });
          }
        })
        .catch(() => undefined);
    };

    const settingsChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === 'local' && changes['wl:modelProfiles']) refreshEnvMeta();
      if (area === 'session') {
        void getWindow.then(({ id }) => {
          if (id !== undefined && changes['wl:open-recent:' + id]) void openRecent(id);
        });
      }
    };

    async function openRecent(windowId: number) {
      const key = 'wl:open-recent:' + windowId;
      const request = WorkbenchHandoffSchema.safeParse((await chrome.storage.session.get(key))[key]);
      if (!request.success || request.data.windowId !== windowId || !active) return;
      const storage = createStorage(await openWalkthroughDB());
      try {
        const list = (await listSessions(storage)).filter(({ status }) => status === 'ready');
        const latest = WorkbenchHandoffSchema.safeParse(
          (await chrome.storage.session.get(key))[key],
        );
        if (
          !active ||
          !latest.success ||
          latest.data.receivedAt !== request.data.receivedAt ||
          latest.data.sessionId !== request.data.sessionId ||
          !list.some(({ id }) => id === request.data.sessionId)
        ) {
          return;
        }
        setSessions(list);
        setHandoffId(undefined);
        setSelectedId(request.data.sessionId);
        await chrome.storage.session.remove(key);
      } finally {
        storage.db.close();
      }
    }

    async function refresh(claim: boolean) {
      const request = ++refreshRevision;
      const storage = createStorage(await openWalkthroughDB());
      try {
        const list = (await listSessions(storage)).filter(({ status }) => status === 'ready');
        const meta = await Promise.all(
          list.map(async ({ id }) => {
            const [docs, frames] = await Promise.all([
              listDocumentsBySession(storage, id),
              listScreenshotsBySession(storage, id),
            ]);
            return {
              id,
              hasReport: docs.length > 0,
              frameCount: resolveScreenshotPresentation(frames).length,
            };
          }),
        );
        if (!active || request !== refreshRevision) return;
        setSessions(list);
        setReportSessionIds(new Set(meta.filter((m) => m.hasReport).map((m) => m.id)));
        setFrameCounts(Object.fromEntries(meta.map((m) => [m.id, m.frameCount])));
        refreshEnvMeta();
        if (!claim) return;
        const { id } = await getWindow;
        if (id === undefined || !active) return;
        const raw: unknown = await chrome.runtime.sendMessage(
          makeEnvelope('wl/panel', 'claim-workbench-handoff', { windowId: id }),
        );
        const handoff = WorkbenchHandoffSchema.safeParse(raw);
        if (active && handoff.success) {
          setHandoffId(handoff.data.sessionId);
          setSelectedId(handoff.data.sessionId);
        }
      } finally {
        storage.db.close();
      }
    }

    const sync = (claim: boolean) =>
      void refresh(claim).catch(() => {
        if (active) setError('无法读取本地会话');
      });

    const listener = (raw: unknown, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id) return undefined;
      try {
        const event = parseEnvelope(raw);
        if (
          sender.url === chrome.runtime.getURL('offscreen.html') &&
          event.channel === 'wl/media' &&
          event.type === 'asr-progress'
        ) {
          const value = AsrProgressSchema.safeParse(event.payload);
          if (value.success) setProgress(value.data);
        }
        if (
          sender.url === chrome.runtime.getURL('background.js') &&
          event.channel === 'wl/panel' &&
          ['session-ready', 'session-salvaged'].includes(event.type)
        ) {
          sync(true);
        }
      } catch {
        // Ignore unrelated extension messages.
      }
      return undefined;
    };

    const focused = () => sync(true);
    sync(true);
    void getWindow.then(({ id }) => {
      if (id !== undefined) void openRecent(id);
    });
    chrome.runtime.onMessage.addListener(listener);
    chrome.storage.onChanged.addListener(settingsChanged);
    window.addEventListener('focus', focused);
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(listener);
      chrome.storage.onChanged.removeListener(settingsChanged);
      window.removeEventListener('focus', focused);
    };
  }, [revision]);

  function openSession(id?: string) {
    setError('');
    setHandoffId(undefined);
    setSelectedId(id);
    if (!id) setRevision((current) => current + 1);
  }

  async function rename(sessionId: string, rawTitle: string) {
    const title = rawTitle.trim();
    if (!title) return;
    setError('');
    const storage = createStorage(await openWalkthroughDB());
    try {
      if (!(await renameReadySession(storage, sessionId, title))) throw new Error('会话已经变更');
      setSessions((values) =>
        values.map((session) => (session.id === sessionId ? { ...session, title } : session)),
      );
    } catch {
      setError('重命名失败，请重试');
    } finally {
      storage.db.close();
    }
  }

  async function remove(session: WalkthroughSession) {
    setError('');
    try {
      const result: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'delete-history-session', { sessionId: session.id }),
      );
      if (result !== true) throw new Error('active');
      setSessions((values) => values.filter(({ id }) => id !== session.id));
      setReportSessionIds((prev) => {
        if (!prev.has(session.id)) return prev;
        const next = new Set(prev);
        next.delete(session.id);
        return next;
      });
      setFrameCounts((prev) => {
        const next = { ...prev };
        delete next[session.id];
        return next;
      });
      setRevision((current) => current + 1);
    } catch {
      setError('无法删除此会话，请先结束录制或整理');
    }
  }

  const selected = sessions.find(({ id }) => id === selectedId);
  if (selected) {
    return (
      <main className={shellClasses}>
        {error && (
          <p className="p-2 text-xs text-[var(--danger-text)]" role="alert">
            {error}
          </p>
        )}
        <Workbench
          key={selected.id}
          sessionId={selected.id}
          title={selected.title}
          onBack={() => openSession()}
          onRename={(title) => void rename(selected.id, title)}
          handoff={handoffId === selected.id}
          asrProgress={progress?.sessionId === selected.id ? progress : undefined}
          onAnalysisStart={() => setProgress(undefined)}
          onAnalysisProcessed={() => setRevision((value) => value + 1)}
        />
      </main>
    );
  }

  return (
    <main className={`${shellClasses} gap-3 p-3`}>
      <header className="sticky top-0 z-10 flex items-center gap-2 bg-[var(--surface-0)] pb-2">
        <h1 className="mr-auto text-base font-semibold tracking-tight">Walkthrough Lens</h1>
        <button
          type="button"
          aria-label="打开设置"
          className="btn btn-ghost btn-icon btn-sm"
          onClick={() => void chrome.runtime.openOptionsPage()}
        >
          <SettingsIcon size={17} />
        </button>
      </header>
      <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-1)] px-3 py-2 text-xs text-[var(--text-secondary)]">
        <summary className="cursor-pointer font-medium text-[var(--text-primary)]">新建录制</summary>
        <p className="pt-1.5">点击工具栏中的 Walkthrough Lens 图标，或按 Alt+Shift+R 即可开始录屏走查。</p>
      </details>
      {error && (
        <p role="alert" className="text-xs text-[var(--danger-text)]">
          {error}
        </p>
      )}
      <SessionHistory
        sessions={sessions}
        processedSessionIds={reportSessionIds}
        frameCounts={frameCounts}
        hasConfiguredModel={hasConfiguredModel}
        storageEstimate={storageEstimate}
        onOpen={openSession}
        onRename={(session, title) => void rename(session.id, title)}
        onDelete={(session) => void remove(session)}
      />
    </main>
  );
}

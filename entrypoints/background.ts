import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { createBackgroundWiring } from '../src/background/wiring';
import { chromeRuntime } from '../src/background/offscreenManager';
import { sessionArea } from '../src/state/sessionStore';
import { cancelSessionArtifacts, createStorage, deleteSessionCascade, getSession, listEventsBySession, listMediaChunks, listScreenshotsBySession, listTranscriptsBySession, openWalkthroughDB, putSession, putSessionEvents, setSessionStartedAt } from '../src/storage/db';
import { makeEnvelope, parseEnvelope } from '../src/shared/protocol';
import { listAsrProfiles, resolveAsrDefaults, transcribeCloudSession } from '../src/background/analysisCloud';
import { createModelProxy } from '../src/background/modelProxy';
import { listModelProfiles } from '../src/storage/modelProfiles';
import { createWorkbenchService } from '../src/background/workbench';
import { alignWorkbenchEvents } from '../src/background/workbenchEvidence';
import { createWorkbenchStreamHandler } from '../src/background/workbenchStream';
import { getSettings } from '../src/storage/settings';
import { chromeLocalKeyValueStorage } from '../src/storage/kvStorage';
import { createSettingsMaintenance } from '../src/background/settingsMaintenance';
import { createSettingsAsrTest } from '../src/background/settingsAsr';
import { clearLocalWhisperCache, getLocalWhisperCacheStatus } from '../src/asr/whisperCache';
import { listOutputTemplates } from '../src/ai/outputTemplates';
import { runStorageHealthCheck } from '../src/background/storageHealthCheck';

/**
 * L1 Background Service Worker 入口（薄壳）。
 *
 * 全部装配逻辑在 src/background/wiring.ts——那是在 Node 中用 fake-browser 端到端
 * 测过的真实代码（tests/wiring.test.ts）。本文件只负责把 wxt/browser + chrome
 * 的真实 API 绑定进去。MV3 纪律：零跨生命周期业务态（快照/micGranted 落
 * storage.session；dbPromise 是 IDB 句柄幂等缓存，丢失无副作用）。
 */
export default defineBackground(() => {
  void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const hasPermission = (origin: string) => chrome.permissions.contains({ origins: [origin] });
  const modelProxy = createModelProxy({
    profiles: listModelProfiles,
    hasPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
  });
  const workbench = createWorkbenchService({
    modelProxy,
    sessions: { get: async (id) => getSession(createStorage(await openDb()), id) },
    sessionStorage: sessionArea(),
    hasPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
    privacySettings: { get: (keys) => chrome.storage.local.get(keys) },
  });
  const wiring = createBackgroundWiring(
    {
      extensionId: chrome.runtime.id,
      sessionStorage: sessionArea(),
      localStorage: chromeLocalKeyValueStorage(),
      runtime: chromeRuntime(),
      sendMessage: (env) => browser.runtime.sendMessage(env) as Promise<unknown>,
      queryActiveTab: async () => {
        const [active] = await browser.tabs.query({ active: true, currentWindow: true });
        return active ?? {};
      },
      getTab: (tabId) => browser.tabs.get(tabId),
      getTabCaptureStreamId: (tabId) => browser.tabCapture.getMediaStreamId({ targetTabId: tabId }),
      getRecordingTemplateId: async () => (await getSettings()).defaultOutputTemplateId,
      getOutputTemplates: listOutputTemplates,
      settings: {
        maintain: createSettingsMaintenance({
          getStorage: async () => createStorage(await openDb()),
          preferences: chromeLocalKeyValueStorage(),
          clearWhisper: clearLocalWhisperCache,
        }),
        testAsr: createSettingsAsrTest({ hasPermission }),
        cacheStatus: getLocalWhisperCacheStatus,
        clearCache: clearLocalWhisperCache,
      },
      autoOpenWorkbench: async () => (await getSettings()).autoOpenSidePanelOnFinish,
      openWorkbench: (windowId) => chrome.sidePanel.open({ windowId }),
      getSenderWindowId: async (sender) => {
        if (!sender.documentId) return undefined;
        const [context] = await chrome.runtime.getContexts({
          documentIds: [sender.documentId], contextTypes: ['POPUP', 'SIDE_PANEL', 'TAB'],
        });
        return context && context.windowId >= 0 ? context.windowId : undefined;
      },
      sendToTab: (tabId, env) => browser.tabs.sendMessage(tabId, env, { frameId: 0 }),
      openExtensionPage: async (path) => {
        await browser.tabs.create({ url: chrome.runtime.getURL(path) });
      },
      openCapturePickerPage: async (path) => (await chrome.tabs.create({ url: chrome.runtime.getURL(path) })).id,
      // On Windows the hidden recording document cannot reliably select a native application window.
      preferVisibleDisplayCapture: navigator.userAgent.includes('Windows'),
      requestViewportFromTab: async (tabId) => {
        const response: unknown = await browser.tabs.sendMessage(
          tabId,
          makeEnvelope('wl/capsule', 'get-viewport', {}),
          { frameId: 0 },
        );
        const env = parseEnvelope(response);
        if (env.channel === 'wl/capsule' && env.type === 'viewport') return env.payload;
      },
      userAgent: navigator.userAgent,
    },
    {
      create: async (s) => {
        await putSession(createStorage(await openDb()), s);
      },
      get: async (id) => getSession(createStorage(await openDb()), id),
      update: async (s) => {
        await putSession(createStorage(await openDb()), s);
      },
      setStartedAt: async (sessionId, startedAt) => setSessionStartedAt(createStorage(await openDb()), sessionId, startedAt),
      saveEvents: async (sessionId, events) => putSessionEvents(createStorage(await openDb()), sessionId, events),
      cancel: async (sessionId) => cancelSessionArtifacts(createStorage(await openDb()), sessionId),
      deleteHistory: async (sessionId) => deleteSessionCascade(createStorage(await openDb()), sessionId),
      countChunks: async (sessionId) => (await listMediaChunks(createStorage(await openDb()), sessionId)).length,
    },
    // salvage 时长估计：按分片时间戳跨度。
    async (sessionId) => {
      const chunks = await listMediaChunks(createStorage(await openDb()), sessionId);
      const first = chunks[0];
      const last = chunks.at(-1);
      return first && last ? Math.max(0, last.timestampMs - first.timestampMs) : 0;
    },
    {
      listProfiles: listAsrProfiles,
      defaults: resolveAsrDefaults,
      loadEvidence: async (sessionId) => {
        const storage = createStorage(await openDb());
        const [session, events, chunks] = await Promise.all([
          getSession(storage, sessionId), listEventsBySession(storage, sessionId),
          listMediaChunks(storage, sessionId, 'av'),
        ]);
        if (!session) throw new Error('录制会话已不存在');
        return alignWorkbenchEvents(events, chunks, session);
      },
      hasArtifacts: async (sessionId) => {
        const storage = createStorage(await openDb());
        const [frames, transcripts, micChunks] = await Promise.all([
          listScreenshotsBySession(storage, sessionId),
          listTranscriptsBySession(storage, sessionId),
          listMediaChunks(storage, sessionId, 'mic'),
        ]);
        const hasAudioChunks = micChunks.length > 0;
        return frames.length > 0 && (transcripts.length > 0 || !hasAudioChunks);
      },
      transcribe: async (session, request, prepareWav, signal) => transcribeCloudSession(
        createStorage(await openDb()), session, request,
        (origin) => chrome.permissions.contains({ origins: [origin] }),
        prepareWav,
        signal,
      ),
    },
    modelProxy,
    workbench,
  );

  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    const handled = wiring.onMessage(raw, sender);
    if (!handled) return undefined;
    void handled.then(sendResponse, (error: unknown) => {
      console.warn('[wl:background] 消息处理失败', error);
      sendResponse(undefined);
    });
    return true;
  });
  chrome.runtime.onConnect.addListener(
    createWorkbenchStreamHandler(
      chrome.runtime.id,
      {
        ...workbench,
        resume: workbench.resumeRun,
        pipeline: wiring.pipeline,
      },
      { orphanGraceMs: 45_000 },
    ),
  );
  chrome.commands.onCommand.addListener((command, tab) => {
    void wiring.onCommand(command, tab).catch((error: unknown) => {
      console.warn('[wl:background] 快捷键处理失败', error);
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void wiring.onTabRemoved(tabId).catch((error: unknown) => {
      console.warn('[wl:background] 选窗页关闭处理失败', error);
    });
  });

  // SW 冷启动恢复（用户 Stage 2 验收 §3）。
  void wiring.recover();
  chrome.runtime.onStartup.addListener(() => {
    void wiring.maintainAtStartup();
    void runStorageHealthCheck();
  });
  chrome.runtime.onInstalled.addListener(() => {
    void runStorageHealthCheck();
  });
});

// IDB 句柄惰性缓存：幂等 openDB，SW 回收后重建无副作用（评审 M-6 裁定）。
let dbPromise: Promise<Awaited<ReturnType<typeof openWalkthroughDB>>> | null = null;
function openDb() {
  dbPromise ??= openWalkthroughDB();
  return dbPromise;
}

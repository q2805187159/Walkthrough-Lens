import { createRoot } from 'react-dom/client';
import '../../src/style.css';
import { createBrowserRecordingBinding } from '../../src/media/browserRecordingBinding';
import { createCapturePickerWiring } from '../../src/media/capturePickerWiring';
import { createOffscreenWiring, engineEventEnvelope } from '../../src/media/offscreenWiring';
import { CAPTURE_PICKER_KEY, CapturePickerSessionSchema } from '../../src/shared/capturePickerProtocol';
import { AudioLevelEventSchema, EngineErrorEventSchema, SetMicMutedSchema, makeEnvelope } from '../../src/shared/protocol';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import { createStorage, openWalkthroughDB } from '../../src/storage/db';
import { getSettings } from '../../src/storage/settings';
import { CapturePickerApp, type PickerControl } from './App';

subscribeExtensionTheme();
const root = createRoot(document.getElementById('root')!);
root.render(<CapturePickerApp state="loading" />);
void initialize().catch(() => root.render(<CapturePickerApp state="expired" />));

async function initialize() {
  const tab = await chrome.tabs.getCurrent();
  const sessionId = new URLSearchParams(location.search).get('sessionId');
  if (tab?.id === undefined || !sessionId) throw new Error('缺少录制会话');
  const [ticket, database, settings] = await Promise.all([
    waitForTicket(tab.id, sessionId),
    openWalkthroughDB(),
    getSettings(),
  ]);
  if (!ticket) throw new Error('录制请求已失效');

  let detail: string | undefined;
  let audioLevel = 0;
  let micMuted = Boolean(ticket.micMutedOrDisabled);
  const engine = createOffscreenWiring(createBrowserRecordingBinding(createStorage(database), (type, payload) => {
    if (type === 'engine-error') {
      detail = EngineErrorEventSchema.safeParse(payload).data?.message;
    } else if (type === 'audio-level') {
      const parsed = AudioLevelEventSchema.safeParse(payload);
      if (parsed.success && parsed.data.sessionId === sessionId) {
        audioLevel = parsed.data.level;
      }
    } else if (type === 'mic-muted') {
      const parsed = SetMicMutedSchema.safeParse(payload);
      if (parsed.success && parsed.data.sessionId === sessionId) {
        micMuted = parsed.data.muted;
      }
    }
    render();
    void chrome.runtime.sendMessage(engineEventEnvelope(type, payload)).catch(() => undefined);
  }));
  const wiring = createCapturePickerWiring(engine, ticket);
  const control = (action: PickerControl) => {
    if (action === 'finish' && settings.autoOpenSidePanelOnFinish) {
      void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
    }
    const reason = action === 'finish' || action === 'cancel' ? action : undefined;
    return chrome.runtime.sendMessage(makeEnvelope('wl/panel', action, { sessionId, reason, windowId: tab.windowId }));
  };

  const toggleMute = () => {
    const nextMuted = !micMuted;
    micMuted = nextMuted;
    render();
    void chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'set-mic-muted', { sessionId, muted: nextMuted }))
      .catch(() => undefined);
  };

  const markMoment = async (): Promise<string | undefined> => {
    const res = await chrome.runtime.sendMessage(
      makeEnvelope('wl/panel', 'manual-mark', { sessionId }),
    ) as { ok?: boolean; text?: string } | undefined;
    return res?.ok ? (res.text ?? '已打点') : undefined;
  };

  const openWorkbench = () => {
    void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
  };

  function render() {
    const st = wiring.status();
    root.render(
      <CapturePickerApp
        state={st.state}
        detail={detail}
        durationMs={st.durationMs}
        audioLevel={audioLevel}
        micMuted={micMuted}
        start={wiring.start}
        control={control}
        onToggleMute={toggleMute}
        onMark={markMoment}
        onOpenWorkbench={openWorkbench}
      />,
    );
  }

  const tickTimer = window.setInterval(() => {
    const st = wiring.status();
    if (st.state === 'recording') render();
    else if (st.state === 'ready' || st.state === 'cancelled' || st.state === 'failed') {
      window.clearInterval(tickTimer);
    }
  }, 500);

  chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const fromBackground = sender.id === chrome.runtime.id &&
      sender.url === chrome.runtime.getURL('background.js');
    const response = wiring.onMessage(raw, fromBackground);
    if (!response) return undefined;
    void response.then((result) => { render(); sendResponse(result); }, () => sendResponse(undefined));
    return true;
  });
  render();
}

function waitForTicket(tabId: number, sessionId: string) {
  return new Promise<ReturnType<typeof CapturePickerSessionSchema.parse> | undefined>((resolve) => {
    function finish(value?: ReturnType<typeof CapturePickerSessionSchema.parse>) {
      window.clearTimeout(timeout);
      chrome.storage.onChanged.removeListener(onChange);
      resolve(value);
    }
    function read(value: unknown) {
      const parsed = CapturePickerSessionSchema.safeParse(value);
      if (parsed.success && parsed.data.tabId === tabId && parsed.data.sessionId === sessionId) finish(parsed.data);
    }
    function onChange(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === 'session' && CAPTURE_PICKER_KEY in changes) read(changes[CAPTURE_PICKER_KEY]?.newValue);
    }
    const timeout = window.setTimeout(finish, 5_000);
    chrome.storage.onChanged.addListener(onChange);
    void chrome.storage.session.get(CAPTURE_PICKER_KEY).then((values) => read(values[CAPTURE_PICKER_KEY]), () => finish());
  });
}

import { useEffect, useState } from 'react';
import { Aperture, CheckCircle2, Circle } from 'lucide-react';
import { makeEnvelope } from '../../src/shared/protocol';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import { getSettings, SETTINGS_STORAGE_KEY } from '../../src/storage/settings';
import { SettingsNav, type SettingsTab } from './components/SettingsNav';
import { ModelConnectionsTab } from './components/ModelConnectionsTab';
import { AsrSettingsTab } from './components/AsrSettingsTab';
import { RecordingPrivacyTab } from './components/RecordingPrivacyTab';
import { TemplateLibraryTab } from './components/TemplateLibraryTab';

function tabFromHash(hash: string): SettingsTab {
  switch (hash.replace(/^#/, '').toLowerCase()) {
    case 'asr':
      return 'asr';
    case 'recording':
    case 'privacy':
      return 'recording';
    case 'templates':
    case 'skills':
      return 'templates';
    default:
      return 'models';
  }
}

function manifestVersion(): string {
  try {
    return chrome.runtime?.getManifest?.().version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

interface ReadinessState {
  loaded: boolean;
  hasModel: boolean;
  asrReady: boolean;
  micGranted: boolean;
}

export function OptionsApp() {
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => tabFromHash(location.hash));
  const [readiness, setReadiness] = useState<ReadinessState>({
    loaded: false,
    hasModel: false,
    asrReady: false,
    micGranted: false,
  });

  useEffect(() => subscribeExtensionTheme(), []);

  useEffect(() => {
    const onHashChange = () => setActiveTab(tabFromHash(location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    let micPermStatus: PermissionStatus | undefined;

    async function refreshReadiness() {
      try {
        const [profilesRaw, settings, cacheRaw, micPerm] = await Promise.all([
          chrome.runtime
            .sendMessage(makeEnvelope('wl/panel', 'list-model-profiles', {}))
            .catch(() => []),
          getSettings().catch(() => undefined),
          chrome.runtime
            .sendMessage(makeEnvelope('wl/panel', 'get-local-whisper-cache', {}))
            .catch(() => undefined),
          navigator.permissions
            ?.query({ name: 'microphone' as PermissionName })
            .catch(() => undefined),
        ]);
        if (!active) return;

        const hasModel =
          Array.isArray(profilesRaw) &&
          profilesRaw.some(
            (item) =>
              Boolean(item && typeof item === 'object' && (item as { builtIn?: boolean }).builtIn !== true),
          );
        const cacheReady = Boolean(
          cacheRaw && typeof cacheRaw === 'object' && (cacheRaw as { ready?: boolean }).ready === true,
        );
        const asr = settings?.asrDefaults;
        const asrReady = Boolean(
          asr &&
            ((asr.mode === 'cloud' && Boolean(asr.apiKey?.trim())) ||
              (asr.mode === 'reuse_profile' && hasModel) ||
              (asr.mode === 'local_whisper' && cacheReady)),
        );
        const micGranted = micPerm?.state === 'granted';

        if (micPerm && micPerm !== micPermStatus) {
          if (micPermStatus) micPermStatus.onchange = null;
          micPermStatus = micPerm;
          micPermStatus.onchange = () => {
            if (active) {
              setReadiness((prev) => ({ ...prev, micGranted: micPerm.state === 'granted' }));
            }
          };
        }

        setReadiness({ loaded: true, hasModel, asrReady, micGranted });
      } catch {
        if (active) setReadiness((prev) => ({ ...prev, loaded: true }));
      }
    }

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === 'local' && (SETTINGS_STORAGE_KEY in changes || 'wl:modelProfiles' in changes)) {
        void refreshReadiness();
      }
    };
    const onFocus = () => void refreshReadiness();

    void refreshReadiness();
    chrome.storage?.onChanged?.addListener(onStorageChange);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      if (micPermStatus) micPermStatus.onchange = null;
      chrome.storage?.onChanged?.removeListener(onStorageChange);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  function navigateTab(tab: SettingsTab) {
    setActiveTab(tab);
    const targetHash = `#${tab}`;
    if (location.hash !== targetHash) {
      history.replaceState(null, '', targetHash);
    }
  }

  const allReady = readiness.loaded && readiness.hasModel && readiness.asrReady && readiness.micGranted;
  const doneCount = Number(readiness.hasModel) + Number(readiness.asrReady) + Number(readiness.micGranted);

  return (
    <div className="options-page min-h-dvh">
      <header className="options-header">
        <Aperture size={22} aria-hidden="true" />
        <h1>Walkthrough Lens 设置</h1>
        <span>v{manifestVersion()}</span>
      </header>
      <main className="options-layout">
        <SettingsNav activeTab={activeTab} onChange={navigateTab} />
        <div className="options-content">
          {readiness.loaded &&
            (allReady ? (
              <div className="options-onboarding-ready" role="status" aria-label="新手就绪向导">
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>扩展已准备就绪，点击右上角插件图标即可开始录屏</span>
              </div>
            ) : (
              <section className="options-onboarding" aria-label="新手就绪向导">
                <div className="options-onboarding-head">
                  <span>快速上手检查清单（{doneCount}/3）</span>
                </div>
                <div className="options-onboarding-steps">
                  <button
                    type="button"
                    className="options-onboarding-step"
                    data-done={readiness.hasModel}
                    onClick={() => navigateTab('models')}
                  >
                    {readiness.hasModel ? <CheckCircle2 size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}
                    <span>① 配置主 AI 模型</span>
                  </button>
                  <button
                    type="button"
                    className="options-onboarding-step"
                    data-done={readiness.asrReady}
                    onClick={() => navigateTab('asr')}
                  >
                    {readiness.asrReady ? <CheckCircle2 size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}
                    <span>② 语音转写就绪</span>
                  </button>
                  <button
                    type="button"
                    className="options-onboarding-step"
                    data-done={readiness.micGranted}
                    onClick={() =>
                      void chrome.tabs
                        ?.create({ url: chrome.runtime.getURL('permissions.html') })
                        .catch(() => undefined)
                    }
                  >
                    {readiness.micGranted ? <CheckCircle2 size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}
                    <span>③ 授予麦克风权限</span>
                  </button>
                </div>
              </section>
            ))}
          {activeTab === 'models' && <ModelConnectionsTab />}
          {activeTab === 'asr' && <AsrSettingsTab />}
          {activeTab === 'recording' && <RecordingPrivacyTab />}
          {activeTab === 'templates' && <TemplateLibraryTab />}
        </div>
      </main>
    </div>
  );
}

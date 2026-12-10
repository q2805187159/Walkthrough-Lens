import { browser } from 'wxt/browser';
import { createOffscreenArtifactProcessor, createOffscreenWiring, engineEventEnvelope, prepareOffscreenCloudAudio } from '../../src/media/offscreenWiring';
import { createBrowserRecordingBinding } from '../../src/media/browserRecordingBinding';
import { createStorage, openWalkthroughDB } from '../../src/storage/db';

/**
 * L2 Offscreen Document 入口（薄壳）。
 *
 * 装配逻辑在 src/media/offscreenWiring.ts——Node 中用真实引擎 + 真实 IndexedDB
 * 端到端测过（tests/offscreen-wiring.test.ts）。本文件只绑定真实浏览器媒体原语：
 * - 模式 A：getUserMedia + chromeMediaSource:'tab' 兑换 SW 给的 streamId
 * - 模式 B（主路径，R16 已验证）：offscreen 内 getDisplayMedia 调系统选择器
 * - 麦克风：扩展级 audioCapture 权限已在引导页授予（覆盖本上下文）
 */
const storage = createStorage(await openWalkthroughDB());
const emit = (type: string, payload: unknown) => {
  void browser.runtime.sendMessage(engineEventEnvelope(type, payload)).catch(() => undefined);
};

const wiring = createOffscreenWiring({
  ...createBrowserRecordingBinding(storage, emit),
  processArtifacts: createOffscreenArtifactProcessor(storage, emit),
  prepareCloudAudio: (request) => prepareOffscreenCloudAudio(storage, request),
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const fromBackground = sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('background.js');
  const response = wiring.onMessage(raw, fromBackground);
  if (response === undefined) return undefined;
  void response.then(sendResponse, () => sendResponse(undefined));
  return true;
});
// listener 已挂：向 SW 发就绪握手（SW 新建本文档后会等它再发命令）。
wiring.signalReady();

import { test, expect, type Page, type Worker } from '@playwright/test';
import { chooseWindowsDisplay, launchExtension, openContentPage, envelope, type Launched } from './helpers';

/**
 * 扩展真机端到端（真实 Chromium + 真实扩展 + 假媒体设备）。
 *
 * 覆盖用户 Stage 2 三条验收标准中可自动化的部分——真实 chrome.storage.session、
 * 真实 IndexedDB、真实 MediaRecorder / AudioContext / getDisplayMedia / offscreen getUserMedia：
 *   1) 状态机 + 快照持久化
 *   2) 录制 → 分片落库 → finish → ready（模式 B；模式 A 的 tabCapture 需用户点击扩展
 *      图标授予 activeTab——Chrome 安全边界，自动化不可绕，由人工验收覆盖）
 *   3) SW 重启后恢复：活动会话不误杀（引擎在 offscreen 不受影响）
 *   4) 首次录制的麦克风引导消息链路（micBootstrap 消息驱动）
 *
 * 浏览器原生权限 prompt 与屏幕选择器无法被自动化点击：麦克风用 --use-fake-ui-for-media-stream
 * 自动接受，屏幕用 --auto-select-desktop-capture-source 自动选——这两步的人工交互
 * 由 docs/manual-test-stage2.md 验收。
 */

async function swEval<T>(sw: Worker, fn: string, arg?: unknown): Promise<T> {
  return (await sw.evaluate(fn, arg)) as T;
}

async function getSnapshot(sw: Worker): Promise<{ state?: string; sessionId?: string; detail?: string } | null> {
  return swEval(sw, `(async () => (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'] ?? null)()`);
}

async function waitForState(sw: Worker, want: string, timeout = 25_000): Promise<void> {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    const snap = await getSnapshot(sw);
    last = snap ? `${snap.state}${snap.detail ? `(${snap.detail})` : ''}` : 'null';
    if (snap?.state === want) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`快照未在 ${timeout}ms 内进入 ${want}（最后状态：${last}）`);
}

async function queryDb<T>(sw: Worker, store: 'mediaChunks' | 'sessions'): Promise<T[]> {
  return swEval<T[]>(
    sw,
    `(async () => {
      const db = await new Promise((res, rej) => { const q = indexedDB.open('walkthrough-lens'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const tx = db.transaction(${JSON.stringify(store)}, 'readonly');
      return await new Promise((res, rej) => { const q = tx.objectStore(${JSON.stringify(store)}).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    })()`,
  );
}

/** 把内容页切回活动页（真机：popup 是浏览器 UI 弹窗，不改变活动标签页）。 */
async function activateContentPage(extPage: Page, page: Page): Promise<void> {
  await extPage.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === targetUrl);
    if (t?.id !== undefined) await chrome.tabs.update(t.id, { active: true });
  }, page.url());
}

/** 从扩展页面经真实 runtime.sendMessage 向 SW 发命令（与真实 UI 路径一致）。 */
async function sendFromExtensionPage(page: Page, launched: Launched, type: string, payload: unknown): Promise<unknown> {
  const extPage = await page.context().newPage();
  await extPage.goto(`${launched.extOrigin}/popup.html`);
  await activateContentPage(extPage, page);
  const resp = await extPage.evaluate(
    (env) => chrome.runtime.sendMessage(env).catch((e: Error) => 'ERR:' + e.message),
    envelope('wl/panel', type, payload),
  );
  await extPage.close();
  return resp;
}

/** 标准「可录制」前置：麦克风已授权（模拟引导页已回报）+ 内容页在前台。 */
async function readyToRecord(launched: Launched, page: Page): Promise<void> {
  await swEval(launched.sw, `chrome.storage.session.set({ 'wl:micGranted': true })`);
  await page.bringToFront();
}

test('首次录制：SW 打开引导页 → 收到授权回执 → micGranted 持久化 → 录制开始', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await page.bringToFront();
    // 首次：micGranted 未置位 → micBootstrap 打开 permissions.html 并等回执。
    const opened = context.waitForEvent('page', {
      timeout: 15_000,
      predicate: (p) => p.url().endsWith('/permissions.html'),
    });
    const startPromise = sendFromExtensionPage(page, launched, 'start-session', {
      mode: 'screen',
      outputTemplateId: 't',
    });
    const permPage = await opened;
    // 模拟用户点击「授予麦克风」（按钮点击 = 手势；fake-ui 自动接受 prompt）。
    await permPage.click('text=授予麦克风');
    await permPage.waitForSelector('text=麦克风已授权', { timeout: 10_000 });
    await startPromise;
    await chooseWindowsDisplay(launched);
    await waitForState(sw, 'recording');
    // micGranted 已持久化：第二次不再开引导页
    expect((await swEval<Record<string, unknown>>(sw, `chrome.storage.session.get('wl:micGranted')`))['wl:micGranted']).toBe(true);
    const sid = (await getSnapshot(sw))!.sessionId!;
    await sendFromExtensionPage(page, launched, 'cancel', { sessionId: sid, reason: 'cancel' });
    await waitForState(sw, 'cancelled');
    await permPage.close();
  } finally {
    await context.close();
  }
});

test('授权后：start → recording → 分片落库 → finish → ready', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const panel = await context.newPage();
    await panel.goto(`${launched.extOrigin}/sidepanel.html`);
    await expect(panel.getByText(/暂无已完成会话|3 步开启你的第一次录屏走查|Walkthrough Lens 开始/)).toBeVisible();
    const page = await openContentPage(context);
    await readyToRecord(launched, page);

    const resp = await sendFromExtensionPage(page, launched, 'start-session', {
      mode: 'screen',
      outputTemplateId: 'builtin:auto-smart',
    });
    console.log('start-session →', JSON.stringify(resp));
    await chooseWindowsDisplay(launched);
    await waitForState(sw, 'recording');
    await page.waitForTimeout(11_000);

    const sid = (await getSnapshot(sw))!.sessionId!;
    const chunks = await queryDb<{ sessionId: string; track: string }>(sw, 'mediaChunks');
    const av = chunks.filter((c) => c.sessionId === sid && c.track === 'av');
    const mic = chunks.filter((c) => c.sessionId === sid && c.track === 'mic');
    console.log(`chunks: av=${av.length} mic=${mic.length}`);
    expect(av.length).toBeGreaterThanOrEqual(2);
    expect(mic.length).toBeGreaterThanOrEqual(2);

    await sendFromExtensionPage(page, launched, 'finish', { sessionId: sid, reason: 'finish' });
    await waitForState(sw, 'ready');

    const sessions = await queryDb<{
      id: string;
      status: string;
      durationMs: number;
      pageContext: { viewport: { width: number; height: number }; url: string };
    }>(sw, 'sessions');
    const session = sessions.find((s) => s.id === sid)!;
    console.log('session:', JSON.stringify({ status: session.status, durationMs: session.durationMs, url: session.pageContext.url }));
    expect(session.status).toBe('ready');
    expect(session.durationMs).toBeGreaterThan(5_000);
    expect(session.pageContext.viewport.width).toBeGreaterThan(0);
    expect(session.pageContext.url).toBe('http://wl.test/app');
    await expect(
      panel.getByRole('region', { name: '历史会话' }).getByRole('button').first()
        .or(panel.getByRole('button', { name: '播放', exact: true })).first(),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('模式 A：streamId 必须由 popup 手势内取得（SW 侧缺 streamId 可辨识失败；popup 非图标打开时 tabCapture 被拒并显示原因）', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await readyToRecord(launched, page);

    // 路径 1：直接给 SW 发 start-session(tab) 不带 streamId → 可辨识失败，不卡 preparing
    await sendFromExtensionPage(page, launched, 'start-session', { mode: 'tab', outputTemplateId: 't' });
    await waitForState(sw, 'failed');
    expect((await getSnapshot(sw))?.detail).toMatch(/streamId/);

    // 路径 2：走 popup 按钮（Playwright 直接 goto 的 popup 不是图标打开，activeTab 未授予）
    //          → popup 内 getMediaStreamId 抛错 → UI 显示原因（真机由图标打开则成功，人工验收）
    await swEval(sw, `chrome.storage.session.set({ 'wl:micGranted': true })`);
    const extPage = await context.newPage();
    await extPage.addInitScript((targetUrl) => {
      // A standalone page receives focus on click. Supply the target tab to popup's initial tabs.query
      // so protectedPage stays false while leaving Chrome's real tabCapture permission check intact.
      const patchTabs = () => {
        if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
        const queryTabs = chrome.tabs.query.bind(chrome.tabs);
        Object.defineProperty(chrome.tabs, 'query', {
          configurable: true,
          value: async (query: chrome.tabs.QueryInfo) => {
            if (query.active && query.currentWindow) {
              const found = await queryTabs({ url: targetUrl });
              if (found.length > 0) return found;
            }
            return queryTabs(query);
          },
        });
      };
      patchTabs();
    }, page.url());
    await extPage.goto(`${launched.extOrigin}/popup.html`);
    await extPage.getByRole('button', { name: '录制当前标签页' }).click();
    await extPage.getByRole('button', { name: '开始录制' }).click();
    const reason = extPage
      .getByRole('status')
      .filter({ hasText: /当前标签页无法录制|invoked|activeTab|captured/i });
    await expect(reason).toBeVisible({ timeout: 10_000 });
    console.log('popup tab-mode reason:', await reason.textContent());
    await extPage.close();
  } finally {
    await context.close();
  }
});

test('取消：分片彻底清理、状态 cancelled', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await readyToRecord(launched, page);
    await sendFromExtensionPage(page, launched, 'start-session', { mode: 'screen', outputTemplateId: 't' });
    await chooseWindowsDisplay(launched);
    await waitForState(sw, 'recording');
    await page.waitForTimeout(6_000);

    const sid = (await getSnapshot(sw))!.sessionId!;
    const before = (await queryDb<{ sessionId: string }>(sw, 'mediaChunks')).filter((c) => c.sessionId === sid);
    expect(before.length).toBeGreaterThan(0);

    await sendFromExtensionPage(page, launched, 'cancel', { sessionId: sid, reason: 'cancel' });
    await waitForState(sw, 'cancelled');
    await page.waitForTimeout(1_500);

    const after = (await queryDb<{ sessionId: string }>(sw, 'mediaChunks')).filter((c) => c.sessionId === sid);
    expect(after).toEqual([]);
  } finally {
    await context.close();
  }
});

test('SW 重启：活动会话不误杀，录制继续，仍可完成', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await readyToRecord(launched, page);
    await sendFromExtensionPage(page, launched, 'start-session', { mode: 'screen', outputTemplateId: 't' });
    await chooseWindowsDisplay(launched);
    await waitForState(sw, 'recording');
    const sid = (await getSnapshot(sw))!.sessionId!;
    await page.waitForTimeout(3_000);

    const cdp = await context.newCDPSession(page);
    const targets = await cdp.send('Target.getTargets');
    const swTarget = targets.targetInfos.find((t) => t.type === 'service_worker' && t.url.includes('background'));
    if (!swTarget) throw new Error('未找到 SW target');
    await cdp.send('Target.closeTarget', { targetId: swTarget.targetId });
    const extPage = await context.newPage();
    await extPage.goto(`${launched.extOrigin}/popup.html`);
    await extPage.evaluate(() => chrome.runtime.sendMessage({ ping: 1 }).catch(() => undefined));
    let sw2: Worker | undefined;
    for (let i = 0; i < 60 && !sw2; i++) {
      sw2 = context.serviceWorkers().find((w) => w.url().includes('background'));
      if (!sw2) await new Promise((r) => setTimeout(r, 250));
    }
    if (!sw2) throw new Error('SW 未在 15s 内重启');
    console.log('SW restarted');

    await page.waitForTimeout(2_000);
    const snap = await getSnapshot(sw2);
    console.log('after restart:', JSON.stringify(snap));
    expect(snap?.state).toBe('recording');
    expect(snap?.sessionId).toBe(sid);

    await page.waitForTimeout(6_000);
    const chunks = (await queryDb<{ sessionId: string }>(sw2, 'mediaChunks')).filter((c) => c.sessionId === sid);
    expect(chunks.length).toBeGreaterThanOrEqual(3);

    const launched2: Launched = { ...launched, sw: sw2 };
    await sendFromExtensionPage(page, launched2, 'finish', { sessionId: sid, reason: 'finish' });
    await waitForState(sw2, 'ready');
    await extPage.close();
  } finally {
    await context.close();
  }
});

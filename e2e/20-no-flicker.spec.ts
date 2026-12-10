import { test, expect } from '@playwright/test';
import { chooseWindowsDisplay, launchExtension, openContentPage, envelope } from './helpers';

/**
 * 真机 bug 回归（用户报告：录制中 popup 在「正在录制」与「录制启动前」之间闪烁）。
 * 根因：offscreen 与 SW 辅助 listener 对不处理的消息 return false，按 Chrome 多 listener
 * 语义抢占了 SW router.handle（async）的响应 → get-status 随机拿到 undefined/false。
 * 此用例在真实 Chromium 里断言：录制期间连续 20 次 get-status 全部返回有效状态对象。
 */
test('录制中 get-status 连续 20 次全部有效（popup 不闪烁）', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await page.bringToFront();
    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    const extPage = await context.newPage();
    await extPage.goto(`${launched.extOrigin}/popup.html`);
    await extPage.evaluate(async (env) => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.find((x) => x.url?.startsWith('http://wl.test'));
      if (t?.id !== undefined) await chrome.tabs.update(t.id, { active: true });
      return chrome.runtime.sendMessage(env).catch(() => undefined);
    }, envelope('wl/panel', 'start-session', { mode: 'screen', outputTemplateId: 't' }));
    await chooseWindowsDisplay(launched);
    await page.waitForTimeout(2_500);

    const seq: string[] = [];
    for (let i = 0; i < 20; i++) {
      const raw = await extPage.evaluate(
        (env) => chrome.runtime.sendMessage(env).catch((e: Error) => ({ state: 'REJ:' + e.message })),
        envelope('wl/panel', 'get-status', {}),
      );
      const s = raw as { state?: string } | false | undefined;
      seq.push(typeof s === 'object' && s ? (s.state ?? 'no-state') : `INVALID(${typeof s}:${String(s)})`);
      await page.waitForTimeout(300);
    }
    console.log('STATE_SEQ=' + JSON.stringify(seq));
    const invalid = seq.filter((x) => x.startsWith('INVALID') || x === 'no-state');
    expect(invalid, `get-status 出现无效响应：${JSON.stringify(invalid)}`).toEqual([]);
    expect(seq.every((x) => x === 'recording')).toBe(true);

    const sid = (await sw.evaluate(async () => (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'])).sessionId;
    await extPage.evaluate((env) => chrome.runtime.sendMessage(env).catch(() => undefined), envelope('wl/panel', 'cancel', { sessionId: sid, reason: 'cancel' }));
    await extPage.close();
  } finally {
    await context.close();
  }
});

test('暂停/继续：快照与引擎状态同步变化，暂停段不计入时长', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await page.bringToFront();
    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    const extPage = await context.newPage();
    await extPage.goto(`${launched.extOrigin}/popup.html`);
    const send = (type: string, payload: unknown) =>
      extPage.evaluate(async (env) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url?.startsWith('http://wl.test'));
        if (t?.id !== undefined) await chrome.tabs.update(t.id, { active: true });
        return chrome.runtime.sendMessage(env).catch((e: Error) => ({ state: 'ERR:' + e.message }));
      }, envelope('wl/panel', type, payload));
    const snapshot = () =>
      sw.evaluate(async () => (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot']) as Promise<{ state: string; sessionId: string }>;
    const waitFor = async (want: string) => {
      for (let i = 0; i < 40; i++) {
        if ((await snapshot()).state === want) return;
        await page.waitForTimeout(250);
      }
      throw new Error(`未进入 ${want}，当前 ${JSON.stringify(await snapshot())}`);
    };

    await send('start-session', { mode: 'screen', outputTemplateId: 't' });
    await chooseWindowsDisplay(launched);
    await waitFor('recording');
    const sid = (await snapshot()).sessionId;
    await page.waitForTimeout(3000);

    // 暂停 → 快照 paused（真机 bug：曾无变化）
    await send('pause', { sessionId: sid });
    await waitFor('paused');
    const pausedSnap = await snapshot();
    expect(pausedSnap.state).toBe('paused');
    // 引擎侧确实 paused
    const engPaused = await sw.evaluate(async (id) => {
      const picker = (await chrome.storage.session.get('wl:capturePicker'))['wl:capturePicker'] as { tabId?: number } | undefined;
      return chrome.runtime.sendMessage({
        v: 1, channel: picker?.tabId !== undefined ? 'wl/capture-picker' : 'wl/media',
        type: 'get-engine-status', payload: { sessionId: id }, requestId: 'p', ts: Date.now(),
      }).then((r: unknown) => JSON.stringify(r));
    }, sid);
    expect(engPaused).toContain('"state":"paused"');
    await page.waitForTimeout(6000); // 暂停 6 秒，不应计入时长

    // 继续 → recording
    await send('resume', { sessionId: sid });
    await waitFor('recording');
    await page.waitForTimeout(3000);

    // 完成：durationMs ≈ 录制的 3+3 秒，明显小于总耗时（约 12 秒）——暂停段不计
    await send('finish', { sessionId: sid, reason: 'finish' });
    await waitFor('ready');
    const sessions = await sw.evaluate(async () => {
      const db = await new Promise((res, rej) => { const q = indexedDB.open('walkthrough-lens'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const tx = db.transaction('sessions', 'readonly');
      return await new Promise((res, rej) => { const q = tx.objectStore('sessions').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    });
    const s = (sessions as Array<{ id: string; durationMs: number; status: string }>).find((x) => x.id === sid)!;
    console.log(`pause/resume session: status=${s.status} durationMs=${s.durationMs}`);
    expect(s.status).toBe('ready');
    expect(s.durationMs).toBeGreaterThan(4000);
    expect(s.durationMs).toBeLessThan(9500); // 总耗时 ~12s，扣掉 6s 暂停 ≈ 6s
    await extPage.close();
  } finally {
    await context.close();
  }
});

test('已有活动会话时再次 start-session → 不新建会话、不发第二次启动', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await page.bringToFront();
    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    const extPage = await context.newPage();
    await extPage.goto(`${launched.extOrigin}/popup.html`);
    const send = (type: string, payload: unknown) =>
      extPage.evaluate(async (env) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url?.startsWith('http://wl.test'));
        if (t?.id !== undefined) await chrome.tabs.update(t.id, { active: true });
        return chrome.runtime.sendMessage(env).catch((e: Error) => ({ state: 'ERR:' + e.message }));
      }, envelope('wl/panel', type, payload));

    await send('start-session', { mode: 'screen', outputTemplateId: 't' });
    await chooseWindowsDisplay(launched);
    await page.waitForTimeout(2_500);
    const first = (await sw.evaluate(async () => (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'])) as { sessionId: string; state: string };
    expect(first.state).toBe('recording');

    // 第二次启动：返回当前会话（already recording），会话数不变
    const again = (await send('start-session', { mode: 'screen', outputTemplateId: 't' })) as { state?: string; sessionId?: string; detail?: string };
    console.log('second start →', JSON.stringify(again));
    expect(again.state).toBe('recording');
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.detail).toMatch(/已在录制|already/i);

    const sessions = await sw.evaluate(async () => {
      const db = await new Promise((res, rej) => { const q = indexedDB.open('walkthrough-lens'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const tx = db.transaction('sessions', 'readonly');
      return await new Promise((res, rej) => { const q = tx.objectStore('sessions').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    });
    expect(sessions.length).toBe(1); // 没有新建第二个会话

    await send('cancel', { sessionId: first.sessionId, reason: 'cancel' });
    await extPage.close();
  } finally {
    await context.close();
  }
});

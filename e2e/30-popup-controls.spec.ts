import { test, expect } from '@playwright/test';
import { chooseWindowsDisplay, launchExtension, openContentPage, envelope } from './helpers';

/**
 * 真机 bug 回归（用户报告：点击暂停后没有出现「继续」按钮）。
 * 状态传递是对的（快照 paused），但 popup 按钮区曾对 recording/paused 一视同仁地渲染「暂停」。
 * 此用例在真实 Chromium 里操作真实 popup 页面 DOM：点「暂停」→ 断言出现「继续」且「暂停」消失。
 */
test('popup 按钮随状态切换：暂停后出现「继续」', async () => {
  const launched = await launchExtension();
  const { context, sw } = launched;
  try {
    const page = await openContentPage(context);
    await page.bringToFront();
    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));

    const popup = await context.newPage();
    await popup.goto(`${launched.extOrigin}/popup.html`);
    const activateContent = () =>
      popup.evaluate(async (targetUrl) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url === targetUrl);
        if (t?.id !== undefined) await chrome.tabs.update(t.id, { active: true });
      }, page.url());
    await activateContent();
    // 启动录制（模式 B，不依赖 activeTab）
    await popup.evaluate((env) => chrome.runtime.sendMessage(env).catch(() => undefined), envelope('wl/panel', 'start-session', { mode: 'screen', outputTemplateId: 't' }));
    await chooseWindowsDisplay(launched);

    // popup 的 1s 轮询会自动反映状态
    await popup.waitForSelector('text=● 录制中', { timeout: 20_000 });
    await expect(popup.getByLabel('录制音量').locator('i')).toHaveCount(5);
    await expect(popup.locator('button:has-text("暂停")')).toBeVisible();
    await expect(popup.locator('button:has-text("继续")')).toHaveCount(0);

    // 点击「暂停」——真实 DOM 点击
    await activateContent();
    await popup.click('button:has-text("暂停")');
    await popup.waitForSelector('text=⏸ 已暂停', { timeout: 10_000 });
    await expect(popup.locator('button:has-text("继续")')).toBeVisible();
    await expect(popup.locator('button:has-text("暂停")')).toHaveCount(0); // 不得再显示暂停

    // 点击「继续」→ 回到录制中，按钮切回「暂停」
    await activateContent();
    await popup.click('button:has-text("继续")');
    await popup.waitForSelector('text=● 录制中', { timeout: 10_000 });
    await expect(popup.locator('button:has-text("暂停")')).toBeVisible();

    // 收尾
    const sid = await sw.evaluate(async () => (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'].sessionId);
    await popup.evaluate((env) => chrome.runtime.sendMessage(env).catch(() => undefined), envelope('wl/panel', 'cancel', { sessionId: sid, reason: 'cancel' }));
    await popup.close();
  } finally {
    await context.close();
  }
});

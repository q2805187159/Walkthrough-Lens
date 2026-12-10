import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchExtension } from './helpers';

const EVIDENCE_DIR = process.env.WL_V3_EVIDENCE_DIR;

test('popup 360px layout, zero icon squash, single-line mode cards, contrast, and themes', async () => {
  const browser = await launchExtension();
  try {
    const popup = await browser.context.newPage();
    await popup.setViewportSize({ width: 360, height: 560 });
    await popup.goto(`${browser.extOrigin}/popup.html`);
    const body = popup.locator('.wl-popup');
    const start = popup.getByRole('button', { name: '开始录制', exact: true });
    const screenMode = popup.getByRole('button', { name: '录制桌面窗口/全屏' });

    await expect(screenMode).toBeVisible();
    await screenMode.click();
    await expect(screenMode).toHaveAttribute('aria-pressed', 'true');
    await expect(start).toBeVisible();
    // 预设 Skill 直接暴露在主视图，无需展开高级选项
    await expect(popup.getByLabel('预设 Skill')).toBeVisible();
    await expect(popup.getByLabel('预设 Skill').getByText('智能识别')).toBeAttached();
    // 未配置模型预警横幅可见
    await expect(popup.getByText('尚未配置 AI 模型')).toBeVisible();

    for (const theme of ['light', 'dark'] as const) {
      await popup.setViewportSize({ width: 360, height: 560 });
      await popup.evaluate(async (themeSetting) => {
        await chrome.storage.local.set({ 'wl:settings': { theme: themeSetting, countdownEnabled: true } });
      }, theme);
      await popup.reload();
      await expect(body).toHaveAttribute('data-theme', theme);
      await expect(popup.locator('html')).toHaveAttribute('data-theme', theme);

      expect(await body.evaluate((root) => {
        const style = getComputedStyle(root);
        return ['--surface-0', '--surface-1', '--brand'].map((token) => {
          const hex = style.getPropertyValue(token).trim().toUpperCase();
          return /^#[0-9A-F]{3}$/.test(hex)
            ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
            : hex;
        });
      })).toEqual([
        theme === 'light' ? '#F6F8FB' : '#0B0E14',
        theme === 'light' ? '#FFFFFF' : '#12161F',
        theme === 'light' ? '#2563EB' : '#3B82F6',
      ]);

      // V3 红线 B 精确像素断言：零坍塌、零图标压扁、模式卡标题严格单行
      const metrics = await popup.evaluate(() => {
        const docScrollWidth = document.documentElement.scrollWidth;
        const headerSvg = document.querySelector('.wl-popup-header > svg');
        const headerSvgWidth = headerSvg ? headerSvg.getBoundingClientRect().width : 0;
        const modeTitles = [...document.querySelectorAll('.wl-mode-button strong')].map(
          (el) => el.getBoundingClientRect().height,
        );
        return { docScrollWidth, headerSvgWidth, modeTitles };
      });
      expect(metrics.docScrollWidth).toBe(360);
      expect(metrics.headerSvgWidth).toBeGreaterThanOrEqual(16);
      expect(metrics.modeTitles.length).toBe(2);
      for (const titleHeight of metrics.modeTitles) {
        expect(titleHeight).toBeLessThanOrEqual(24);
      }

      expect(await body.evaluate((root) => {
        const canvas = document.createElement('canvas').getContext('2d')!;
        const luma = (cssColor: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = cssColor;
          canvas.fillRect(0, 0, 1, 1);
          const [r = 0, g = 0, b = 0] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => value / 255)
            .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
          return r * 0.2126 + g * 0.7152 + b * 0.0722;
        };
        const ratio = (a: string, b: string) => {
          const la = luma(a);
          const lb = luma(b);
          return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const statusRatio = ratio(
          getComputedStyle(root.querySelector('.wl-popup-status')!).color,
          getComputedStyle(root).backgroundColor,
        );
        const startBtn = root.querySelector('.wl-start-button') as HTMLElement;
        const primaryRatio = ratio(
          getComputedStyle(startBtn).color,
          getComputedStyle(startBtn).backgroundColor,
        );
        return Math.min(statusRatio, primaryRatio);
      })).toBeGreaterThanOrEqual(4.5);

      await expect(body).not.toContainText('builtin:');
      await body.screenshot({ path: test.info().outputPath(`popup-${theme}-360.png`) });
      if (EVIDENCE_DIR) {
        await mkdir(EVIDENCE_DIR, { recursive: true });
        await body.screenshot({ path: join(EVIDENCE_DIR, `final-popup-${theme}-360.png`) });
      }
    }
  } finally {
    await browser.context.close();
  }
});

test('recent session opens directly from bottom of popup in an existing workbench', async () => {
  const browser = await launchExtension();
  try {
    const panel = await browser.context.newPage();
    await panel.goto(`${browser.extOrigin}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'Walkthrough Lens' })).toBeVisible();
    await panel.evaluate(async () => {
      const request = indexedDB.open('walkthrough-lens');
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction('sessions', 'readwrite');
      transaction.objectStore('sessions').put({
        id: crypto.randomUUID(), title: '最近的走查', mode: 'tab',
        startedAt: Date.now() - 12000, endedAt: Date.now(), durationMs: 12000,
        status: 'ready', outputTemplateId: 'builtin:auto-smart',
        pageContext: { url: 'https://example.test/', title: '示例', viewport: { width: 800, height: 600 } },
      });
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    });
    await panel.reload();
    const popup = await browser.context.newPage();
    await popup.setViewportSize({ width: 360, height: 560 });
    await popup.goto(`${browser.extOrigin}/popup.html`);
    await popup.evaluate(() => { chrome.sidePanel.open = async () => {}; });
    // 最近会话直接展示在主视图底部，无需展开高级选项
    await popup.getByRole('button', { name: /最近的走查/ }).click();
    await expect(panel.getByRole('region', { name: '工作台' })).toBeVisible();
    await expect(panel.getByRole('button', { name: '最近的走查' })).toBeVisible();
  } finally {
    await browser.context.close();
  }
});

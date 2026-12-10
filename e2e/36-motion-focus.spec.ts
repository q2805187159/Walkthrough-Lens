import { expect, test } from '@playwright/test';
import { launchExtension } from './helpers';

test('reduced motion stops transitions and keyboard focus remains visible in forced colors', async () => {
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    await page.goto(`${extOrigin}/popup.html`);
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.className = 'input';
      input.setAttribute('aria-label', '测试焦点');
      document.body.append(input);
      const cursor = document.createElement('span');
      cursor.className = 'stream-cursor';
      document.body.append(cursor);
    });
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    const cursor = page.locator('.stream-cursor');
    await expect(cursor).toHaveCSS('animation-name', 'none');
    const input = page.getByLabel('测试焦点');
    await input.focus();
    expect(await input.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');
    await expect(page.getByRole('button', { name: '开始录制' })).toHaveCSS('transition-duration', '0s');
  } finally {
    await context.close();
  }
});

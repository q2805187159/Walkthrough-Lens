import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchExtension } from './helpers';

const sessionId = '00000000-0000-4000-8000-000000000601';
const screenshotId = '00000000-0000-4000-8000-000000000602';
const itemId = '00000000-0000-4000-8000-000000000603';

async function seedScreenshot(page: Page) {
  await page.evaluate(async ({ sessionId, screenshotId, itemId }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 320;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 640, 320);
    context.fillStyle = '#000';
    for (let x = 0; x < 640; x += 2) context.fillRect(x, 0, 1, 320);
    const original = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Fixture encode failed')));
    });
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('walkthrough-lens');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(['sessions', 'issues', 'screenshots'], 'readwrite');
    const endedAt = Date.now();
    transaction.objectStore('sessions').put({
      id: sessionId,
      title: 'Screenshot editor fixture',
      mode: 'screen',
      outputTemplateId: 'builtin:auto-smart',
      userGoalPrompt: '',
      pageContext: {
        url: 'about:blank',
        title: 'Screenshot editor fixture',
        viewport: { width: 640, height: 320 },
        userAgent: navigator.userAgent,
      },
      startedAt: endedAt - 4_000,
      endedAt,
      durationMs: 4_000,
      status: 'ready',
    });
    transaction.objectStore('issues').put({
      id: itemId,
      sessionId,
      index: 1,
      kind: 'note',
      title: 'Mosaic validation',
      summary: '',
      steps: [],
      screenshotIds: [screenshotId],
      confidence: 1,
      reviewStatus: 'confirmed',
    });
    transaction.objectStore('screenshots').put({
      id: screenshotId,
      sessionId,
      timestampMs: 1_000,
      original,
      width: 640,
      height: 320,
      mimeType: 'image/png',
      frameNumber: 1,
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  }, { sessionId, screenshotId, itemId });
}

async function measureDialog(dialog: Locator) {
  return dialog.evaluate((element) => {
    const colors = document.createElement('canvas').getContext('2d')!;
    function luminance(color: string) {
      colors.fillStyle = color;
      colors.fillRect(0, 0, 1, 1);
      const [red, green, blue] = Array.from(colors.getImageData(0, 0, 1, 1).data.slice(0, 3), (value) => {
        const srgb = value / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    }
    const surface = getComputedStyle(element).backgroundColor;
    const controls = Array.from(element.querySelectorAll('h1, p, button:not(:disabled)')).filter(
      (control) => (control.textContent ?? '').trim().length > 0,
    );
    const ratios = controls.map((control) => {
      const style = getComputedStyle(control);
      const background = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? surface : style.backgroundColor;
      const values = [luminance(style.color), luminance(background)].sort((a, b) => b - a);
      return { text: control.textContent, contrast: (values[0]! + 0.05) / (values[1]! + 0.05), color: style.color, background };
    });
    return {
      surface,
      contrast: Math.min(...ratios.map(({ contrast }) => contrast)),
      ratios,
      overflows: element.scrollWidth > element.clientWidth,
    };
  });
}

test('screenshot editor previews on a second canvas and preserves natural pixels across save, reopen and restore', async () => {
  test.setTimeout(35_000);
  const info = test.info();
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.setViewportSize({ width: 360, height: 650 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`${extOrigin}/sidepanel.html`);
    await expect(page.getByRole('heading', { name: 'Walkthrough Lens' })).toBeVisible();
    await expect.poll(() => page.evaluate(async () =>
      (await indexedDB.databases()).some(({ name, version }) => name === 'walkthrough-lens' && (version ?? 0) >= 2),
    )).toBe(true);
    await seedScreenshot(page);
    await page.reload();
    await page.getByRole('button', { name: /Screenshot editor fixture/ })
      .or(page.getByRole('button', { name: '处理录制', exact: true })).click();
    await page.getByRole('button', { name: '查看原始录屏与素材' }).click();
    const screenshot = page.getByRole('button', { name: /^截图 1/ });
    await screenshot.click();
    const dialog = page.getByRole('dialog', { name: '编辑截图' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('canvas')).toHaveCount(2, { timeout: 3_000 });
    const toolbar = dialog.getByRole('group', { name: '截图标注工具' });
    await expect(toolbar.getByRole('button')).toHaveText(['马赛克', '涂黑', '红框', '箭头', '画笔', '编号', '文字']);
    for (const [key, label] of [
      ['m', '马赛克'],
      ['b', '涂黑'],
      ['r', '红框'],
      ['a', '箭头'],
      ['p', '画笔'],
      ['n', '编号'],
      ['t', '文字'],
    ] as const) {
      await page.keyboard.press(key);
      await expect(toolbar.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    }
    const preview = dialog.locator('canvas[data-layer="preview"]');
    const committed = dialog.locator('canvas[data-layer="committed"]');
    const readPixel = (layer: typeof preview, x: number, y: number) => layer.evaluate(
      (element, [x, y]) => Array.from((element as HTMLCanvasElement).getContext('2d')!
        .getImageData(x!, y!, 1, 1).data),
      [x, y],
    );
    const selectMosaic = dialog.getByRole('button', { name: '马赛克', exact: true });
    await expect(selectMosaic).toBeEnabled();
    await expect(committed).toHaveAttribute('width', '640');
    await expect(committed).toHaveAttribute('height', '320');
    const bounds = await preview.boundingBox();
    if (!bounds) throw new Error('Preview canvas unavailable');
    const move = (x: number, y: number) => page.mouse.move(
      bounds.x + x * bounds.width / 640, bounds.y + y * bounds.height / 320,
    );
    for (const [label, expectedMinR, expectedMaxG] of [
      ['红框', 200, 120],
      ['箭头', 200, 120],
      ['画笔', 200, 120],
    ] as const) {
      await toolbar.getByRole('button', { name: label, exact: true }).click();
      await move(160, 80);
      await page.mouse.down();
      await move(360, 80);
      await page.mouse.up();
      const drawn = await readPixel(committed, 220, 80);
      expect(drawn[0]).toBeGreaterThanOrEqual(expectedMinR);
      expect(drawn[1]).toBeLessThanOrEqual(expectedMaxG);
      await page.keyboard.press('Control+z');
      expect(await readPixel(committed, 220, 80)).toEqual([0, 0, 0, 255]);
      // Phase 6/7: Ctrl+Y 重做恢复刚撤销的标注，再撤销清理
      await page.keyboard.press('Control+y');
      const redone = await readPixel(committed, 220, 80);
      expect(redone[0]).toBeGreaterThanOrEqual(expectedMinR);
      await dialog.getByRole('button', { name: '撤销', exact: true }).click();
      expect(await readPixel(committed, 220, 80)).toEqual([0, 0, 0, 255]);
    }
    // Phase 6/7: 验证涂黑遮盖、编号圆点与文字标注
    await toolbar.getByRole('button', { name: '涂黑', exact: true }).click();
    await move(40, 40);
    await page.mouse.down();
    await move(120, 100);
    await page.mouse.up();
    const redactedPixel = await readPixel(committed, 80, 70);
    expect(redactedPixel[0]).toBeLessThanOrEqual(25);
    expect(redactedPixel[1]).toBeLessThanOrEqual(25);
    expect(redactedPixel[2]).toBeLessThanOrEqual(45);
    await dialog.getByRole('button', { name: '撤销', exact: true }).click();

    await toolbar.getByRole('button', { name: '编号', exact: true }).click();
    await move(200, 140);
    await page.mouse.down();
    await page.mouse.up();
    const pinPixel = await readPixel(committed, 200, 128);
    expect(pinPixel[0]).toBeGreaterThanOrEqual(180);
    await dialog.getByRole('button', { name: '撤销', exact: true }).click();

    await toolbar.getByRole('button', { name: '文字', exact: true }).click();
    await move(260, 160);
    await page.mouse.down();
    await page.mouse.up();
    const textInput = dialog.getByLabel('标注文字内容');
    await expect(textInput).toBeVisible();
    await textInput.fill('重点按钮');
    await textInput.press('Enter');
    await expect(textInput).toHaveCount(0);
    await dialog.getByRole('button', { name: '撤销', exact: true }).click();
    await selectMosaic.click();
    await move(160, 80);
    await page.mouse.down();
    await move(360, 220);
    await expect.poll(async () => {
      const [r, g, b] = await readPixel(preview, 180, 100);
      return Math.abs((r ?? 0) - 127) <= 8 && Math.abs((g ?? 0) - 127) <= 8 && Math.abs((b ?? 0) - 127) <= 8;
    }).toBe(true);
    expect(await readPixel(committed, 180, 100)).toEqual([0, 0, 0, 255]);
    await page.mouse.up();
    const committedMosaic = await readPixel(committed, 180, 100);
    expect(Math.abs(committedMosaic[0]! - 127)).toBeLessThanOrEqual(8);
    expect(await readPixel(committed, 400, 100)).toEqual([0, 0, 0, 255]);
    await dialog.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await readPixel(committed, 180, 100)).toEqual([0, 0, 0, 255]);
    await move(160, 80);
    await page.mouse.down();
    await move(360, 220);
    await page.mouse.up();
    await expect.poll(async () => (await measureDialog(dialog)).contrast).toBeGreaterThanOrEqual(4.5);
    const light = await measureDialog(dialog);
    await dialog.screenshot({ path: info.outputPath('screenshot-editor-light-360.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 320, height: 560 });
    await expect.poll(async () => (await measureDialog(dialog)).surface).not.toBe(light.surface);
    await expect.poll(async () => (await measureDialog(dialog)).contrast).toBeGreaterThanOrEqual(4.5);
    const dark = await measureDialog(dialog);
    expect(light.overflows).toBe(false);
    expect(dark.overflows).toBe(false);
    expect(light.contrast).toBeGreaterThanOrEqual(4.5);
    expect(dark.ratios.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
    await dialog.screenshot({ path: info.outputPath('screenshot-editor-dark-320.png') });
    await dialog.getByRole('button', { name: '保存标注', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('标注已保存');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screenshot).toBeFocused();
    await screenshot.click();
    await expect.poll(async () => {
      const [r] = await readPixel(committed, 180, 100);
      return Math.abs((r ?? 0) - 127) <= 8;
    }).toBe(true);
    await dialog.getByRole('button', { name: '还原原图', exact: true }).click();
    expect(await readPixel(committed, 180, 100)).toEqual([0, 0, 0, 255]);
    await dialog.getByRole('button', { name: '保存标注', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('标注已保存');
    await page.keyboard.press('Escape');
    await screenshot.click();
    await expect.poll(() => readPixel(committed, 180, 100)).toEqual([0, 0, 0, 255]);
  } finally {
    await context.close();
  }
});

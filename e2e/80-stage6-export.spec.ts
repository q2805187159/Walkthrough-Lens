import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchExtension, liveSw, openContentPage } from './helpers';

if (process.platform === 'win32' && process.env.WL_VERIFY_NATIVE_WINDOW === '1') {
  test('Scenario C records a changing standalone desktop application window through getDisplayMedia', async () => {
    test.setTimeout(140_000);
    const fixturePath = join(process.cwd(), 'e2e', 'desktop-window-fixture.ps1');
    const fixture = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fixturePath],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let fixtureOutput = '';
    fixture.stdout.setEncoding('utf8');
    fixture.stdout.on('data', (chunk: string) => {
      fixtureOutput += chunk;
    });
    fixture.stderr.setEncoding('utf8');
    fixture.stderr.on('data', (chunk: string) => {
      fixtureOutput += chunk;
    });
    try {
      await expect.poll(() => fixtureOutput, { timeout: 10_000 }).toContain('READY');
      const launchArguments = (test.info().project.use.launchOptions?.args ?? []).filter(
        (argument) =>
          !argument.startsWith('--auto-select-desktop-capture-source=') &&
          argument !== '--use-fake-ui-for-media-stream',
      );
      launchArguments.push('--auto-accept-camera-and-microphone-capture');
      const { context, extOrigin } = await launchExtension({ args: launchArguments });
      try {
        const panel = await context.newPage();
        await panel.goto(`${extOrigin}/sidepanel.html`);
        const content = await openContentPage(context);
        await liveSw(context).evaluate(() =>
          chrome.storage.session.set({ 'wl:micGranted': true }),
        );
        const popup = await context.newPage();
        await popup.goto(`${extOrigin}/popup.html`);
        await popup.getByRole('button', { name: '录制桌面窗口/全屏' }).click();
        await popup.getByRole('button', { name: '开始录制' }).click();
        await expect(popup.getByText(/录制中/)).toBeVisible({ timeout: 95_000 });
        await content.waitForTimeout(5_500);
        await popup.getByRole('button', { name: '完成', exact: true }).click();
        await expect
          .poll(
            async () =>
              liveSw(context).evaluate(async () => {
                const snapshot = (
                  await chrome.storage.session.get('wl:recorderSnapshot')
                )['wl:recorderSnapshot'] as { state?: string } | undefined;
                return snapshot?.state;
              }),
            { timeout: 20_000 },
          )
          .toBe('ready');
      } finally {
        await context.close();
      }
    } finally {
      fixture.kill();
    }
  });
}

test('Stage 6 V2 exports clean Markdown, complete ZIP (REPORT.md + REPORT.html + PNG), and offline magazine HTML', async () => {
  test.setTimeout(90_000);
  const { context, extOrigin } = await launchExtension();
  const sessionId = '00000000-0000-4000-8000-000000000101';
  const screenshotId = '00000000-0000-4000-8000-000000000102';
  try {
    const panel = await context.newPage();
    panel.setDefaultTimeout(8_000);
    await panel.goto(`${extOrigin}/sidepanel.html`);
    await panel.getByRole('heading', { name: 'Walkthrough Lens' }).waitFor();

    await panel.evaluate(
      async ({ sessionId, screenshotId }) => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('walkthrough-lens');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const canvas = window.document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Unable to create PNG fixture');
        const original = ctx.createImageData(canvas.width, canvas.height);
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            original.data.set(
              (x + y) % 2 ? [0, 0, 0, 255] : [254, 254, 254, 255],
              (y * canvas.width + x) * 4,
            );
          }
        }
        ctx.putImageData(original, 0, 0);
        const image = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('Unable to encode PNG fixture'))),
            'image/png',
          );
        });
        const reportJson = JSON.stringify({
          version: 2,
          title: 'Checkout V2 故障诊断报告',
          skillId: 'builtin:auto-smart',
          generatedAt: 5_000,
          blocks: [
            {
              id: 'hero-1',
              type: 'hero',
              title: 'Checkout V2 故障诊断报告',
              subtitle: '点击 Submit 提交订单返回 500 错误，需要保留输入态并提供重试。',
              badge: { text: '故障诊断 · P0', tone: 'danger' },
              meta: [
                { label: '录屏时长', value: '00:04' },
                { label: '目标页面', value: 'Checkout' },
              ],
            },
            {
              id: 'callout-1',
              type: 'callout',
              tone: 'danger',
              title: '核心结论',
              body: '提交接口抛出 HTTP 500，导致支付流程阻断。',
            },
            {
              id: 'issue-1',
              type: 'issue_card',
              severity: 'blocker',
              title: 'Submit returns 500',
              summary: '用户无法提交订单。',
              quote: { timestampLabel: '00:02', text: 'Submitting checkout fails.' },
              screenshotId,
              expected: '展示订单确认页',
              actual: '返回 500 报错',
              suggestion: '捕获 500 并保留表单状态提供重试。',
              techDetails: {
                sourceLabel: '探针实测',
                locator: 'getByRole("button", { name: "Submit" })',
                filePath: 'src/Checkout.tsx:42',
                apiEndpoint: 'POST /api/checkout',
                errorMessage: 'HTTP 500',
              },
            },
            {
              id: 'checklist-1',
              type: 'action_checklist',
              heading: '下一步修复清单',
              items: [
                { priority: 'P0', text: '修复 Checkout 提交接口 500 异常', ownerHint: '后端' },
                { priority: 'P1', text: '补充失败后表单状态保留与重试按钮', ownerHint: '前端' },
              ],
            },
          ],
        });
        const markdown = `# Checkout V2 故障诊断报告\n\n![Checkout](screenshot:${screenshotId})`;
        const transaction = database.transaction(
          ['sessions', 'events', 'transcripts', 'documents', 'screenshots'],
          'readwrite',
        );
        transaction.objectStore('sessions').put({
          id: sessionId,
          title: 'Checkout walkthrough',
          mode: 'tab',
          outputTemplateId: 'builtin:auto-smart',
          userGoalPrompt: '',
          pageContext: {
            url: 'https://example.test/checkout',
            title: 'Checkout',
            viewport: { width: 1280, height: 720 },
            userAgent: navigator.userAgent,
            frameworkDetected: 'react19',
          },
          startedAt: Date.now() - 4_000,
          endedAt: Date.now(),
          durationMs: 4_000,
          status: 'ready',
        });
        transaction.objectStore('events').put({
          id: '00000000-0000-4000-8000-000000000103',
          sessionId,
          timestampMs: 2_100,
          kind: 'click',
          target: {
            tag: 'button',
            playwrightLocator: 'getByRole("button", { name: "Submit" })',
          },
        });
        transaction.objectStore('transcripts').put({
          id: '00000000-0000-4000-8000-000000000104',
          sessionId,
          startMs: 2_000,
          endMs: 3_000,
          text: 'Submitting checkout fails.',
          provider: 'fixture',
        });
        transaction.objectStore('documents').put({
          id: '00000000-0000-4000-8000-000000000107',
          sessionId,
          title: 'Checkout V2 故障诊断报告',
          markdown,
          reportJson,
          currentVersion: 1,
          versions: [{ version: 1, markdown, reportJson, createdAt: 5_000, summary: '初始版本' }],
          updatedAt: 5_000,
        });
        transaction.objectStore('screenshots').put({
          id: screenshotId,
          sessionId,
          timestampMs: 2_100,
          original: image,
          compressed: image,
          width: canvas.width,
          height: canvas.height,
          mimeType: 'image/png',
          frameNumber: 1,
          generatedKeyframe: false,
        });
        await new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
        database.close();
      },
      { sessionId, screenshotId },
    );

    await panel.reload();
    await panel.getByRole('button', { name: /Checkout walkthrough/ }).first().click();
    const workbench = panel.getByRole('region', { name: '工作台' });

    // Open RawAssetsDrawer to mosaic & annotate screenshot 1
    await workbench.getByRole('button', { name: '查看原始录屏与素材' }).click();
    await workbench.getByRole('button', { name: /^截图 1/ }).click();
    const annotationDialog = panel.getByRole('dialog', { name: '编辑截图' });
    await expect(annotationDialog).toBeVisible();
    const surface = annotationDialog.locator('canvas[data-layer="preview"]');
    const drawStroke = async (tool: string, xOffset: number, yOffset: number) => {
      await annotationDialog.getByRole('button', { name: tool, exact: true }).click();
      const bounds = await surface.boundingBox();
      if (!bounds) throw new Error('截图画布未显示');
      await panel.mouse.move(
        bounds.x + (xOffset * bounds.width) / 320,
        bounds.y + (yOffset * bounds.height) / 180,
      );
      await panel.mouse.down();
      await panel.mouse.move(
        bounds.x + ((xOffset + 54) * bounds.width) / 320,
        bounds.y + ((yOffset + 32) * bounds.height) / 180,
        { steps: 4 },
      );
      await panel.mouse.up();
    };
    await drawStroke('红框', 48, 36);
    await drawStroke('箭头', 88, 48);
    await drawStroke('画笔', 138, 84);
    await drawStroke('红框', 15, 20);
    await annotationDialog.getByRole('button', { name: '撤销', exact: true }).click();
    await drawStroke('马赛克', 174, 40);
    await annotationDialog.getByRole('button', { name: '保存标注', exact: true }).click();
    await expect(annotationDialog.getByRole('status')).toHaveText('标注已保存');
    await annotationDialog.getByRole('button', { name: '关闭截图编辑器' }).click();
    await workbench.getByRole('button', { name: '关闭素材抽屉' }).click();

    // Verify annotated screenshot persisted in IndexedDB
    const annotatedScreenshot = await panel.evaluate(async (activeSessionId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = database.transaction('screenshots', 'readonly');
      const screenshots = await new Promise<
        Array<{ id: string; sessionId: string; annotated?: Blob; annotationOps?: unknown[]; width: number; height: number }>
      >((resolve, reject) => {
        const request = tx.objectStore('screenshots').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      return screenshots.find((s) => s.sessionId === activeSessionId && s.annotated !== undefined);
    }, sessionId);
    expect(annotatedScreenshot).toMatchObject({ width: 320, height: 180 });
    expect(annotatedScreenshot?.annotationOps).toHaveLength(4);

    // 1. Copy clean Markdown (Phase 6 zero-friction: 0 secrets -> direct export, NO blocking dialog)
    await panel.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => {
        await write(text);
        document.body.dataset.clipboardProof = text;
      };
    });
    const exportMenu = workbench.locator('summary[aria-label="导出"]');
    const privacyDialog = panel.getByRole('dialog', { name: '导出前隐私检查' });
    await exportMenu.click();
    await workbench.getByRole('button', { name: '复制精简 Markdown' }).click();
    await expect(privacyDialog).toHaveCount(0);
    await expect.poll(() => panel.locator('body').getAttribute('data-clipboard-proof')).toContain(
      '# Checkout V2 故障诊断报告',
    );
    const clipboard = await panel.locator('body').getAttribute('data-clipboard-proof');
    expect(clipboard).toContain('Submit returns 500');
    expect(clipboard).not.toContain('data:image');

    await panel.evaluate(() => { delete document.body.dataset.clipboardProof; });
    await workbench.focus();
    await workbench.press('Control+Shift+C');
    await expect.poll(() => panel.locator('body').getAttribute('data-clipboard-proof')).toContain(
      '# Checkout V2 故障诊断报告',
    );
    await expect(privacyDialog).toHaveCount(0);

    // 2. Download delivery ZIP (REPORT.md + REPORT.html with real images + AI_HANDOFF.md + data.json + mosaicked IMG_01.png)
    await exportMenu.click();
    const zipButton = workbench.getByRole('button', { name: '下载交付包 (.zip)' });
    await expect(zipButton).toBeEnabled();
    const zipDownloadPromise = panel.waitForEvent('download');
    await zipButton.click();
    await expect(privacyDialog).toHaveCount(0);
    const zipDownload = await zipDownloadPromise;
    const zipPath = test.info().outputPath('walkthrough-handoff.zip');
    await zipDownload.saveAs(zipPath);
    const zip = await JSZip.loadAsync(await readFile(zipPath));
    const markdown = await zip.file('REPORT.md')?.async('string');
    const archivedHtml = await zip.file('REPORT.html')?.async('string');
    const archivedAiHandoff = await zip.file('AI_HANDOFF.md')?.async('string');
    const data = JSON.parse((await zip.file('data.json')?.async('string')) ?? 'null') as {
      timeline: Array<{ timestampMs: number }>;
      events: Array<{ target?: { playwrightLocator?: string } }>;
      screenshots: Array<{ id: string; fileName: string }>;
    };
    const archivedPng = await zip.file('screenshots/IMG_01.png')?.async('uint8array');
    expect(markdown).toMatch(/\.\/screenshots\/IMG_\d+\.png/);
    expect(archivedHtml).toContain('Checkout V2 故障诊断报告');
    // Phase 3/6 红线 A：ZIP 内 REPORT.html 必须带真实嵌入图且包含人机双可读 JSON 与 AI 交接包
    expect(archivedHtml).toContain('data:image/');
    expect(archivedHtml).toContain('id="wl-report-data"');
    expect(archivedAiHandoff).toContain('Checkout V2 故障诊断报告');
    expect(data.timeline.map((event) => event.timestampMs)).toEqual([2_000, 2_100]);
    expect(data.events[0]?.target?.playwrightLocator).toContain('getByRole');
    expect(data.screenshots).toHaveLength(1);
    expect(data.screenshots[0]?.id).toBe(screenshotId);
    expect(archivedPng?.[0]).toBe(0x89);

    // Pixel-level proof that mosaic was baked into exported PNG
    const decoded = await panel.evaluate(
      async (bytes) => {
        const bitmap = await createImageBitmap(
          new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
        );
        const dimensions = [bitmap.width, bitmap.height];
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const drawing = canvas.getContext('2d', { willReadFrequently: true })!;
        drawing.drawImage(bitmap, 0, 0);
        const pixels = [
          ...drawing.getImageData(198, 51, 2, 1).data,
          ...drawing.getImageData(305, 140, 2, 1).data,
        ];
        bitmap.close();
        return { dimensions, pixels };
      },
      Array.from(archivedPng ?? []),
    );
    expect(decoded.dimensions).toEqual([320, 180]);
    expect(Math.abs(decoded.pixels[0]! - 127)).toBeLessThanOrEqual(8);
    expect(decoded.pixels.slice(8)).toEqual([0, 0, 0, 255, 254, 254, 254, 255]);

    // 3. Download offline HTML report & open via file:// with offline Chromium
    await exportMenu.click();
    const htmlDownloadPromise = panel.waitForEvent('download');
    await workbench.getByRole('button', { name: '下载离线 HTML 报告' }).click();
    const htmlDownload = await htmlDownloadPromise;
    const htmlPath = test.info().outputPath('walkthrough-report.html');
    await htmlDownload.saveAs(htmlPath);
    const html = await readFile(htmlPath, 'utf8');
    expect(html).toContain('data:image/');
    expect(html).toContain('<script type="application/json" id="wl-report-data">');
    expect(html).not.toContain('./screenshots/');
    expect(html).not.toContain('status-filter');
    expect(html).not.toContain('结构化事项');

    const report = await context.newPage();
    report.setDefaultTimeout(10_000);
    await context.setOffline(true);
    await report.goto(pathToFileURL(htmlPath).href);
    await expect(report.getByRole('heading', { name: 'Checkout V2 故障诊断报告' })).toBeVisible();
    const reportToc = report.getByRole('complementary', { name: '报告章节目录' });
    await expect(reportToc).toBeVisible();
    const reportImage = report.locator('main img').first();
    await expect(reportImage).toHaveJSProperty('naturalWidth', 320);

    // 3-view switcher in offline HTML: 精读 / 研发 / AI 交接
    await expect(report.locator('html')).toHaveAttribute('data-audience', 'reader');
    await report.getByRole('button', { name: '研发视图' }).click();
    await expect(report.locator('html')).toHaveAttribute('data-audience', 'engineer');
    await report.getByRole('button', { name: 'AI 交接' }).click();
    await expect(report.locator('html')).toHaveAttribute('data-audience', 'ai');
    await expect(report.locator('#wl-ai-handoff-text')).toBeVisible();
    await report.getByRole('button', { name: '精读视图' }).click();

    // Lightbox open + Escape close
    await report.locator('[data-lightbox-src]').first().press('Enter');
    await expect(report.locator('dialog#screenshot-lightbox')).toBeVisible();
    await report.keyboard.press('Escape');
    await expect(report.locator('dialog#screenshot-lightbox')).toBeHidden();

    // Theme toggle + default-collapsed tech details + interactive checklist
    await reportToc.locator('[data-action="toggle-theme"]').click();
    await expect(report.locator('html')).toHaveAttribute('data-theme', 'dark');
    const techDrawer = report.locator('details.wl-tech-drawer').first();
    await expect(techDrawer).not.toHaveAttribute('open', '');
    await techDrawer.locator('summary').click();
    await expect(techDrawer).toHaveAttribute('open', '');
    await expect(techDrawer).toContainText('src/Checkout.tsx:42');
    const checkbox = report.locator('[data-block-type="action_checklist"] input[type="checkbox"]').first();
    await checkbox.check();
    await expect(checkbox).toBeChecked();

    await context.setOffline(false);
    await report.close();

    // 4. Phase 6/7: Seed v2 containing a leaked API key -> privacy dialog MUST open with masked snippet; selecting historical v1 exports v1
    await panel.evaluate(async (activeSessionId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = database.transaction('documents', 'readwrite');
      const docs = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const req = tx.objectStore('documents').index('by-session').getAll(activeSessionId);
        req.onsuccess = () => resolve(req.result as Array<Record<string, unknown>>);
        req.onerror = () => reject(req.error);
      });
      const doc = docs[0] as {
        id: string;
        versions: Array<{ version: number; markdown: string; reportJson?: string; createdAt: number; summary: string }>;
      };
      const v1 = doc.versions[0]!;
      const v2Report = JSON.parse(v1.reportJson!) as { title: string; blocks: Array<{ type: string; body?: string; title?: string }> };
      v2Report.title = 'Checkout V2 含密钥修订版';
      v2Report.blocks[0]!.title = 'Checkout V2 含密钥修订版';
      v2Report.blocks[1]!.body = '调试发现残留密钥 sk-liveSecretToken1234567890 需要先脱敏。';
      const v2Json = JSON.stringify(v2Report);
      const v2Md = '# Checkout V2 含密钥修订版\n\n密钥 sk-liveSecretToken1234567890';
      tx.objectStore('documents').put({
        ...doc,
        title: v2Report.title,
        markdown: v2Md,
        reportJson: v2Json,
        currentVersion: 2,
        versions: [
          v1,
          { version: 2, markdown: v2Md, reportJson: v2Json, createdAt: 9_000, summary: '含敏感字段版本' },
        ],
        updatedAt: 9_000,
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      database.close();
    }, sessionId);
    await panel.reload();
    await panel.getByRole('button', { name: /Checkout walkthrough/ }).first().click();
    await panel.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => {
        await write(text);
        document.body.dataset.clipboardProof = text;
      };
    });
    // Export v2 (contains API key) -> dialog opens with masked sample, never raw full secret
    await exportMenu.click();
    await workbench.getByRole('button', { name: '复制精简 Markdown' }).click();
    await expect(privacyDialog).toBeVisible();
    await expect(privacyDialog).toContainText('可能包含服务商密钥/Token');
    await expect(privacyDialog).not.toContainText('sk-liveSecretToken1234567890');
    await privacyDialog.press('Escape');
    await expect(privacyDialog).toBeHidden();

    // Switch preview selector to historical v1 -> exports v1 directly with zero dialog
    await workbench.getByRole('tab', { name: '报告预览' }).click();
    await workbench.getByLabel('报告版本').selectOption('1');
    await exportMenu.click();
    await workbench.getByRole('button', { name: '复制精简 Markdown' }).click();
    await expect(privacyDialog).toHaveCount(0);
    await expect.poll(() => panel.locator('body').getAttribute('data-clipboard-proof')).toContain(
      '# Checkout V2 故障诊断报告',
    );
    expect(await panel.locator('body').getAttribute('data-clipboard-proof')).not.toContain('含密钥修订版');
  } finally {
    await context.close();
  }
});

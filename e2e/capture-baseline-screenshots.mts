import { chromium, type Page } from '@playwright/test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Run from an isolated checkout of d8b1413 after pnpm build.
const output = process.argv[2];
if (!output) throw new Error('Pass a directory for the baseline screenshots');
await mkdir(output, { recursive: true });

const extension = resolve('.output/chrome-mv3');
const profile = await mkdtemp(join(tmpdir(), 'wl-baseline-capture-'));
const context = await chromium.launchPersistentContext(profile, {
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  viewport: { width: 1280, height: 800 },
  headless: false,
  deviceScaleFactor: 1,
});

async function seedExample(page: Page) {
  await page.evaluate(async () => {
    const sessionId = '00000000-0000-4000-8000-000000000101';
    const screenshotId = '00000000-0000-4000-8000-000000000102';
    const database = await new Promise<IDBDatabase>((resolveDb, reject) => {
      const request = indexedDB.open('walkthrough-lens', 2);
      request.onsuccess = () => resolveDb(request.result);
      request.onerror = () => reject(request.error);
    });
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const pixels = canvas.getContext('2d');
    if (!pixels) throw new Error('Missing canvas rendering context');
    pixels.fillStyle = '#ef4444';
    pixels.fillRect(0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob>((resolveImage, reject) => canvas.toBlob(
      (blob) => blob ? resolveImage(blob) : reject(new Error('PNG fixture unavailable')),
      'image/png',
    ));
    const transaction = database.transaction(['sessions', 'issues', 'documents', 'screenshots'], 'readwrite');
    transaction.objectStore('sessions').put({
      id: sessionId, title: 'Checkout walkthrough', mode: 'tab', status: 'ready',
      outputTemplateId: 'builtin:walkthrough-review', userGoalPrompt: '',
      pageContext: {
        url: 'https://example.test/checkout', title: 'Checkout', userAgent: navigator.userAgent,
        viewport: { width: 1280, height: 720 }, frameworkDetected: 'react19',
      },
      startedAt: 1_000, endedAt: 5_000, durationMs: 4_000,
    });
    transaction.objectStore('issues').put({
      id: '00000000-0000-4000-8000-000000000105',
      sessionId, index: 1, kind: 'bug', source: 'probe',
      title: 'Submit returns 500', summary: 'The checkout request fails.',
      steps: [{
        stepNumber: 1, action: 'Click Submit',
        locator: 'getByRole("button", { name: "Submit" })',
        expectedResult: 'Order confirmation appears', screenshotId,
      }],
      suspectedCodeLocations: [{
        filePath: 'src/Checkout.tsx', line: 42,
        reason: 'Runtime probe observed the failed request.', confidence: 0.9,
      }],
      sourceQuote: { startMs: 2_000, endMs: 3_000, quote: 'It failed again.' },
      screenshotIds: [screenshotId], confidence: 0.9, reviewStatus: 'confirmed',
    });
    transaction.objectStore('documents').put({
      id: '00000000-0000-4000-8000-000000000107',
      sessionId, title: 'Checkout guide', markdown: `# Checkout guide\n\n![Checkout](screenshot:${screenshotId})`,
      currentVersion: 1, versions: [], updatedAt: 5_000,
    });
    transaction.objectStore('screenshots').put({
      id: screenshotId, sessionId, timestampMs: 2_100, original: image, compressed: image,
      width: canvas.width, height: canvas.height, mimeType: image.type,
      frameNumber: 1, generatedKeyframe: false,
    });
    await new Promise<void>((resolveCommit, reject) => {
      transaction.oncomplete = () => resolveCommit();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
}

const captures: Record<string, unknown>[] = [];

async function capture(page: Page, surface: string, width: number, height: number, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const file = `baseline-${surface}-${colorScheme}-${width}.png`;
  await page.screenshot({ path: join(output!, file), animations: 'disabled' });
  const geometry = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    requestedDark: matchMedia('(prefers-color-scheme: dark)').matches,
    userAgent: navigator.userAgent,
  }));
  captures.push({ file, width, height, ...geometry });
}

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const origin = `chrome-extension://${await worker.evaluate(() => chrome.runtime.id)}`;

  const popup = await context.newPage();
  await popup.goto(origin + '/popup.html');
  await popup.getByRole('button', { name: '录制当前标签页' }).waitFor();
  const options = await context.newPage();
  await options.goto(origin + '/options.html');
  await options.getByRole('heading', { name: '主模型连接' }).waitFor();

  const panel = await context.newPage();
  await panel.goto(origin + '/sidepanel.html');
  await panel.getByText('暂无已完成会话', { exact: false }).waitFor();
  await seedExample(panel);
  await panel.reload();
  await panel.getByRole('button', { name: '处理录制', exact: true }).click();
  const workbench = panel.getByRole('region', { name: '工作台' });
  await workbench.getByText('Submit returns 500').waitFor();

  for (const scheme of ['light', 'dark'] as const) {
    await capture(popup, 'popup', 360, 380, scheme);
    for (const width of [360, 1168]) {
      await capture(options, 'options-models', width, 900, scheme);
    }
    for (const width of [320, 400]) {
      await panel.getByRole('heading', { name: '整理工作台' }).evaluate((node) => {
        node.scrollIntoView({ block: 'start' });
      });
      await capture(panel, 'workbench', width, 800, scheme);
    }
  }

  await writeFile(join(output, 'baseline-captures.json'), JSON.stringify({
    commit: 'd8b1413799ff0cd2e490fc7d9d2029af09929b8a',
    fixture: 'Checkout walkthrough',
    capture: 'Chromium extension pages with unmodified build and synthetic IndexedDB data',
    captures,
  }, null, 2) + '\n');
} finally {
  await context.close();
}

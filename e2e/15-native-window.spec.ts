import { expect, test, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envelope, launchExtension } from './helpers';

const SOURCE_TITLE = 'Walkthrough Lens Desktop Test Window';
type RecorderStatus = { state?: string; sessionId?: string; durationMs?: number };
type CaptureColor = 'red' | 'blue';

function getStatus(page: Page): Promise<RecorderStatus> {
  return page.evaluate((message) => chrome.runtime.sendMessage(message), envelope('wl/panel', 'get-status', {}));
}

if (process.platform === 'win32') {
  test('Windows native application window is recorded, played and extracted from the same session', async () => {
    test.setTimeout(60_000);
    const sourceTitle = SOURCE_TITLE + ' ' + process.pid;
    await mkdir(test.info().outputDir, { recursive: true });
    const phaseFile = test.info().outputPath('switch-window-to-blue');
    const fixture = spawn('powershell.exe', [
      '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', join(process.cwd(), 'e2e', 'desktop-window-fixture.ps1'),
      '-SourceTitle', sourceTitle, '-PhaseFile', phaseFile,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let fixtureLog = '';
    fixture.stdout.setEncoding('utf-8').on('data', (chunk: string) => { fixtureLog += chunk; });
    fixture.stderr.setEncoding('utf-8').on('data', (chunk: string) => { fixtureLog += chunk; });

    try {
      await expect.poll(() => fixtureLog, { timeout: 10_000 }).toContain('READY nativeVisible=True');
      const args = (test.info().project.use.launchOptions?.args ?? []).filter((argument) =>
        !argument.startsWith('--auto-select-desktop-capture-source=') && argument !== '--use-fake-ui-for-media-stream');
      args.push('--auto-accept-camera-and-microphone-capture', `--auto-select-window-capture-source-by-title=${sourceTitle}`);
      const { context, extOrigin } = await launchExtension({ args });
      try {
        const panel = await context.newPage();
        await panel.goto(`${extOrigin}/sidepanel.html`);
        await panel.evaluate(async () => {
          await chrome.storage.session.set({ 'wl:micGranted': true });
          await chrome.storage.local.set({ 'wl:settings': { countdownEnabled: false, autoOpenSidePanelOnFinish: false } });
        });
        const popup = await context.newPage();
        await popup.goto(`${extOrigin}/popup.html`);
        await popup.getByRole('button', { name: /录制桌面窗口/ }).click();
        await popup.getByRole('button', { name: '开始录制' }).click();
        let pickerOpened = false;
        await expect.poll(async () => {
          const picker = context.pages().find((page) => page.url().startsWith(`${extOrigin}/capture-picker.html`));
          if (picker && !pickerOpened) {
            await picker.getByRole('button', { name: '选择窗口或屏幕' }).click();
            pickerOpened = true;
          }
          return getStatus(panel);
        }, { timeout: 15_000 }).toMatchObject({ state: 'recording' });
        const duration = async () => (await getStatus(panel)).durationMs ?? 0;
        await expect.poll(duration, { timeout: 10_000 }).toBeGreaterThanOrEqual(4_500);
        await writeFile(phaseFile, 'blue');
        await expect.poll(() => fixtureLog, { timeout: 5_000 }).toContain('PAINTED blue');
        const transitionMs = Math.round(await duration());
        const timestamps = { red: 1_800, blue: transitionMs + 1_600 };
        await expect.poll(duration, { timeout: 10_000 }).toBeGreaterThanOrEqual(timestamps.blue + 1_500);
        const { sessionId } = await getStatus(panel);
        expect(sessionId).toBeDefined();
        await popup.getByRole('button', { name: /^完成(?:并整理)?$/ }).click();
        await expect.poll(() => getStatus(panel)).toMatchObject({ state: 'ready', sessionId });
        await panel.bringToFront();
        const playback = await verifyPlayback(panel, sessionId!, timestamps);
        expect(playback.mode).toBe('screen');
        expect(playback.chunks).toBeGreaterThanOrEqual(2);
        expect(playback.width).toBeGreaterThan(350);
        expect(playback.height).toBeGreaterThan(250);
        expect(playback.playedSeconds).toBeGreaterThan(0.75);
        expectColor(playback.colors.red, 'red');
        expectColor(playback.colors.blue, 'blue');

        const extracted = [
          await extractFromPlayback(panel, sessionId!, timestamps.red, 'red'),
          await extractFromPlayback(panel, sessionId!, timestamps.blue, 'blue'),
        ];
        expect(new Set(extracted.map((frame) => frame.id)).size).toBe(2);
        const outputPath = test.info().outputPath('windows-native-application-window.json');
        await writeFile(outputPath, JSON.stringify({ sourceTitle, pickerOpened, sessionId, transitionMs, playback, extracted }, null, 2));
        await test.info().attach('windows-native-application-window.json', {
          contentType: 'application/json',
          path: outputPath,
        });
      } finally {
        await context.close();
      }
    } finally {
      fixture.kill();
      await rm(phaseFile, { force: true });
    }
  });
}

function verifyPlayback(panel: Page, id: string, timestamps: Record<CaptureColor, number>) {
  return panel.evaluate(async ({ sessionId, timestamps }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('walkthrough-lens');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = database.transaction(['sessions', 'mediaChunks'], 'readonly');
    const sessionRequest = tx.objectStore('sessions').get(sessionId);
    const chunkRequest = tx.objectStore('mediaChunks').getAll();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    database.close();
    const chunks = (chunkRequest.result as { sessionId: string; track: string; seq: number; blob: Blob }[])
      .filter((chunk) => chunk.sessionId === sessionId && chunk.track === 'av').sort((a, b) => a.seq - b.seq);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.src = URL.createObjectURL(new Blob(chunks.map(({ blob }) => blob), { type: chunks[0]?.blob.type }));
    document.body.append(video);
    try {
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('No canvas playback reader');
      const playedSeconds = await new Promise<number>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          window.clearInterval(sampling);
          reject(new Error('Native capture did not play'));
        }, 5_000);
        const sampling = window.setInterval(() => {
          if (video.currentTime <= 0.75) return;
          window.clearTimeout(timeout);
          window.clearInterval(sampling);
          resolve(video.currentTime);
        }, 75);
      });
      video.pause();
      async function readColor(timestampMs: number) {
        await new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            video.removeEventListener('seeked', seeked);
            reject(new Error('Unable to seek native recording to ' + timestampMs));
          }, 5_000);
          function seeked() {
            window.clearTimeout(timeout);
            resolve();
          }
          video.addEventListener('seeked', seeked, { once: true });
          video.currentTime = timestampMs / 1000;
        });
        ctx!.drawImage(video, 0, 0);
        return [...ctx!.getImageData(Math.round(canvas.width * 0.12), Math.round(canvas.height * 0.25), 1, 1).data];
      }
      const colors = { red: await readColor(timestamps.red), blue: await readColor(timestamps.blue) };
      return { mode: sessionRequest.result?.mode, width: video.videoWidth, height: video.videoHeight, chunks: chunks.length, playedSeconds, ...timestamps, colors };
    } finally {
      video.pause();
      URL.revokeObjectURL(video.src);
      video.remove();
    }
  }, { sessionId: id, timestamps });
}

function expectColor(rgba: number[], color: CaptureColor) {
  const [r, g, b] = rgba;
  expect(color === 'red' ? r - Math.max(g, b) : b - Math.max(r, g), `Expected ${color}, got RGBA ${rgba.join(', ')}`).toBeGreaterThan(50);
}

async function extractFromPlayback(panel: Page, sessionId: string, timestampMs: number, color: CaptureColor) {
  const result: { screenshotId?: string } = await panel.evaluate((message) => chrome.runtime.sendMessage(message),
    envelope('wl/panel', 'request-extra-frame', { sessionId, timestampMs }));
  expect(result.screenshotId).toBeDefined();
  const frame = await panel.evaluate(async (id) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('walkthrough-lens');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const row = await new Promise<{ id: string; sessionId: string; timestampMs: number; original: Blob }>((resolve, reject) => {
      const request = database.transaction('screenshots').objectStore('screenshots').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    const image = await createImageBitmap(row.original);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No image canvas reader');
    ctx.drawImage(image, 0, 0);
    const rgba = [...ctx.getImageData(Math.round(image.width * 0.12), Math.round(image.height * 0.25), 1, 1).data];
    image.close();
    return { id: row.id, sessionId: row.sessionId, timestampMs: row.timestampMs, rgba };
  }, result.screenshotId!);
  expect(frame).toMatchObject({ sessionId, timestampMs });
  expectColor(frame.rgba, color);
  return { ...frame, color };
}

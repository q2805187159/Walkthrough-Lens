import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import { envelope, launchExtension, liveSw } from './helpers';

const run = promisify(execFile);
const sessionId = '0190a5e6-0000-7000-8000-000000000501';
const transcript = [
  { start: 4, end: 8, text: '先打开结账页面。' },
  { start: 15, end: 21, text: 'Click the checkout button, 然后确认。' },
  { start: 28, end: 34, text: 'The checkout crashed. 控制台报错。' },
  { start: 39, end: 44, text: '请求返回 500, please check the response.' },
  { start: 115, end: 118, text: '这就是最后一步。End of walkthrough.' },
];

async function makeFixture(directory: string, speechWav?: string) {
  const videoPath = join(directory, 'walkthrough.webm');
  const audioPath = join(directory, 'microphone.webm');
  try {
    await run(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x163655:s=1360x768:r=2:d=120',
        ...(speechWav
          ? ['-i', speechWav]
          : ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=120']),
        '-t',
        '120',
        '-vf',
        "drawbox=x=220:y=145:w=360:h=145:color=0x69a7be:t=fill,drawbox=x=60:y=340:w=420:h=260:color=0x0f766e:t=fill:enable='gte(t,16)',drawbox=x=520:y=340:w=420:h=260:color=0x1d4ed8:t=fill:enable='gte(t,28)',drawbox=x=960:y=340:w=340:h=260:color=0x0284c7:t=fill:enable='gte(t,40)',drawbox=x=700:y=100:w=500:h=500:color=0x26734f:t=fill:enable='gte(t,60)'",
        '-c:v',
        'libvpx-vp9',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-g',
        '4',
        '-c:a',
        'libopus',
        '-b:a',
        '16k',
        videoPath,
      ],
      { timeout: 25_000, windowsHide: true },
    );
    await run(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        videoPath,
        '-map',
        '0:a:0',
        '-c:a',
        'copy',
        audioPath,
      ],
      { timeout: 10_000, windowsHide: true },
    );
  } catch (error) {
    throw new Error(
      'Generating the Stage 4 fixture requires ffmpeg with VP9 and Opus support.',
      { cause: error },
    );
  }
  return {
    video: await readFile(videoPath, 'base64'),
    audio: await readFile(audioPath, 'base64'),
  };
}

async function launchMockAsr() {
  const requests: Array<{
    path?: string;
    authorization?: string;
    audioType: string;
    audioBytes: number;
    format: FormDataEntryValue | null;
    granularities: FormDataEntryValue[];
  }> = [];
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = new Response(Buffer.concat(chunks), {
        headers: { 'Content-Type': request.headers['content-type'] ?? '' },
      });
      const form = await body.formData();
      const audio = form.get('file');
      requests.push({
        path: request.url,
        authorization: request.headers.authorization,
        audioType: audio instanceof Blob ? audio.type : '',
        audioBytes: audio instanceof Blob ? audio.size : 0,
        format: form.get('response_format'),
        granularities: form.getAll('timestamp_granularities[]'),
      });
      const glm = form.get('model') === 'glm-asr-2512';
      const accepted =
        request.url === '/success/audio/transcriptions' ||
        (request.url === '/main/audio/transcriptions' &&
          request.headers.authorization === 'Bearer fixture-main-key');
      response.writeHead(accepted ? 200 : 401, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify(
          !accepted
            ? { error: { message: 'Mock provider rejected the request' } }
            : glm
              ? { text: 'GLM audio part' }
              : {
                  text: transcript.map((segment) => segment.text).join(' '),
                  segments: transcript,
                  words: [{ word: 'checkout', start: 16, end: 16.4 }],
                },
        ),
      );
    })().catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolveStarted, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveStarted);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolveClosed, reject) => {
        server.close((error) => (error ? reject(error) : resolveClosed()));
        server.closeAllConnections();
      }),
  };
}

async function seedRecording(
  page: Page,
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  clickTimestampMs = 17_000,
) {
  await page.evaluate(
    async ({ fixture, sessionId, clickTimestampMs }) => {
      const db = await new Promise<IDBDatabase>((resolveDb, reject) => {
        const open = indexedDB.open('walkthrough-lens');
        open.onsuccess = () => resolveDb(open.result);
        open.onerror = () => reject(open.error);
      });
      const startedAt = Date.now() - 120_000;
      try {
        const tx = db.transaction(['sessions', 'events', 'mediaChunks'], 'readwrite');
        const committed = new Promise<void>((resolveCommit, reject) => {
          tx.oncomplete = () => resolveCommit();
          tx.onabort = () => reject(tx.error);
        });
        tx.objectStore('sessions').put({
          id: sessionId,
          title: 'Bilingual checkout walkthrough',
          mode: 'tab',
          outputTemplateId: 'builtin:walkthrough-review',
          userGoalPrompt: '',
          pageContext: {
            url: 'https://fixture.test/checkout',
            title: 'Checkout',
            viewport: { width: 1360, height: 768 },
            userAgent: navigator.userAgent,
            frameworkDetected: 'unknown',
          },
          startedAt,
          endedAt: startedAt + 120_000,
          durationMs: 120_000,
          status: 'ready',
        });
        const coordinates = { x: 400, y: 220, viewportW: 1360, viewportH: 768 };
        const events = [
          { timestampMs: 5000, kind: 'manual_mark' },
          {
            timestampMs: clickTimestampMs,
            kind: 'click',
            coords: coordinates,
            target: {
              tag: 'button',
              boundingBox: { x: 220, y: 145, width: 360, height: 145 },
            },
          },
          {
            timestampMs: 29_000,
            kind: 'console_error',
            errorDetail: { message: 'Checkout failed' },
          },
          {
            timestampMs: 41_000,
            kind: 'network_error',
            errorDetail: { message: 'Request failed', httpStatus: 500 },
          },
        ];
        for (const event of events) {
          tx.objectStore('events').put({ ...event, id: crypto.randomUUID(), sessionId });
        }
        for (const track of ['av', 'mic'] as const) {
          const bytes = Uint8Array.from(
            atob(track === 'av' ? fixture.video : fixture.audio),
            (char) => char.charCodeAt(0),
          );
          const mime = track === 'av' ? 'video/webm' : 'audio/webm';
          const blob = new Blob([bytes], { type: mime });
          for (let seq = 0; seq < 24; seq += 1) {
            tx.objectStore('mediaChunks').put({
              sessionId,
              track,
              seq,
              blob: blob.slice(
                Math.floor((seq * blob.size) / 24),
                Math.floor(((seq + 1) * blob.size) / 24),
                mime,
              ),
              timestampMs: startedAt + (seq + 1) * 5000,
            });
          }
        }
        await committed;
      } finally {
        db.close();
      }
    },
    { fixture, sessionId, clickTimestampMs },
  );
}

async function readArtifacts(page: Page) {
  return page.evaluate(async (sessionId) => {
    const db = await new Promise<IDBDatabase>((resolveDb, reject) => {
      const open = indexedDB.open('walkthrough-lens');
      open.onsuccess = () => resolveDb(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      function read<T>(store: string): Promise<T[]> {
        return new Promise((resolveRecords, reject) => {
          const request = db
            .transaction(store)
            .objectStore(store)
            .index('by-session')
            .getAll(sessionId);
          request.onsuccess = () => resolveRecords(request.result as T[]);
          request.onerror = () => reject(request.error);
        });
      }
      const [chunks, transcripts, screenshots] = await Promise.all([
        read<{ track: 'mic' | 'av'; seq: number; blob: Blob }>('mediaChunks'),
        read<{
          startMs: number;
          endMs: number;
          text: string;
          provider: string;
          words: Array<{ word: string; startMs: number; endMs: number }>;
        }>('transcripts'),
        read<{
          timestampMs: number;
          frameNumber: number;
          original: Blob;
          compressed: Blob;
          visualAnchor?: { nx: number; ny: number; actionKind?: string; box?: { x: number; y: number; w: number; h: number } };
        }>('screenshots'),
      ]);
      const media = await Promise.all(
        chunks.map(async (chunk) => ({
          track: chunk.track,
          seq: chunk.seq,
          size: chunk.blob.size,
          sha256: Array.from(
            new Uint8Array(
              await crypto.subtle.digest('SHA-256', await chunk.blob.arrayBuffer()),
            ),
          ),
        })),
      );
      const frames = await Promise.all(
        screenshots.map(async (frame) => {
          const original = await createImageBitmap(frame.original);
          const compressed = await createImageBitmap(frame.compressed);
          try {
            function inspect(bitmap: ImageBitmap) {
              const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
              const context = canvas.getContext('2d')!;
              context.drawImage(bitmap, 0, 0);
              const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
              let redPixels = 0;
              for (let offset = 0; offset < pixels.length; offset += 4) {
                if (
                  pixels[offset]! > 165 &&
                  pixels[offset + 1]! < 105 &&
                  pixels[offset + 2]! < 140
                )
                  redPixels += 1;
              }
              return { width: bitmap.width, height: bitmap.height, redPixels };
            }
            return {
              timestampMs: frame.timestampMs,
              frameNumber: frame.frameNumber,
              visualAnchor: frame.visualAnchor,
              original: { ...inspect(original), mime: frame.original.type },
              compressed: { ...inspect(compressed), mime: frame.compressed.type },
            };
          } finally {
            original.close();
            compressed.close();
          }
        }),
      );
      return {
        media,
        transcripts: transcripts.sort((a, b) => a.startMs - b.startMs),
        frames: frames.sort((a, b) => a.timestampMs - b.timestampMs),
      };
    } finally {
      db.close();
    }
  }, sessionId);
}

test('a 120-second recording survives an ASR failure and produces timed captions, keyframes and a storyboard on retry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wl-stage4-e2e-'));
  const mock = await launchMockAsr();
  try {
    const extensionPath = join(directory, 'extension');
    await cp(resolve('.output', 'chrome-mv3'), extensionPath, { recursive: true });
    const manifestPath = join(extensionPath, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      host_permissions?: string[];
    };
    // Grant the test server's origin in the fixture manifest to avoid the browser-native prompt.
    manifest.host_permissions = [
      ...(manifest.host_permissions ?? []),
      'http://127.0.0.1/*',
    ];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const args = (test.info().project.use.launchOptions?.args ?? []).map((arg) =>
      arg.startsWith('--load-extension=') ||
      arg.startsWith('--disable-extensions-except=')
        ? `${arg.split('=')[0]}=${extensionPath}`
        : arg,
    );
    const fixture = await makeFixture(directory);
    const { context, extOrigin } = await launchExtension({ args });
    try {
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 360, height: 920 });
      await panel.goto(`${extOrigin}/sidepanel.html`);
      await panel.getByRole('heading', { name: 'Walkthrough Lens' }).waitFor();
      await seedRecording(panel, fixture);
      await panel.reload();
      const before = await readArtifacts(panel);
      expect(before.media).toHaveLength(48);

      await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
      await panel.getByRole('button', { name: '查看原始录屏与素材' }).click();
      await panel.getByRole('tab', { name: '语音转写配置' }).click();
      const asrSource = panel.getByLabel('转写方式');
      await expect(asrSource).toHaveValue('local');
      await expect(panel.getByRole('button', { name: '切换到云端 ASR' })).toBeVisible();
      await panel.getByRole('button', { name: '切换到云端 ASR' }).click();
      await expect(asrSource).toHaveValue('independent');
      await expect(panel.getByLabel('Base URL')).toBeVisible();
      await expect(panel.getByText(/首次请求需授予对应域名访问权限/)).toBeVisible();
      expect(mock.requests).toHaveLength(0);
      await asrSource.selectOption('local');
      await expect(asrSource).toBeEnabled();
      expect(mock.requests).toHaveLength(0);
      await panel.getByLabel('转写方式').selectOption('independent');
      await panel.getByLabel('Base URL').fill(`${mock.origin}/failure`);
      await panel.getByLabel('模型 ID').fill('whisper-fixture');
      await panel.getByLabel('API Key').fill('fixture-key');
      await panel.getByRole('button', { name: '重新转写', exact: true }).click();
      await expect(panel.getByText(/HTTP 401/)).toBeVisible({ timeout: 20_000 });
      expect(await readArtifacts(panel)).toEqual(before);

      await panel.getByLabel('Base URL').fill(`${mock.origin}/success`);
      await panel.getByRole('button', { name: '重新转写', exact: true }).click();
      await expect(
        panel
          .getByRole('status')
          .filter({ hasText: '转写已完成' })
          .or(panel.getByRole('alert')),
      ).toHaveText('转写已完成', { timeout: 30_000 });
      await panel.getByRole('tab', { name: '视频与时间轴' }).click();
      await expect(panel.getByText(transcript[1]!.text, { exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(panel.getByText(transcript[4]!.text, { exact: true })).toBeVisible();
      const after = await readArtifacts(panel);
      expect(after.media).toEqual(before.media);
      expect(
        after.transcripts.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
      ).toEqual(
        transcript.map(({ start, end, text }) => ({
          startMs: start * 1000,
          endMs: end * 1000,
          text,
        })),
      );
      expect(after.transcripts[1]?.words).toContainEqual({
        word: 'checkout',
        startMs: 16_000,
        endMs: 16_400,
      });
      expect(after.frames.map(({ timestampMs }) => timestampMs)).toEqual(
        expect.arrayContaining([5000, 17_000, 29_000, 41_000, 60_000]),
      );
      expect(after.frames.map(({ frameNumber }) => frameNumber)).toEqual(
        after.frames.map((_, index) => index + 1),
      );
      const clickFrame = after.frames.find((frame) => frame.timestampMs === 17_000);
      expect(clickFrame?.original).toMatchObject({
        width: 1360,
        height: 768,
        mime: 'image/png',
        redPixels: 0,
      });
      expect(clickFrame?.compressed).toMatchObject({
        width: 1280,
        mime: 'image/webp',
        redPixels: 0,
      });
      // V3 红线 A：零烧死红圈/水印，坐标改由结构化 visualAnchor 记录
      expect(clickFrame?.visualAnchor).toMatchObject({
        actionKind: 'click',
        nx: expect.any(Number),
        ny: expect.any(Number),
        box: expect.any(Object),
      });
      const micBytes = before.media
        .filter((chunk) => chunk.track === 'mic')
        .reduce((sum, chunk) => sum + chunk.size, 0);
      expect(mock.requests).toEqual(
        ['failure', 'success'].map((provider) => ({
          path: `/${provider}/audio/transcriptions`,
          authorization: 'Bearer fixture-key',
          audioType: 'audio/webm',
          audioBytes: micBytes,
          format: 'verbose_json',
          granularities: ['segment', 'word'],
        })),
      );

      await panel.getByRole('tab', { name: /关键帧与标注/ }).click();
      const firstFrameImg = panel.getByRole('img', { name: /^截图 1/ }).first();
      await expect(firstFrameImg).toBeVisible();
      await expect
        .poll(() => firstFrameImg.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(1000);
      await expect
        .poll(() => firstFrameImg.evaluate((image: HTMLImageElement) => image.naturalHeight))
        .toBeGreaterThan(600);
      await expect
        .poll(() =>
          panel.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement;
            return scrollWidth - clientWidth;
          }),
        )
        .toBeLessThanOrEqual(0);
      const screenshot = test.info().outputPath('stage-4-side-panel.png');
      await panel.screenshot({ path: screenshot, fullPage: true });
      await test
        .info()
        .attach('stage-4-side-panel', { path: screenshot, contentType: 'image/png' });

      const extraFrame = envelope('wl/media', 'extract-frame-at', {
        sessionId,
        timestampMs: 116_000,
      });
      await expect
        .poll(() =>
          liveSw(context).evaluate(async (message) => {
            const documents = await chrome.runtime.getContexts({
              contextTypes: ['OFFSCREEN_DOCUMENT'],
            });
            if (documents.length === 0) {
              await chrome.offscreen.createDocument({
                url: 'offscreen.html',
                reasons: [chrome.offscreen.Reason.BLOBS],
                justification: 'Extract a frame from the test recording',
              });
            }
            return chrome.runtime.sendMessage(message).catch(() => undefined);
          }, extraFrame),
        )
        .toMatchObject({ screenshotId: expect.any(String), width: 1360, height: 768 });
      const addedFrame = (await readArtifacts(panel)).frames.at(-1);
      expect(addedFrame?.frameNumber).toBe(after.frames.length + 1);
      expect(addedFrame?.timestampMs).toBeGreaterThanOrEqual(116_000);
      expect(addedFrame?.timestampMs).toBeLessThanOrEqual(116_500);
      await liveSw(context).evaluate(() => chrome.offscreen.closeDocument());

      await panel.getByRole('tab', { name: '语音转写配置' }).click();
      await panel.getByLabel('模型 ID').fill('glm-asr-2512');
      await panel.getByRole('button', { name: '重新转写', exact: true }).click();
      await expect(
        panel
          .getByRole('status')
          .filter({ hasText: '转写已完成' })
          .or(panel.getByRole('alert')),
      ).toHaveText('转写已完成', { timeout: 25_000 });
      await panel.getByRole('tab', { name: '视频与时间轴' }).click();
      await expect(panel.getByText('GLM audio part', { exact: true })).toHaveCount(5, {
        timeout: 10_000,
      });
      expect(mock.requests.slice(2).map((request) => request.audioType)).toEqual(
        Array(5).fill('audio/wav'),
      );
      expect(mock.requests.slice(2).map((request) => request.audioBytes)).toEqual([
        928_044,
        928_044,
        928_044,
        928_044,
        expect.any(Number),
      ]);
      const glm = await readArtifacts(panel);
      expect(glm.transcripts.map(({ startMs }) => startMs)).toEqual([
        0, 29_000, 58_000, 87_000, 116_000,
      ]);
      expect(glm.media).toEqual(before.media);

      const options = await context.newPage();
      await options.goto(`${extOrigin}/options.html`);
      await options.getByLabel('配置名称').fill('测试主模型');
      await options.getByLabel('Base URL').fill(`${mock.origin}/main`);
      await options.getByLabel('主模型 ID').fill('chat-fixture');
      await options.getByLabel('API Key').fill('fixture-main-key');
      await options.getByRole('button', { name: '保存连接' }).click();
      await expect(options.getByText('连接已保存', { exact: true })).toBeVisible();
      await options.close();
      await panel.reload();
      await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
      await panel.getByRole('button', { name: '查看原始录屏与素材' }).click();
      await panel.getByRole('tab', { name: '语音转写配置' }).click();
      await panel.getByLabel('转写方式').selectOption('profile');
      await panel.getByLabel('主模型配置').selectOption({ label: '测试主模型' });
      await panel.getByLabel('模型 ID').fill('whisper-fixture');
      await panel.getByRole('button', { name: '重新转写', exact: true }).click();
      await expect(
        panel
          .getByRole('status')
          .filter({ hasText: '转写已完成' })
          .or(panel.getByRole('alert')),
      ).toHaveText('转写已完成', { timeout: 30_000 });
      await panel.getByRole('tab', { name: '视频与时间轴' }).click();
      await expect(panel.getByText(transcript[4]!.text, { exact: true })).toBeVisible();
      expect(mock.requests.at(-1)).toMatchObject({
        path: '/main/audio/transcriptions',
        authorization: 'Bearer fixture-main-key',
      });
      await panel.evaluate(async (id) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('walkthrough-lens');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          const tx = db.transaction('sessions', 'readwrite');
          const result = tx.objectStore('sessions').get(id);
          result.onsuccess = () => tx.objectStore('sessions').put({ ...result.result, mode: 'screen' });
          await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      }, sessionId);
      await panel.getByRole('tab', { name: '语音转写配置' }).click();
      await panel.getByRole('button', { name: '重新转写', exact: true }).click();
      await expect.poll(async () => (await readArtifacts(panel)).frames.map(({ timestampMs }) => timestampMs), { timeout: 30_000 }).toContain(60_000);

    } finally {
      await context.close();
    }
  } finally {
    await mock.close();
    if (directory.startsWith(`${resolve(tmpdir())}${sep}wl-stage4-e2e-`)) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

// Explicit end-to-end acceptance with an actual 120-second bilingual speech WAV.
// The default test above is deterministic and does not use external providers or model downloads.
const speechWav = process.env.WL_STAGE4_SPEECH_WAV;
if (speechWav) {
  test('local Whisper transcribes the 120-second bilingual recording through the extension worker', async () => {
    test.setTimeout(760_000);
    const directory = await mkdtemp(join(tmpdir(), 'wl-stage4-e2e-'));
    try {
      const fixture = await makeFixture(directory, speechWav);
      const { context, extOrigin } = await launchExtension({}, process.env.WL_STAGE4_WHISPER_CACHE_DIR);
      try {
        const panel = await context.newPage();
        panel.on('console', (message) => {
          if (message.type() === 'error') console.log('[stage4 local]', message.text());
        });
        await panel.goto(`${extOrigin}/sidepanel.html`);
        await expect(panel.getByRole('region', { name: '历史会话' })).toBeVisible();
        await seedRecording(panel, fixture, 15_700);
        await panel.reload();
        await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
        await panel.getByRole('button', { name: '查看原始录屏与素材' }).click();
        await panel.getByRole('tab', { name: '语音转写配置' }).click();
        await panel.getByLabel('转写方式').selectOption('local');
        await panel.getByRole('button', { name: '重新转写', exact: true }).click();
        await expect(
          panel.getByRole('status').or(panel.getByRole('alert')).first(),
        ).toBeVisible();
        await expect(
          panel
            .getByRole('status')
            .filter({ hasText: '转写已完成' })
            .or(panel.getByRole('alert')),
        ).toHaveText('转写已完成', { timeout: 560_000 });
        const { transcripts, frames } = await readArtifacts(panel);
        expect(transcripts.length).toBeGreaterThan(3);
        expect(
          transcripts.some((segment) => segment.words?.length > 1 && segment.startMs > 0),
        ).toBe(true);
        const text = transcripts.map((segment) => segment.text).join('\n');
        expect(text).toMatch(/\p{Script=Han}/u);
        expect(text).toMatch(/[a-zA-Z]{4}/);
        expect(transcripts[0]?.provider).toMatch(/^local:whisper-tiny:(webgpu|wasm)$/);
        const cachedFiles = await panel.evaluate(async () => {
          const cache = await caches.open('walkthrough-lens-whisper-cache');
          return (await cache.keys()).map((request) => new URL(request.url).pathname);
        });
        expect(cachedFiles.some((file) => file.endsWith('.onnx'))).toBe(true);
        expect(frames.every((frame) => frame.compressed.redPixels === 0)).toBe(true);
        await context.setOffline(true);
        await panel.getByRole('button', { name: '重新转写', exact: true }).click();
        await expect(
          panel
            .getByRole('status')
            .filter({ hasText: '转写已完成' })
            .or(panel.getByRole('alert')),
        ).toHaveText('转写已完成', { timeout: 180_000 });
        const replay = await readArtifacts(panel);
        expect(replay.transcripts.map(({ text }) => text)).toEqual(
          transcripts.map(({ text }) => text),
        );
        expect(replay.frames.map(({ timestampMs }) => timestampMs)).toEqual(
          frames.map(({ timestampMs }) => timestampMs),
        );
        await panel.getByRole('button', { name: '清空模型缓存' }).click();
        await expect(panel.getByRole('status')).toHaveText('Whisper 模型缓存已清空');
        expect(
          await panel.evaluate(() => caches.has('walkthrough-lens-whisper-cache')),
        ).toBe(false);
        expect((await readArtifacts(panel)).media).toHaveLength(48);
        const evidence = test.info().outputPath('local-whisper-evidence.json');
        await writeFile(
          evidence,
          JSON.stringify(
            {
              transcripts,
              frames,
              modelFiles: cachedFiles.length,
              offlineVerified: true,
              cacheCleared: true,
              originalChunks: 48,
            },
            undefined,
            2,
          ),
        );
        await test.info().attach('local-whisper-evidence', {
          path: evidence,
          contentType: 'application/json',
        });
      } finally {
        await context.close();
      }
    } finally {
      if (directory.startsWith(`${resolve(tmpdir())}${sep}wl-stage4-e2e-`)) {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
}

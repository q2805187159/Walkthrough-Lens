import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const proofKey = 'wl:e2e-live-request';
const maxTokens = 256;

// Installed only in the temporary extension copy, before the production worker starts.
// Forward one real, bounded request and retain only Boolean assertions and the HTTP status.
function guardLiveRequest(endpoint: string, modelId: string, tokenLimit: number, resultKey: string) {
  const originalFetch = globalThis.fetch.bind(globalThis);
  const origin = new URL(endpoint).origin;
  let sent = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), globalThis.location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.origin !== origin || method !== 'POST') return originalFetch(input, init);
    const previous = await chrome.storage.session.get(resultKey);
    if (sent || previous[resultKey]) throw new Error('Live BYOK request budget exhausted');
    sent = true;
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      model?: string; stream?: boolean; max_tokens?: number; messages?: unknown;
    };
    const proof = {
      selectedModel: body.model === modelId,
      streaming: body.stream === true,
      withinBudget: body.max_tokens === tokenLimit,
      syntheticImage: JSON.stringify(body.messages ?? []).includes('data:image/png;base64,'),
    };
    if (url.href !== endpoint || !Object.values(proof).every(Boolean)) {
      await chrome.storage.session.set({ [resultKey]: proof });
      throw new Error('Live BYOK request did not match its approved test shape');
    }
    await chrome.storage.session.set({ [resultKey]: proof });
    const response = await originalFetch(input, init);
    await chrome.storage.session.set({ [resultKey]: { ...proof, httpStatus: response.status } });
    return response;
  };
}

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function removeFixture(work: string, tempRoot: string): Promise<void> {
  const actual = await realpath(work);
  if (dirname(actual) !== tempRoot || !basename(actual).startsWith('wl-live-byok-')) {
    throw new Error('Unexpected live BYOK temporary directory');
  }
  await rm(actual, { recursive: true, force: true, maxRetries: 5 });
}

const allowLiveByok = Boolean(process.env.WL_LIVE_BYOK_URL || process.env.WL_LIVE_BYOK_KEY || process.env.WL_LIVE_BYOK_MODEL);

if (allowLiveByok) test('live BYOK streams one synthetic walkthrough response through Chromium', async () => {
  test.setTimeout(75_000);
  const rawUrl = process.env.WL_LIVE_BYOK_URL;
  const apiKey = process.env.WL_LIVE_BYOK_KEY;
  const modelId = process.env.WL_LIVE_BYOK_MODEL?.trim();
  if (!rawUrl || !apiKey || !modelId) throw new Error('Provide all three WL_LIVE_BYOK variables');
  const url = URL.parse(rawUrl);
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.hostname.includes('*')) {
    throw new Error('Live BYOK URL must be HTTPS with no embedded credentials, query, or fragment');
  }
  const baseUrl = url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const endpoint = baseUrl + '/chat/completions';
  const tempRoot = await realpath(tmpdir());
  const work = await mkdtemp(join(tempRoot, 'wl-live-byok-'));
  let context: BrowserContext | undefined;
  try {
    const extension = join(work, 'extension');
    await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      background: { service_worker: string };
      host_permissions: string[];
      optional_host_permissions: string[];
    };
    manifest.host_permissions = ['https://' + url.hostname + '/*'];
    manifest.optional_host_permissions = [];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const workerPath = join(extension, manifest.background.service_worker);
    const proofScript = '(' + guardLiveRequest.toString() + ')('
      + [endpoint, modelId, maxTokens, proofKey].map((value) => JSON.stringify(value)).join(',') + ');\n';
    await writeFile(workerPath, proofScript + await readFile(workerPath, 'utf8'));

    context = await chromium.launchPersistentContext(join(work, 'profile'), {
      headless: false,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension, '--no-first-run'],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const panel = await context.newPage();
    await panel.goto('chrome-extension://' + await worker.evaluate(() => chrome.runtime.id) + '/sidepanel.html');
    await expect.poll(() => panel.evaluate(async () =>
      (await indexedDB.databases()).some(({ name, version }) =>
        name === 'walkthrough-lens' && (version ?? 0) >= 3,
      ),
    )).toBe(true);

    const result = await panel.evaluate(async ({ baseUrl, apiKey, modelId, maxTokens, proofKey }) => {
      const sessionId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const profileId = 'live-byok-smoke';
      const templateId = 'live-byok-template';
      const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Live fixture database unavailable'));
      });
      const db = await openDb();
      try {
        const canvas = new OffscreenCanvas(48, 24);
        const drawing = canvas.getContext('2d')!;
        drawing.fillStyle = '#9fe8c2';
        drawing.fillRect(0, 0, 48, 24);
        drawing.fillStyle = '#204536';
        drawing.fillRect(12, 6, 24, 12);
        const frame = await canvas.convertToBlob({ type: 'image/png' });
        const now = Date.now();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['sessions', 'screenshots', 'transcripts'], 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(new Error('Live fixture could not be written'));
          tx.objectStore('sessions').put({
            id: sessionId, title: 'Synthetic checkout', mode: 'tab', status: 'ready',
            startedAt: now - 2000, endedAt: now, durationMs: 2000,
            outputTemplateId: templateId, userGoalPrompt: '',
            pageContext: {
              url: 'https://example.test/checkout', title: 'Synthetic checkout',
              viewport: { width: 48, height: 24 }, userAgent: '', frameworkDetected: 'unknown',
            },
          });
          tx.objectStore('screenshots').put({
            id: crypto.randomUUID(), sessionId, timestampMs: 1000, original: frame,
            width: 48, height: 24, mimeType: 'image/png', source: 'mark',
          });
          tx.objectStore('transcripts').put({
            id: crypto.randomUUID(), sessionId, startMs: 750, endMs: 1500,
            text: 'The checkout confirmation appeared.', provider: 'synthetic',
          });
        });
        await chrome.storage.local.set({
          'wl:modelProfiles': [{
            id: profileId, profileName: 'Live BYOK smoke', protocol: 'openai_compatible',
            baseUrl, apiKey, modelId, timeoutMs: 45_000,
            extraBody: { max_tokens: maxTokens, ...(/^glm-/i.test(modelId) ? { thinking: { type: 'disabled' } } : {}) },
            capabilities: { maxImagesPerTurn: 8, supportsMultiImage: true },
          }],
          'wl:outputTemplates': [{
            id: templateId, name: 'Live BYOK smoke', description: 'Synthetic checkout proof',
            systemPrompt: 'Use the supplied image and synthetic transcript as evidence. Use action message, with one short English sentence in the content field. Do not create items or a document.',
            expectedView: 'hybrid',
          }],
        });
        const port = chrome.runtime.connect({ name: 'wl/workbench-stream' });
        let deltas = 0;
        const terminal = await new Promise<string>((resolve) => {
          const complete = (result: string) => {
            clearInterval(heartbeat);
            clearTimeout(deadline);
            resolve(result);
          };
          const heartbeat = setInterval(() => port.postMessage({ type: 'heartbeat', requestId }), 10_000);
          const deadline = setTimeout(() => complete('timeout'), 50_000);
          port.onDisconnect.addListener(() => complete('disconnect'));
          port.onMessage.addListener((event: { requestId: string; type: string; delta?: string; result?: { ok: boolean } }) => {
            if (event.requestId !== requestId) return;
            if (event.type === 'text_delta' && event.delta?.length) deltas++;
            if (event.type === 'error') complete('error');
            if (event.type === 'done') complete(event.result?.ok ? 'done' : 'rejected');
          });
          port.postMessage({
            type: 'start', requestId, mode: 'chat',
            payload: { sessionId, profileId, templateId, instruction:
              'Use action message. Describe the prominent image color and the outcome in one sentence in content.' },
          });
        });
        port.disconnect();
        const messages = await new Promise<Array<{ role: string; modelProfileId?: string; content: string }>>((resolve, reject) => {
          const request = db.transaction('chatMessages').objectStore('chatMessages').index('by-session').getAll(sessionId);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(new Error('Live response could not be read'));
        });
        const answer = messages.find(({ role }) => role === 'assistant');
        const content = answer?.content.trim() ?? '';
        return {
          terminal, deltas, profileMatched: answer?.modelProfileId === profileId,
          readable: content.length >= 8 && !content.startsWith('{') && !content.startsWith('['),
          grounded: /checkout|confirm|结账|确认/i.test(content),
          visibleColor: /green|mint|teal|绿色|浅绿|深绿/i.test(content),
          request: (await chrome.storage.session.get(proofKey))[proofKey] as unknown,
        };
      } finally {
        db.close();
        await chrome.storage.local.remove(['wl:modelProfiles', 'wl:outputTemplates']);
      }
    }, { baseUrl, apiKey, modelId, maxTokens, proofKey }).catch(() => {
      throw new Error('Live BYOK browser step failed; provider details suppressed');
    });
    expect(result.request).toMatchObject({
      selectedModel: true, streaming: true, withinBudget: true, syntheticImage: true, httpStatus: 200,
    });
    expect(result).toMatchObject({ terminal: 'done', profileMatched: true, readable: true, grounded: true, visibleColor: true });
    expect(result.deltas).toBeGreaterThan(0);
    const evidence = test.info().outputPath('live-byok-evidence.json');
    await writeFile(evidence, JSON.stringify({ model: modelId, ...result }, null, 2) + '\n');
    await test.info().attach('live-byok-evidence', { path: evidence, contentType: 'application/json' });
  } finally {
    try { await context?.close(); } finally {
      await removeFixture(work, tempRoot);
    }
  }
});

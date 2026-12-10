import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { liveRunWroteThroughAgentLoop, type LiveRequestProof } from '../src/shared/liveOrganizeVerdict';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const proofKey = 'wl:e2e-live-organize';
const expectedMaxTokens = 16_384;
const maxRequests = 10;

// Installed only in the temporary extension copy. Records Boolean request-shape proofs
// and the HTTP status per call; never retains headers, the key, or response bodies.
function guardLiveOrganize(endpoint: string, modelId: string, tokenLimit: number, resultKey: string, budget: number) {
  const originalFetch = globalThis.fetch.bind(globalThis);
  const origin = new URL(endpoint).origin;
  let count = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), globalThis.location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.origin !== origin || method !== 'POST') return originalFetch(input, init);
    if (count >= budget) throw new Error('Live organize request budget exhausted');
    count += 1;
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      model?: string; stream?: boolean; max_tokens?: number; max_completion_tokens?: number;
      messages?: Array<{ role: string; tool_calls?: unknown[] }>; tools?: unknown[];
      reasoning_effort?: string; thinking?: { type?: string };
    };
    const previous = ((await chrome.storage.session.get(resultKey))[resultKey] ?? {}) as { requests?: unknown[] };
    const requests = [...(previous.requests ?? []), {
      selectedModel: body.model === modelId,
      streaming: body.stream === true,
      defaultTokenLimit: body.max_tokens === tokenLimit && body.max_completion_tokens === undefined,
      declaredTools: Array.isArray(body.tools) && body.tools.some((tool) => JSON.stringify(tool).includes('add_report_block')),
      hasToolResults: (body.messages ?? []).some((message) => message.role === 'tool'),
      thinkingLeftToModel: body.reasoning_effort === undefined,
    }];
    const response = await originalFetch(input, init);
    requests[requests.length - 1] = { ...requests[requests.length - 1], httpStatus: response.status };
    await chrome.storage.session.set({ [resultKey]: { requests } });
    return response;
  };
}

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function removeFixture(work: string, tempRoot: string): Promise<void> {
  const actual = await realpath(work);
  if (dirname(actual) !== tempRoot || !basename(actual).startsWith('wl-live-organize-')) {
    throw new Error('Unexpected live organize temporary directory');
  }
  await rm(actual, { recursive: true, force: true, maxRetries: 5 });
}

const allowLiveByok = Boolean(process.env.WL_LIVE_BYOK_URL || process.env.WL_LIVE_BYOK_KEY || process.env.WL_LIVE_BYOK_MODEL);

if (allowLiveByok) test('live GLM-5.4 organizes a short walkthrough into items through the agent loop', async () => {
  test.setTimeout(240_000);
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
  const work = await mkdtemp(join(tempRoot, 'wl-live-organize-'));
  let context: BrowserContext | undefined;
  try {
    const extension = join(work, 'extension');
    await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      background: { service_worker: string };
      host_permissions: string[]; optional_host_permissions: string[];
    };
    manifest.host_permissions = ['https://' + url.hostname + '/*'];
    manifest.optional_host_permissions = [];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const workerPath = join(extension, manifest.background.service_worker);
    const proofScript = '(' + guardLiveOrganize.toString() + ')('
      + [endpoint, modelId, expectedMaxTokens, proofKey, maxRequests].map((value) => JSON.stringify(value)).join(',') + ');\n';
    await writeFile(workerPath, proofScript + await readFile(workerPath, 'utf8'));

    context = await chromium.launchPersistentContext(join(work, 'profile'), {
      headless: false,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension, '--no-first-run'],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const panel = await context.newPage();
    await panel.goto('chrome-extension://' + await worker.evaluate(() => chrome.runtime.id) + '/sidepanel.html');
    await expect.poll(() => panel.evaluate(async () =>
      (await indexedDB.databases()).some(({ name, version }) => name === 'walkthrough-lens' && (version ?? 0) >= 3),
    )).toBe(true);

    const result = await panel.evaluate(async ({ baseUrl, apiKey, modelId, proofKey }) => {
      const sessionId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const profileId = 'live-organize';
      const templateId = 'builtin:auto-smart';
      const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Live fixture database unavailable'));
      });
      const db = await openDb();
      try {
        // A short walkthrough: one frame, two spoken lines, one console error with a probe hint.
        const canvas = new OffscreenCanvas(64, 36);
        const drawing = canvas.getContext('2d')!;
        drawing.fillStyle = '#ffffff'; drawing.fillRect(0, 0, 64, 36);
        drawing.fillStyle = '#d93025'; drawing.fillRect(8, 14, 48, 10);
        const frame = await canvas.convertToBlob({ type: 'image/png' });
        const now = Date.now();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['sessions', 'screenshots', 'transcripts', 'events'], 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(new Error('Live fixture could not be written'));
          tx.objectStore('sessions').put({
            id: sessionId, title: 'Live short checkout', mode: 'tab', status: 'ready',
            startedAt: now - 4000, endedAt: now, durationMs: 4000,
            outputTemplateId: templateId, userGoalPrompt: '',
            pageContext: { url: 'https://shop.example/checkout', title: 'Checkout', viewport: { width: 64, height: 36 }, userAgent: '', frameworkDetected: 'react19' },
          });
          tx.objectStore('screenshots').put({ id: crypto.randomUUID(), sessionId, timestampMs: 1500, original: frame, width: 64, height: 36, mimeType: 'image/png', source: 'click' });
          tx.objectStore('transcripts').put({ id: crypto.randomUUID(), sessionId, startMs: 300, endMs: 1800, text: 'I clicked submit on the checkout page and a red error banner appeared.', provider: 'synthetic' });
          tx.objectStore('transcripts').put({ id: crypto.randomUUID(), sessionId, startMs: 1900, endMs: 3600, text: 'The order was never placed, so this blocks purchase.', provider: 'synthetic' });
          tx.objectStore('events').put({
            id: crypto.randomUUID(), sessionId, timestampMs: 1500, kind: 'console_error',
            errorDetail: { message: 'Unhandled promise: submitOrder failed with 500', requestUrl: '/api/orders', httpStatus: 500 },
            sourceHint: { framework: 'react19', componentStack: ['CheckoutPage', 'SubmitButton'], filePath: 'src/checkout/SubmitButton.tsx', line: 42, resolutionMethod: 'debugStack_sourcemap' },
          });
        });
        await chrome.storage.local.set({
          'wl:modelProfiles': [{
            id: profileId, profileName: 'Live organize', protocol: 'openai_compatible',
            baseUrl, apiKey, modelId, timeoutMs: 180_000,
            extraBody: {},
            capabilities: {
              supportsNativeVideo: 'none', supportsMixedVideoAndImage: false, supportsMultiImage: true,
              maxImagesPerTurn: 8, supportsNativeAudio: false, supportsStructuredOutput: 'json_object',
              supportsToolCalling: true, maxPayloadMB: 20,
            },
          }],
          'wl:settings': { defaultModelProfileId: profileId, defaultOutputTemplateId: templateId, privacyRedactionEnabled: true },
        });
        const port = chrome.runtime.connect({ name: 'wl/workbench-stream' });
        const started = Date.now();
        const toolStarts: string[] = [];
        const statuses: string[] = [];
        let textDeltas = 0;
        const terminal = await new Promise<{ kind: string; error?: string; view?: string; tier?: string }>((resolve) => {
          const complete = (value: { kind: string; error?: string; view?: string; tier?: string }) => {
            clearInterval(heartbeat); clearTimeout(deadline); resolve(value);
          };
          const heartbeat = setInterval(() => port.postMessage({ type: 'heartbeat', requestId }), 10_000);
          const deadline = setTimeout(() => complete({ kind: 'timeout' }), 200_000);
          port.onDisconnect.addListener(() => complete({ kind: 'disconnect' }));
          port.onMessage.addListener((event: { requestId: string; type: string; tool?: string; message?: string; result?: { ok: boolean; error?: string; view?: string; tier?: string } }) => {
            if (event.requestId !== requestId) return;
            if (event.type === 'text_delta') textDeltas += 1;
            if (event.type === 'tool_start' && event.tool) toolStarts.push(event.tool);
            if (event.type === 'status' && event.message) statuses.push(event.message);
            if (event.type === 'error') complete({ kind: 'error', error: event.message });
            if (event.type === 'done') complete(event.result?.ok
              ? { kind: 'done', view: event.result.view, tier: event.result.tier }
              : { kind: 'rejected', error: event.result?.error });
          });
          port.postMessage({ type: 'start', requestId, mode: 'organize', payload: { sessionId, profileId, templateId, instruction: '' } });
        });
        port.disconnect();
        const elapsedMs = Date.now() - started;
        const readAll = (store: string) => new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).index('by-session').getAll(sessionId);
          request.onsuccess = () => resolve(request.result as unknown[]);
          request.onerror = () => reject(new Error('Live result could not be read'));
        });
        const items = await readAll('issues') as Array<{ title: string; index: number; screenshotIds: string[]; suspectedCodeLocations?: Array<{ filePath?: string }>; reviewStatus: string }>;
        const documents = await readAll('documents');
        const messages = await readAll('chatMessages') as Array<{ role: string; content: string }>;
        const errorMentioned = statuses.some((message) => /JSON 不完整|Token 上限/.test(message))
          || terminal.error !== undefined && /JSON 不完整/.test(terminal.error);
        return {
          terminal, elapsedMs, toolStarts, statuses, textDeltas,
          itemCount: items.length,
          itemsGrounded: items.length > 0 && items.every((item) => item.title.trim().length > 0 && item.index >= 1),
          itemsReferenceFrame: items.some((item) => item.screenshotIds.length > 0),
          probeLocationKept: items.some((item) => (item.suspectedCodeLocations ?? []).some((location) => location.filePath === 'src/checkout/SubmitButton.tsx')),
          documentsWritten: documents.length,
          assistantMentionsJsonError: messages.filter(({ role }) => role === 'assistant').some(({ content }) => /JSON 不完整|JSON 无效/.test(content)),
          errorMentioned,
          request: ((await chrome.storage.session.get(proofKey))[proofKey] ?? {}) as { requests?: unknown[] },
        };
      } finally {
        db.close();
        await chrome.storage.local.remove(['wl:modelProfiles', 'wl:settings']);
      }
    }, { baseUrl, apiKey, modelId, proofKey }).catch(() => {
      throw new Error('Live organize browser step failed; provider details suppressed');
    });

    const requests = (result.request.requests ?? []) as Array<Record<string, unknown>>;
    // Every call went to the chosen model, streamed, carried the injected default limit, and declared the new tools.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.length).toBeLessThanOrEqual(maxRequests);
    for (const request of requests) {
      expect(request).toMatchObject({ selectedModel: true, streaming: true, defaultTokenLimit: true, declaredTools: true, thinkingLeftToModel: true });
      expect(request.httpStatus).toBe(200);
    }
    // The agent loop ran: items landed through a tool-result round, or through a
    // single reply the model gave as a legacy envelope that the workbench honoured.
    // (GLM-5.4 does both depending on the run; neither may raise the old JSON error.)
    const verdict = liveRunWroteThroughAgentLoop({
      requests: requests as LiveRequestProof[], itemCount: result.itemCount, toolStarts: result.toolStarts,
    });
    expect(verdict.ok).toBe(true);
    // The original failure mode is gone and real items were written.
    expect(result.terminal).toMatchObject({ kind: 'done', view: 'checklist' });
    expect(result.errorMentioned).toBe(false);
    expect(result.assistantMentionsJsonError).toBe(false);
    expect(result.itemCount).toBeGreaterThanOrEqual(1);
    expect(result.itemsGrounded).toBe(true);
    expect(result.itemsReferenceFrame).toBe(true);
    // How many create_item calls a run used is not a contract: the model may call it
    // more than once per item (duplicates merge by title) or stage items through a
    // final legacy envelope as well. The contract is items >= 1, grounded and with a
    // frame reference, asserted above.
    // Whether the model also attached the probe code location is a model-quality signal
    // (GLM-5.4 varies run to run), not a crash/protocol defect: record it, do not gate on it.
    test.info().annotations.push({ type: 'probeLocationKept', description: String(result.probeLocationKept) });
    test.info().annotations.push({ type: 'writePath', description: verdict.path });
    const evidence = test.info().outputPath('live-organize-evidence.json');
    await writeFile(evidence, JSON.stringify({
      model: modelId, elapsedMs: result.elapsedMs, requestCount: requests.length, toolStarts: result.toolStarts,
      statuses: result.statuses, itemCount: result.itemCount, textDeltas: result.textDeltas, requestShapes: requests,
      writePath: verdict.path, probeLocationKept: result.probeLocationKept,
    }, null, 2) + '\n');
    await test.info().attach('live-organize-evidence', { path: evidence, contentType: 'application/json' });
  } finally {
    try { await context?.close(); } finally { await removeFixture(work, tempRoot); }
  }
});

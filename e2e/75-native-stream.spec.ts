import { expect, test, chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function runInExtension(origin: string) {
  type Event = { type: string; requestId: string; cancelled?: boolean; text?: string; delta?: string };
  const sessionId = crypto.randomUUID();
  const versionlessOpen = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('walkthrough-lens');
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => {
      if (request.result.objectStoreNames.contains('sessions')) resolve(request.result);
      else { request.result.close(); reject(new Error('Database not initialized')); }
    };
    request.onerror = () => reject(request.error);
  });
  try {
    await fetch(origin + '/ready');
    let db: IDBDatabase | undefined;
    for (let attempt = 0; attempt < 50 && !db; attempt++) {
      db = await versionlessOpen().catch(() => undefined);
      if (!db) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!db) throw new Error('Side Panel did not initialize its database');
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction('sessions', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore('sessions').put({
        id: sessionId, title: 'Long request fixture', mode: 'screen', startedAt: 1000,
        durationMs: 1000, endedAt: 2000, status: 'ready',
        outputTemplateId: 'builtin:auto-smart', userGoalPrompt: '',
        pageContext: {
          url: 'https://example.test/long-request',
          title: 'Long request fixture',
          viewport: { width: 1280, height: 800 },
          userAgent: navigator.userAgent,
          frameworkDetected: 'unknown',
        },
      });
    });
    db.close();
    await chrome.storage.local.set({ 'wl:modelProfiles': [{
      id: 'stream-fixture', profileName: 'Fixture', protocol: 'openai_compatible', baseUrl: origin,
      apiKey: 'fixture-key', modelId: 'fixture-stream', capabilities: { maxImagesPerTurn: 0 },
    }] });
    const begin = (instruction: string) => {
      const port = chrome.runtime.connect({ name: 'wl/workbench-stream' });
      const requestId = crypto.randomUUID();
      const events: Event[] = [];
      const timer = setInterval(() => {
        try { port.postMessage({ type: 'heartbeat', requestId }); } catch { clearInterval(timer); }
      }, 10_000);
      let deadline: ReturnType<typeof setTimeout>;
      const result = new Promise<Event>((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('No terminal response for ' + instruction)), 52_000);
        port.onDisconnect.addListener(() => {
          clearInterval(timer);
          clearTimeout(deadline);
          reject(new Error('Port disconnected for ' + instruction));
        });
        port.onMessage.addListener((event: Event) => {
          if (event.requestId !== requestId) return;
          events.push(event);
          if (event.type === 'done' || event.type === 'error') {
            clearInterval(timer);
            clearTimeout(deadline);
            resolve(event);
          }
        });
      });
      port.postMessage({
        type: 'start', requestId, mode: 'chat',
        payload: { sessionId, profileId: 'stream-fixture', templateId: 'builtin:auto-smart', instruction },
      });
      const disconnect = () => {
        clearInterval(timer);
        clearTimeout(deadline);
        port.disconnect();
      };
      return { port, requestId, events, result, disconnect };
    };
    const startedAt = Date.now();
    const delayed = begin('case-delayed');
    const terminal = await delayed.result;
    const elapsed = Date.now() - startedAt;
    delayed.disconnect();
    if (terminal.type !== 'done') throw new Error('Delayed request: ' + JSON.stringify(terminal));

    const waitForProvider = (scenario: string) => fetch(origin + '/started/' + scenario);
    const stopped = begin('case-stop');
    await waitForProvider('case-stop');
    stopped.port.postMessage({ type: 'abort', requestId: stopped.requestId });
    const cancellation = await stopped.result;
    stopped.disconnect();

    const interrupted = begin('case-disconnect');
    await waitForProvider('case-disconnect');
    interrupted.disconnect();
    await fetch(origin + '/closed/case-disconnect');

    const retried = begin('case-retry');
    const retry = await retried.result;
    retried.disconnect();
    await fetch(origin + '/report', { method: 'POST', body: JSON.stringify({
      extensionId: chrome.runtime.id, userAgent: navigator.userAgent,
      elapsed, delayed: delayed.events.map((event) => event.type),
      stopType: cancellation.type, stopped: cancellation.cancelled, retry: retry.type,
    }) });
  } catch (err) {
    await fetch(origin + '/report', { method: 'POST', body: JSON.stringify({ error: String(err) }) });
  }
}

test('35-second SSE header delay, Stop and reconnect on Chromium without a debugger', async () => {
  test.setTimeout(115_000);
  const dirs = await mkdtemp(join(tmpdir(), 'wl-native-stream-'));
  const extension = join(dirs, 'extension');
  await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    background: { service_worker: string };
    key?: string;
    host_permissions?: string[];
  };
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = publicKey.export({ type: 'spki', format: 'der' });
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
  manifest.key = key.toString('base64');
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  // Open the fixture page after the unpacked extension is registered on the fresh profile.
  await appendFile(join(extension, manifest.background.service_worker), `
chrome.runtime.onInstalled.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
});
`);

  const started = new Set<string>();
  const closed = new Set<string>();
  const waiters = new Map<string, () => void>();
  const requests: string[] = [];
  let resolveReport!: (report: unknown) => void;
  const report = new Promise<unknown>((resolve) => { resolveReport = resolve; });
  const announce = (event: string) => waiters.get(event)?.();
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    requests.push(path);
    if (path === '/ready') { response.end(); return; }
    if (path === '/report') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      resolveReport(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.end();
      return;
    }
    const hit = path.match(/^\/(started|closed)\/(case-[a-z]+)$/);
    if (hit) {
      const states = hit[1] === 'started' ? started : closed;
      if (states.has(hit[2]!)) response.end();
      else waiters.set(path, () => response.end());
      return;
    }
    if (path !== '/chat/completions') { response.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString('utf8');
    const scenario = [...body.matchAll(/case-(?:delayed|stop|disconnect|retry)/g)].at(-1)?.[0];
    if (!scenario || JSON.parse(body).stream !== true) { response.writeHead(422).end(); return; }
    started.add(scenario);
    announce('/started/' + scenario);
    response.on('close', () => {
      closed.add(scenario);
      announce('/closed/' + scenario);
    });
    if (scenario === 'case-stop' || scenario === 'case-disconnect') return;
    const send = () => {
      if (response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'checking' } }] }) + '\n\n');
      response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'fixture ' } }] }) + '\n\n');
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'complete' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    };
    if (scenario === 'case-delayed') {
      const timer = setTimeout(send, 35_200);
      response.once('close', () => clearTimeout(timer));
    } else send();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const panelPath = join(extension, 'sidepanel.html');
  const driver = '(' + runInExtension.toString() + ')(' + JSON.stringify(origin) + ');';
  await writeFile(join(extension, 'e2e-native-stream.js'), driver);
  await writeFile(panelPath, (await readFile(panelPath, 'utf8'))
    .replace('</body>', '<script src="./e2e-native-stream.js"></script></body>'));

  const browser = spawn(chromium.executablePath(), [
    '--user-data-dir=' + join(dirs, 'profile'),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions-except=' + extension,
    '--load-extension=' + extension,
    '--enable-logging=stderr',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const processClosed = new Promise<void>((resolve) => { browser.once('close', () => resolve()); });
  const stderr: string[] = [];
  browser.stderr.on('data', (data: Buffer) => {
    stderr.push(data.toString());
    if (stderr.length > 10) stderr.shift();
  });
  const exited = new Promise<never>((_, reject) => {
    browser.once('error', reject);
    browser.once('exit', (code, signal) => reject(new Error(`Chromium exited before reporting (${code ?? signal}): ${stderr.join('').slice(-2500)}`)));
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([report, exited, new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Native Chromium did not report within 75 seconds. ' + JSON.stringify({ requests, stderr: stderr.join('').slice(-2500), id }))), 75_000);
    })]);
    expect(result).toMatchObject({ extensionId: id, retry: 'done', stopType: 'error', stopped: true });
    const evidence = result as { elapsed: number; delayed: string[] };
    expect(evidence.elapsed).toBeGreaterThanOrEqual(35_000);
    expect(evidence.delayed).toEqual(expect.arrayContaining(['reasoning_delta', 'text_delta', 'done']));
    expect(evidence.delayed.filter((event) => event === 'text_delta')).toHaveLength(2);
    expect(closed.has('case-stop')).toBe(true);
    expect(closed.has('case-disconnect')).toBe(true);
    const evidencePath = test.info().outputPath('native-stream-evidence.json');
    await writeFile(evidencePath, JSON.stringify({ ...evidence, launchMode: 'direct Chromium process without remote debugging' }, null, 2));
    await test.info().attach('native-stream-evidence.json', { path: evidencePath, contentType: 'application/json' });
  } finally {
    clearTimeout(deadline);
    if (browser.exitCode === null && browser.signalCode === null) browser.kill();
    await processClosed;
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(dirs, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
});

import { expect, test } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchExtension } from './helpers';

function writeSseToolCalls(
  response: import('node:http').ServerResponse,
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  usage = { prompt_tokens: 2400, completion_tokens: 180, total_tokens: 2580, prompt_tokens_details: { cached_tokens: 1200 } },
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  calls.forEach((call, idx) => {
    response.write(
      `data: ${JSON.stringify({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: idx,
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                },
              ],
            },
          },
        ],
      })}\n\n`,
    );
  });
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  response.end('data: [DONE]\n\n');
}

function writeSseText(
  response: import('node:http').ServerResponse,
  text: string,
  usage = { prompt_tokens: 1800, completion_tokens: 90, total_tokens: 1890, prompt_tokens_details: { cached_tokens: 1000 } },
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function launchV4ResilienceFixture() {
  const requests: Array<{ body: Record<string, unknown>; stream: boolean }> = [];
  let seq = 0;

  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      seq += 1;
      requests.push({ body, stream: body.stream === true });

      // 1. Organize attempt #1 -> HTTP 429 with Retry-After: 1 -> tests automatic same-model retry!
      if (seq === 1) {
        response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        response.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        return;
      }

      // 2. Organize attempt #2 (automatic retry) -> init_report + issue_card
      if (seq === 2) {
        writeSseToolCalls(response, [
          {
            id: 'c_init',
            name: 'init_report',
            args: { title: 'V4 容错与上下文验收报告', subtitle: '429 自动重试后一次构建成功。' },
          },
          {
            id: 'c_issue',
            name: 'add_report_block',
            args: {
              blockType: 'issue_card',
              payload: { severity: 'blocker', title: '订单接口 500', summary: '提交失败返回 500。' },
            },
          },
        ]);
        return;
      }

      // 3. Organize final summary
      if (seq === 3) {
        writeSseText(response, '已在自动重试后完成 V4 初版报告构建。');
        return;
      }

      // 4. Manual /compact summary (non-streaming requestCompletion using active main model!)
      if (body.stream !== true && JSON.stringify(body.messages).includes('上下文压缩')) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content:
                    '## 用户核心目标与偏好\n保留订单接口 500 阻断证据\n## 关键录屏事实与已验证证据\n已验证 HTTP 500 报错',
                },
              },
            ],
          }),
        );
        return;
      }

      // 5. Chat turn -> writes a new block on subturn 1, then fails hard (401) on subturn 2 to test incremental checkpoint + Resume!
      if (seq === 5) {
        writeSseToolCalls(response, [
          {
            id: 'c_check',
            name: 'add_report_block',
            args: {
              blockType: 'action_checklist',
              payload: { heading: '修复清单', items: [{ text: '补齐服务端幂等校验', priority: 'P0' }] },
            },
          },
        ]);
        return;
      }

      if (seq === 6) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Temporary auth error during turn 2' } }));
        return;
      }

      // 7. Resume from checkpoint -> finishes smoothly!
      writeSseText(response, '已从断点恢复，修复清单已正式发布至报告 v2。');
    })().catch(() => response.writeHead(500).end());
  });

  await new Promise<void>((resolveStarted, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveStarted);
  });

  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolveClosed, reject) => {
        server.close((error) => (error ? reject(error) : resolveClosed()));
        server.closeAllConnections();
      }),
  };
}

test('V4 end-to-end: 429 same-model retry, real usage, /compact compaction divider, checkpoint resume, and redacted trace export', async () => {
  test.setTimeout(90_000);
  const mock = await launchV4ResilienceFixture();
  const directory = await mkdtemp(join(tmpdir(), 'wl-v4-agent-e2e-'));
  const extensionPath = join(directory, 'extension');
  await cp(resolve('.output', 'chrome-mv3'), extensionPath, { recursive: true });
  const manifestPath = join(extensionPath, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { host_permissions?: string[] };
  manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));

  const launchOptions = (test.info().project.use.launchOptions?.args ?? []).map((arg) =>
    arg.startsWith('--load-extension=') || arg.startsWith('--disable-extensions-except=')
      ? `${arg.split('=')[0]}=${extensionPath}`
      : arg,
  );
  const launched = await launchExtension({ args: launchOptions });
  const { context, extOrigin } = launched;

  try {
    const panel = await context.newPage();
    panel.setDefaultTimeout(15_000);
    await panel.setViewportSize({ width: 420, height: 860 });
    await panel.goto(`${extOrigin}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'Walkthrough Lens' })).toBeVisible();

    // Seed profile + ready session with transcript & screenshot directly into IndexedDB
    await panel.evaluate(async (modelOrigin) => {
      await chrome.storage.local.set({
        'wl:modelProfiles': [
          {
            id: 'v4-e2e-model',
            profileName: 'V4 Test Model',
            protocol: 'openai_compatible',
            baseUrl: modelOrigin,
            apiKey: 'sk-fixture-secret-key-999999999999',
            modelId: 'gpt-4o',
            capabilities: {
              supportsMultiImage: true,
              maxImagesPerTurn: 8,
              supportsToolCalling: true,
              contextWindow: 128_000,
            },
            builtIn: false,
          },
        ],
        'wl:settings': {
          defaultModelProfileId: 'v4-e2e-model',
          defaultOutputTemplateId: 'builtin:auto-smart',
          autoOpenSidePanelOnFinish: false,
          countdownEnabled: false,
          theme: 'light',
          agentRetry: {
            enabled: true,
            maxRetries: 2,
            baseDelayMs: 300,
            maxDelayMs: 2_000,
            streamIdleTimeoutMs: 60_000,
          },
        },
      });

      const db = await new Promise<IDBDatabase>((resolveDb, reject) => {
        const req = indexedDB.open('walkthrough-lens');
        req.onsuccess = () => resolveDb(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const sessionId = crypto.randomUUID();
        const frameId = crypto.randomUUID();
        const now = Date.now() - 20_000;
        const tx = db.transaction(['sessions', 'transcripts', 'screenshots', 'events'], 'readwrite');
        tx.objectStore('sessions').put({
          id: sessionId,
          title: 'V4 容错验收会话',
          mode: 'tab',
          startedAt: now,
          endedAt: now + 15_000,
          durationMs: 15_000,
          status: 'ready',
          outputTemplateId: 'builtin:auto-smart',
          userGoalPrompt: '',
          pageContext: {
            url: 'https://shop.example.test/checkout',
            title: 'Checkout',
            viewport: { width: 1280, height: 720 },
            userAgent: 'Chrome',
            frameworkDetected: 'react19',
          },
        });
        tx.objectStore('transcripts').put({
          id: crypto.randomUUID(),
          sessionId,
          startMs: 1_000,
          endMs: 8_000,
          text: '点击提交订单后返回 500 错误',
          provider: 'fixture',
        });
        tx.objectStore('events').put({
          id: crypto.randomUUID(),
          sessionId,
          timestampMs: 4_000,
          kind: 'network_error',
          errorDetail: { message: 'Internal Server Error', requestUrl: '/api/orders', httpStatus: 500 },
        });
        const tinyWebp = new Blob(['RIFF\x00\x00\x00\x00WEBP'], { type: 'image/webp' });
        tx.objectStore('screenshots').put({
          id: frameId,
          sessionId,
          timestampMs: 4_000,
          width: 1280,
          height: 720,
          original: tinyWebp,
          cleanWebp: tinyWebp,
          compressed: tinyWebp,
          mimeType: 'image/webp',
          generatedKeyframe: true,
        });
        await new Promise<void>((res, rej) => {
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
      } finally {
        db.close();
      }
    }, mock.origin);

    await panel.reload();
    await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
    const workbench = panel.getByRole('region', { name: '工作台' });

    // 1. Trigger organize -> hits 429 once -> auto-retries on SAME model -> succeeds!
    await workbench.getByRole('button', { name: '一键生成精美报告' }).click();
    const readyCard = workbench.getByRole('region', { name: '报告已就绪' });
    await expect(readyCard).toBeVisible({ timeout: 25_000 });
    await expect(readyCard).toContainText('V4 容错与上下文验收报告');
    // Verify 429 retry happened transparently on the same model
    expect(mock.requests.length).toBeGreaterThanOrEqual(3);
    // Verify stream_options.include_usage was sent
    expect(mock.requests[0]?.body).toMatchObject({ stream_options: { include_usage: true } });

    // 2. Context Meter pill is visible + manual `/compact 保留 500 报错` creates collapsible compaction divider!
    const meterBtn = workbench.locator('button.copilot-context-pill');
    await expect(meterBtn).toBeVisible();
    const composer = workbench.getByRole('textbox', { name: '向 Agent 提问或微调报告' });
    await composer.fill('/compact 保留 500 报错');
    await workbench.getByRole('button', { name: '发送' }).click();
    const compactionDivider = workbench.getByTestId('transcript-compaction');
    await expect(compactionDivider).toBeVisible({ timeout: 15_000 });
    await expect(compactionDivider).toContainText('已手动压缩上下文');

    // 3. Chat turn fails on subturn 2 (401) AFTER writing staged action_checklist -> Recovery banner appears -> Resume publishes v2!
    await composer.fill('补充一条修复清单');
    await workbench.getByRole('button', { name: '发送' }).click();
    const recoveryBanner = workbench.getByRole('alert', { name: '断点恢复' });
    await expect(recoveryBanner).toBeVisible({ timeout: 15_000 });
    await expect(recoveryBanner).toContainText('已保留 3 个报告模块草稿');

    // Verify follow-up chat request carried compaction summary & NO re-attached base64 images
    const chatReq = mock.requests[4]?.body;
    expect(JSON.stringify(chatReq)).toContain('保留订单接口 500 阻断证据');
    expect(JSON.stringify(chatReq)).not.toContain('data:image/');

    // Click "从断点继续" -> resumes smoothly and updates report to v2!
    await recoveryBanner.getByRole('button', { name: '从断点继续' }).click();
    await expect(workbench.getByText('已从断点恢复，修复清单已正式发布至报告 v2。')).toBeVisible({
      timeout: 15_000,
    });
    await expect(readyCard).toContainText('v2');
    await expect(recoveryBanner).toBeHidden();

    // 4. Export redacted diagnostic trace (.json) -> verify schemaVersion, runs, and ZERO API key leakage!
    await workbench.locator('summary[aria-label="导出"]').click();
    const downloadPromise = panel.waitForEvent('download');
    await workbench.getByRole('button', { name: '导出 Agent 诊断轨迹 (.json)' }).click();
    const download = await downloadPromise;
    const tracePath = test.info().outputPath('v4-agent-trace.json');
    await download.saveAs(tracePath);
    const traceRaw = await readFile(tracePath, 'utf8');
    expect(traceRaw).not.toContain('sk-fixture-secret-key-999999999999');
    const trace = JSON.parse(traceRaw) as { schemaVersion: number; redacted: boolean; runs: unknown[] };
    expect(trace.schemaVersion).toBe(1);
    expect(trace.redacted).toBe(true);
    expect(trace.runs.length).toBeGreaterThanOrEqual(2);
  } finally {
    await context.close();
    await mock.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Real-Chromium regression: report-viewer TOC click never hangs on loading AND 5 consecutive timeouts/drops auto-retry seamlessly', async () => {
  test.setTimeout(90_000);
  let seq = 0;
  const server = createServer((request, response) => {
    void (async () => {
      for await (const _chunk of request) {
        // drain
      }
      seq += 1;
      // Fail 5 consecutive times with transient gateway/timeout/stream-drop errors -> default 5x auto-retry MUST recover on 6th attempt!
      if (seq === 1) {
        response.writeHead(524, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Cloudflare gateway timeout' } }));
        return;
      }
      if (seq === 2) {
        response.writeHead(502, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Bad Gateway' } }));
        return;
      }
      if (seq === 3) {
        // Premature empty SSE drop
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end();
        return;
      }
      if (seq === 4) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 503, message: 'Service temporarily overloaded' } }));
        return;
      }
      if (seq === 5) {
        response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        response.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        return;
      }
      if (seq === 6) {
        writeSseToolCalls(response, [
          {
            id: 'c_init_5x',
            name: 'init_report',
            args: { title: '五次自动重试与目录跳转验收报告', subtitle: '经历 5 次瞬时异常后自动恢复成功。' },
          },
          {
            id: 'c_flow_5x',
            name: 'add_report_block',
            args: {
              blockType: 'visual_flow',
              payload: {
                heading: '全局路径总览',
                nodes: [
                  { label: '打开页面', status: 'ok' },
                  { label: '提交保存', status: 'fail' },
                ],
              },
            },
          },
          {
            id: 'c_issue_5x',
            name: 'add_report_block',
            args: {
              blockType: 'issue_card',
              payload: { severity: 'high', title: '保存接口超时异常', summary: '请求在弱网下超时后经自动重试恢复。' },
            },
          },
          {
            id: 'c_check_5x',
            name: 'add_report_block',
            args: {
              blockType: 'action_checklist',
              payload: { heading: '回归清单', items: [{ text: '验证目录点击不卡加载', priority: 'P0' }] },
            },
          },
        ]);
        return;
      }
      writeSseText(response, '已完成 5 次自动重试并成功构建完整报告。');
    })().catch(() => response.writeHead(500).end());
  });

  await new Promise<void>((resolveStarted, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveStarted);
  });
  const modelOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

  const directory = await mkdtemp(join(tmpdir(), 'wl-toc-retry-e2e-'));
  const extensionPath = join(directory, 'extension');
  await cp(resolve('.output', 'chrome-mv3'), extensionPath, { recursive: true });
  const manifestPath = join(extensionPath, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { host_permissions?: string[] };
  manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));

  const launchOptions = (test.info().project.use.launchOptions?.args ?? []).map((arg) =>
    arg.startsWith('--load-extension=') || arg.startsWith('--disable-extensions-except=')
      ? `${arg.split('=')[0]}=${extensionPath}`
      : arg,
  );
  const launched = await launchExtension({ args: launchOptions });
  const { context, extOrigin } = launched;

  try {
    const panel = await context.newPage();
    panel.setDefaultTimeout(20_000);
    await panel.setViewportSize({ width: 420, height: 860 });
    await panel.goto(`${extOrigin}/sidepanel.html`);

    const seededSessionId = await panel.evaluate(async (originUrl) => {
      await chrome.storage.local.set({
        'wl:modelProfiles': [
          {
            id: 'retry-5x-model',
            profileName: 'Retry 5x Model',
            protocol: 'openai_compatible',
            baseUrl: originUrl,
            apiKey: 'sk-test-5x',
            modelId: 'gpt-4o',
            capabilities: {
              supportsMultiImage: true,
              maxImagesPerTurn: 8,
              supportsToolCalling: true,
              contextWindow: 128_000,
            },
            builtIn: false,
          },
        ],
        'wl:settings': {
          defaultModelProfileId: 'retry-5x-model',
          defaultOutputTemplateId: 'builtin:auto-smart',
          autoOpenSidePanelOnFinish: false,
          countdownEnabled: false,
          theme: 'light',
          // Omit maxRetries intentionally to verify the new default (5 automatic retries)!
          agentRetry: {
            enabled: true,
            baseDelayMs: 200,
            maxDelayMs: 1_000,
            streamIdleTimeoutMs: 60_000,
          },
        },
      });

      const db = await new Promise<IDBDatabase>((resolveDb, reject) => {
        const req = indexedDB.open('walkthrough-lens');
        req.onsuccess = () => resolveDb(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const sid = crypto.randomUUID();
        const frameId = crypto.randomUUID();
        const now = Date.now() - 15_000;
        const tx = db.transaction(['sessions', 'transcripts', 'screenshots'], 'readwrite');
        tx.objectStore('sessions').put({
          id: sid,
          title: '5次重试与目录验收',
          mode: 'tab',
          startedAt: now,
          endedAt: now + 10_000,
          durationMs: 10_000,
          status: 'ready',
          outputTemplateId: 'builtin:auto-smart',
          userGoalPrompt: '',
          pageContext: {
            url: 'https://app.example.test/form',
            title: 'Form',
            viewport: { width: 1280, height: 720 },
            userAgent: 'Chrome',
            frameworkDetected: 'react19',
          },
        });
        tx.objectStore('transcripts').put({
          id: crypto.randomUUID(),
          sessionId: sid,
          startMs: 500,
          endMs: 6_000,
          text: '验证五次自动重试以及全屏报告左侧目录点击跳转',
          provider: 'fixture',
        });
        const tinyWebp = new Blob(['RIFF\x00\x00\x00\x00WEBP'], { type: 'image/webp' });
        tx.objectStore('screenshots').put({
          id: frameId,
          sessionId: sid,
          timestampMs: 3_000,
          width: 1280,
          height: 720,
          original: tinyWebp,
          cleanWebp: tinyWebp,
          compressed: tinyWebp,
          mimeType: 'image/webp',
          generatedKeyframe: true,
        });
        await new Promise<void>((res, rej) => {
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        return sid;
      } finally {
        db.close();
      }
    }, modelOrigin);

    await panel.reload();
    await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
    const workbench = panel.getByRole('region', { name: '工作台' });

    // 1. Trigger report generation -> MUST survive 5 consecutive failures automatically WITHOUT manual resume!
    await workbench.getByRole('button', { name: '一键生成精美报告' }).click();
    const readyCard = workbench.getByRole('region', { name: '报告已就绪' });
    await expect(readyCard).toBeVisible({ timeout: 30_000 });
    await expect(readyCard).toContainText('五次自动重试与目录跳转验收报告');
    await expect(workbench.getByRole('alert', { name: '断点恢复' })).toBeHidden();
    expect(seq).toBeGreaterThanOrEqual(7);

    // 2. Open full-screen report-viewer and click EVERY sidebar TOC item -> MUST NEVER hang on "正在加载报告…"
    const viewer = await context.newPage();
    await viewer.setViewportSize({ width: 1360, height: 900 });
    await viewer.goto(`${extOrigin}/report-viewer.html?sessionId=${encodeURIComponent(seededSessionId)}`);
    const frame = viewer.frameLocator('#viewer-frame');
    await expect(frame.locator('.wl-hero-title')).toContainText('五次自动重试与目录跳转验收报告', { timeout: 15_000 });

    const tocLinks = frame.locator('.wl-toc .wl-toc-link');
    const tocCount = await tocLinks.count();
    expect(tocCount).toBeGreaterThanOrEqual(3);

    // Click last TOC link, then second TOC link -> verify report stays mounted, active class updates, NO "正在加载报告…"
    await tocLinks.nth(tocCount - 1).click();
    await expect(frame.locator('#viewer-status')).toHaveCount(0);
    await expect(frame.locator('.wl-hero-title')).toBeVisible();
    await expect(tocLinks.nth(tocCount - 1)).toHaveClass(/is-active/);

    await tocLinks.nth(1).click();
    await expect(frame.locator('#viewer-status')).toHaveCount(0);
    await expect(tocLinks.nth(1)).toHaveClass(/is-active/);

    // Switch to AI handoff view, then click TOC link -> must auto-return to reading view cleanly!
    await frame.locator('.wl-toc [data-audience-btn="ai"]').click();
    await expect(frame.locator('html')).toHaveAttribute('data-audience', 'ai');
    await tocLinks.nth(tocCount - 1).click();
    await expect(frame.locator('html')).toHaveAttribute('data-audience', 'reader');
    await expect(frame.locator('#viewer-status')).toHaveCount(0);
  } finally {
    await context.close();
    await new Promise<void>((resolveClosed, reject) => {
      server.close((error) => (error ? reject(error) : resolveClosed()));
      server.closeAllConnections();
    });
    await rm(directory, { recursive: true, force: true });
  }
});

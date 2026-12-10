import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chooseWindowsDisplay, launchExtension, liveSw, openContentPage } from './helpers';

const EVIDENCE_DIR = process.env.WL_V3_EVIDENCE_DIR || process.env.WL_V2_EVIDENCE_DIR;

async function saveEvidenceScreenshot(
  page: import('@playwright/test').Page,
  fileName: string,
  fullPage = true,
) {
  const outputPath = test.info().outputPath(fileName);
  await page.screenshot({ path: outputPath, fullPage });
  if (EVIDENCE_DIR) {
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE_DIR, fileName), fullPage });
  }
}

function extractFirstScreenshotId(messages: unknown): string | undefined {
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (msg && typeof msg === 'object' && (msg as { role?: string }).role === 'tool') {
        const content = (msg as { content?: unknown }).content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content.map((part) => (part && typeof part === 'object' ? String((part as { text?: unknown }).text ?? '') : '')).join('')
              : '';
        try {
          const parsed = JSON.parse(text) as { frames?: Array<{ id?: string }> };
          if (parsed.frames?.[0]?.id) return parsed.frames[0].id;
        } catch {
          // fall through to regex
        }
      }
    }
  }
  const serialized = JSON.stringify(messages ?? '');
  const match = serialized.match(
    /\\"id\\"\s*:\s*\\"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\"/i,
  );
  return match?.[1];
}

function writeSseToolCalls(
  response: import('node:http').ServerResponse,
  reasoning: string,
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  fillerContent?: string,
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (reasoning) {
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: reasoning } }] })}\n\n`,
    );
  }
  if (fillerContent) {
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: fillerContent } }] })}\n\n`,
    );
  }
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
  response.write(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  );
  response.end('data: [DONE]\n\n');
}

function writeSseText(
  response: import('node:http').ServerResponse,
  reasoning: string,
  chunks: string[],
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (reasoning) {
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: reasoning } }] })}\n\n`,
    );
  }
  for (const chunk of chunks) {
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: chunk } }] })}\n\n`,
    );
  }
  response.write(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
  );
  response.end('data: [DONE]\n\n');
}

async function launchV2AgentFixture() {
  const requests: Array<{ authorization?: string; body: Record<string, unknown> }> = [];
  const asrRequests: Array<{ authorization?: string; bytes: number; path?: string }> = [];
  let cachedBlockId = 'callout-1';
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const requestBody = Buffer.concat(chunks);
      if (request.url?.endsWith('/audio/transcriptions')) {
        const parsed = await new Response(requestBody, {
          headers: { 'Content-Type': request.headers['content-type'] ?? '' },
        }).formData();
        const audio = parsed.get('file');
        asrRequests.push({
          authorization: request.headers.authorization,
          path: request.url,
          bytes: audio instanceof Blob ? audio.size : 0,
        });
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            text: '我打开结账页面准备提交订单，点击提交后接口返回 500，页面报错但没有保留表单也没有重试入口。',
            segments: [
              { start: 0.5, end: 5.0, text: '我打开结账页面准备提交订单。' },
              { start: 6.0, end: 11.5, text: '点击提交后接口直接返回 500，页面红框报错。' },
              { start: 12.0, end: 15.2, text: '希望失败时保留输入并提供重试按钮，排查 SubmitButton。' },
            ],
          }),
        );
        return;
      }

      const body = JSON.parse(requestBody.toString('utf8')) as Record<string, unknown>;
      requests.push({ authorization: request.headers.authorization, body });
      const turn = requests.length;

      if (turn === 1) {
        writeSseToolCalls(response, '先读取本次 16 秒短录屏的语音转写、关键帧和异常事件。', [
          { id: 'call_evidence', name: 'get_session_evidence', args: {} },
        ]);
        return;
      }

      if (turn === 2) {
        const screenshotId = extractFirstScreenshotId(body.messages);
        writeSseToolCalls(
          response,
          '这是一段短录屏，构建人机双可读的 V3 故障诊断报告（含视觉路径条、故事叙述、聚光圆标与特写放大镜）。',
          [
            {
              id: 'call_init',
              name: 'init_report',
              args: {
                title: '结账提交 500 故障诊断报告',
                subtitle: '点击提交订单后接口返回 500，页面未保留表单状态且缺少重试引导',
                badge: { text: 'Bug 诊断 · P0', tone: 'danger' },
                meta: [
                  { label: '录屏时长', value: '00:16' },
                  { label: '目标页面', value: 'Checkout' },
                  { label: '影响等级', value: '阻断下单' },
                ],
              },
            },
            {
              id: 'call_vf',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'visual_flow',
                  heading: '完整交互路径一览',
                  nodes: [
                    {
                      label: '点击提交订单',
                      caption: '结账页点击主提交按钮',
                      timestampLabel: '00:02',
                      status: 'fail',
                      ...(screenshotId ? { screenshotId } : {}),
                    },
                    {
                      label: '接口返回 500 报错',
                      caption: 'POST /api/orders 失败并丢失输入',
                      timestampLabel: '00:06',
                      status: 'warn',
                      ...(screenshotId ? { screenshotId } : {}),
                    },
                  ],
                },
              },
            },
            {
              id: 'call_narr',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'narrative',
                  heading: '事件背景与影响分析',
                  body: '用户在结账页完成信息填写后点击「Submit」按钮，提交接口直接抛出 500 错误并清空表单交互态。\n\n结合 00:02 的真实点击事件与 00:06 的口述反馈，阻断点同时存在于后端 500 异常与前端缺少状态保持与重试机制。',
                },
              },
            },
            {
              id: 'call_b1',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'callout',
                  tone: 'danger',
                  title: '核心结论：提交接口 500 导致下单链路中断',
                  body: '在结账页点击「Submit」触发 POST /api/orders 返回 HTTP 500，当前前端直接报错清空交互态，需补齐容错保留与后端排查。',
                },
              },
            },
            {
              id: 'call_b2',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'step_timeline',
                  heading: '核心操作复现时间线',
                  steps: [
                    {
                      stepNumber: 1,
                      timestampLabel: '00:02',
                      timestampMs: 2000,
                      title: '点击结账页提交订单按钮',
                      description: '填写完商品信息后点击主按钮，触发下单请求并抛出 500 异常。',
                      expectedResult: '保留已填表单并展示重试入口',
                      ...(screenshotId
                        ? {
                            screenshotId,
                            screenshotCaption: '提交订单触发 500 报错画面',
                            focus: {
                              nx: 0.42,
                              ny: 0.36,
                              box: { x: 0.30, y: 0.28, w: 0.24, h: 0.16 },
                              pinNumber: 1,
                              pinLabel: 'Submit 按钮',
                            },
                          }
                        : {}),
                      locator: 'getByRole("button", { name: "Submit" })',
                    },
                  ],
                },
              },
            },
            {
              id: 'call_b3',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'issue_card',
                  severity: 'blocker',
                  title: 'SubmitButton 提交订单返回 500 且无重试入口',
                  summary: '用户无法完成支付且表单状态丢失，直接影响结账转化率。',
                  quote: { timestampLabel: '00:06', text: '点击提交后接口直接返回 500，页面红框报错。' },
                  ...(screenshotId ? { screenshotId } : {}),
                  expected: '失败时保留已填表单并展示清晰的重试引导按钮',
                  actual: '接口 500 后表单态未保留，只能刷新重填',
                  suggestion: '在 SubmitButton 捕获异常并保留表单状态，渲染重试按钮。',
                  techDetails: {
                    sourceLabel: '探针实测',
                    locator: 'getByRole("button", { name: "Submit" })',
                    filePath: 'src/checkout.tsx:21',
                    componentStack: 'Checkout → SubmitButton',
                    apiEndpoint: 'POST /api/orders',
                    errorMessage: '500 Internal Server Error',
                  },
                },
              },
            },
            {
              id: 'call_b4',
              name: 'add_report_block',
              args: {
                block: {
                  type: 'action_checklist',
                  heading: '下一步修复行动清单',
                  items: [
                    { priority: 'P0', text: '在 SubmitButton catch 分支保留当前表单状态并渲染重试按钮', ownerHint: '前端' },
                    { priority: 'P1', text: '排查 POST /api/orders 500 服务端日志并补齐幂等校验', ownerHint: '后端' },
                  ],
                },
              },
            },
          ],
          '...',
        );
        return;
      }

      if (turn === 3) {
        const serialized = JSON.stringify(body.messages ?? '');
        const match = serialized.match(/"blockId"\s*:\s*"(callout-\d+)"/);
        if (match?.[1]) cachedBlockId = match[1];
        writeSseText(response, '', [
          '已根据本次短录屏生成精炼的故障诊断报告，',
          '包含核心结论、复现时间线、代码位置证据与行动清单。',
        ]);
        return;
      }

      if (turn === 4) {
        writeSseToolCalls(response, '正在按用户要求精准更新核心结论模块。', [
          {
            id: 'call_upd',
            name: 'update_report_block',
            args: {
              blockId: cachedBlockId,
              block: {
                type: 'callout',
                tone: 'danger',
                title: '核心结论（已补充回滚预案）',
                body: '在结账页点击「Submit」触发 500 报错。建议立即切换回上一稳定版本的支付网关配置作为应急回滚预案。',
              },
            },
          },
        ]);
        return;
      }

      writeSseText(response, '', ['已将应急回滚预案补充进核心结论模块，右侧报告预览已同步刷新为 v2。']);
    })().catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolveStarted, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveStarted);
  });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    asrRequests,
    close: () =>
      new Promise<void>((resolveClosed, reject) => {
        server.close((error) => (error ? reject(error) : resolveClosed()));
        server.closeAllConnections();
      }),
  };
}

async function seedProfiles(page: import('@playwright/test').Page, modelOrigin: string) {
  await page.evaluate(
    async ({ modelOrigin }) => {
      await chrome.storage.local.set({
        'wl:modelProfiles': [
          {
            id: 'fixture-vision',
            profileName: 'Fixture Vision',
            protocol: 'openai_compatible',
            baseUrl: modelOrigin,
            apiKey: 'fixture-key',
            modelId: 'fixture-vision-model',
            capabilities: {
              supportsMultiImage: true,
              maxImagesPerTurn: 8,
              supportsToolCalling: true,
            },
            builtIn: false,
          },
        ],
        'wl:settings': {
          defaultModelProfileId: 'fixture-vision',
          defaultOutputTemplateId: 'builtin:auto-smart',
          autoOpenSidePanelOnFinish: false,
          countdownEnabled: false,
          theme: 'light',
          asrDefaults: {
            mode: 'cloud',
            preset: 'custom',
            baseUrl: modelOrigin,
            apiKey: 'fixture-asr-key',
            modelId: 'whisper-fixture',
          },
        },
      });
    },
    { modelOrigin },
  );
}

test('records a real 15s short walkthrough, builds V2 interactive report via 6 atomic tools, and verifies fullscreen HTML', async () => {
  test.setTimeout(120_000);
  const mock = await launchV2AgentFixture();
  const directory = await mkdtemp(join(tmpdir(), 'wl-v2-workbench-e2e-'));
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
    panel.setDefaultTimeout(10_000);
    await panel.setViewportSize({ width: 420, height: 860 });
    await panel.goto(`${extOrigin}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'Walkthrough Lens' })).toBeVisible();
    await seedProfiles(panel, mock.origin);

    // 1. Real ~15s short recording in Chromium
    const content = await openContentPage(context);
    await liveSw(context).evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    const popup = await context.newPage();
    await popup.goto(`${extOrigin}/popup.html`);
    await popup.getByRole('button', { name: '录制桌面窗口/全屏' }).click();
    await popup.getByRole('button', { name: '开始录制' }).click();
    await chooseWindowsDisplay(launched);
    const recorder =
      context.pages().find((page) => page.url().startsWith(`${extOrigin}/capture-picker.html?`)) ?? popup;
    await expect(recorder.getByText(/正在录制|录制中/).first()).toBeVisible({ timeout: 15_000 });
    await content.waitForTimeout(15_200);
    await recorder.getByRole('button', { name: /^完成/ }).click();
    await expect
      .poll(
        async () =>
          liveSw(context).evaluate(async () => {
            const value = (await chrome.storage.session.get('wl:recorderSnapshot'))[
              'wl:recorderSnapshot'
            ] as { state?: string; sessionId?: string } | undefined;
            return value ?? null;
          }),
        { timeout: 30_000 },
      )
      .toMatchObject({ state: 'ready' });
    const sessionId = await liveSw(context).evaluate(
      async () =>
        (
          (await chrome.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'] as {
            sessionId: string;
          }
        ).sessionId,
    );
    await popup.close();
    await panel.reload();

    // Seed probe click + 500 error event on the real recording so keyframe extractor grabs a frame at 00:02
    await panel.evaluate(async (activeSessionId) => {
      const database = await new Promise<IDBDatabase>((resolveDb, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolveDb(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const tx = database.transaction('events', 'readwrite');
        tx.objectStore('events').put({
          id: crypto.randomUUID(),
          sessionId: activeSessionId,
          timestampMs: 2_000,
          kind: 'click',
          coords: {
            x: 538,
            y: 260,
            viewportW: 1280,
            viewportH: 720,
            nx: 0.42,
            ny: 0.36,
          },
          target: {
            tag: 'button',
            textSnippet: 'Submit',
            playwrightLocator: 'getByRole("button", { name: "Submit" })',
            boundingBox: {
              x: 384,
              y: 202,
              width: 307,
              height: 115,
              norm: { x: 0.30, y: 0.28, w: 0.24, h: 0.16 },
            },
          },
          sourceHint: {
            framework: 'react19',
            componentStack: ['Checkout', 'SubmitButton'],
            filePath: 'src/checkout.tsx',
            line: 21,
            resolutionMethod: 'debugStack_sourcemap',
          },
        });
        tx.objectStore('events').put({
          id: crypto.randomUUID(),
          sessionId: activeSessionId,
          timestampMs: 2_300,
          kind: 'network_error',
          errorDetail: {
            message: 'Internal Server Error',
            requestUrl: 'http://wl.test/api/orders',
            httpStatus: 500,
          },
        });
        await new Promise<void>((resolveCommit, reject) => {
          tx.oncomplete = () => resolveCommit();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        database.close();
      }
    }, sessionId);

    // 2. Open session in minimalist V2 workbench
    await panel.getByRole('region', { name: '历史会话' }).getByRole('list').getByRole('button').first().click();
    const workbench = panel.getByRole('region', { name: '工作台' });
    await expect(workbench.getByRole('tablist', { name: '工作台视图' }).getByRole('tab')).toHaveCount(2);
    await expect(workbench.getByRole('tab', { name: 'Agent 对话' })).toHaveAttribute('aria-selected', 'true');
    await expect(workbench.getByRole('tab', { name: '报告预览' })).toBeVisible();
    await expect(workbench.getByRole('combobox', { name: '模型选择', exact: true })).toHaveValue('fixture-vision');
    await expect(workbench.getByRole('combobox', { name: 'Skill 角色', exact: true })).toHaveValue(
      'builtin:auto-smart',
    );
    // Legacy UI must be completely gone
    await expect(workbench.getByText('高级整理设置')).toHaveCount(0);
    await expect(workbench.getByText('事项清单')).toHaveCount(0);
    await expect(workbench.getByText('自定义输出模板')).toHaveCount(0);

    // 3. One-click generate V3 report
    await workbench.getByRole('button', { name: '一键生成精美报告' }).click();
    const readyCard = workbench.getByRole('region', { name: '报告已就绪' });
    await expect(readyCard).toBeVisible({ timeout: 40_000 });
    await expect(readyCard).toContainText('结账提交 500 故障诊断报告');
    // 红线 C 验收：0 个 "..." 噪音泡、仅 1 条统一执行轨迹胶囊、仅 1 条最终助手结论气泡
    await expect(workbench.locator('details.copilot-trace')).toHaveCount(1);
    await expect(workbench.getByTestId('transcript-assistant')).toHaveCount(1);
    const assistantTexts = await workbench.getByTestId('transcript-assistant').allInnerTexts();
    expect(assistantTexts.every((t) => t.trim() !== '...' && t.trim() !== '……')).toBe(true);
    expect(assistantTexts[0]).toContain('已根据本次短录屏生成精炼的故障诊断报告');

    // 4. Enforce ZERO raw technical strings in visible Side Panel DOM
    const visibleText = await workbench.innerText();
    for (const forbidden of [
      'get_session_evidence',
      'get_session_telemetry',
      'init_report',
      'add_report_block',
      'update_report_block',
      'remove_report_block',
      'request_extra_frame',
      'create_item',
    ]) {
      expect(visibleText, `Side Panel must never leak tool name ${forbidden}`).not.toContain(forbidden);
    }
    expect(visibleText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(visibleText).not.toMatch(/\b\d+\s*[–-]\s*\d+\s*ms\b/i);

    // 红线 A 验收：验证 Agent 收到了真实多模态截图（彻底零盲视！）+ 仅暴露 V3 精简工具集
    expect(mock.asrRequests).toHaveLength(1);
    const firstReqText = JSON.stringify(mock.requests[0]?.body ?? {});
    expect(firstReqText).toContain('image_url');
    expect(firstReqText).toContain('data:image/');
    expect(firstReqText).toContain('init_report');
    expect(firstReqText).toContain('add_report_block');
    expect(firstReqText).not.toContain('create_item');

    // 5. Follow-up multi-turn refinement via update_report_block -> v2（多轮追问不覆盖前轮历史！）
    const composer = workbench.getByRole('textbox', { name: '向 Agent 提问或微调报告' });
    await composer.fill('请在核心结论里补充一条回滚预案');
    await workbench.getByRole('button', { name: '发送' }).click();
    await expect(workbench.getByText('已将应急回滚预案补充进核心结论模块')).toBeVisible({
      timeout: 20_000,
    });
    await expect(readyCard).toContainText('v2');
    // 多轮历史均保留，且每轮仅 1 条最终结论、0 重复
    await expect(workbench.getByTestId('transcript-assistant')).toHaveCount(2);
    await expect(workbench.locator('details.copilot-trace')).toHaveCount(2);
    await saveEvidenceScreenshot(panel, 'final-workbench-chat.png', false);

    // 6. Switch to 报告预览 iframe and verify live V3 report (hideTopbar, zero overflow, visual_flow + focusPin + zoomLoupe)
    await readyCard.getByRole('button', { name: '查看完整报告' }).click();
    await expect(workbench.getByRole('tab', { name: '报告预览' })).toHaveAttribute('aria-selected', 'true');
    const previewFrame = workbench.frameLocator('iframe.report-preview-frame');
    await expect(previewFrame.getByRole('heading', { name: '结账提交 500 故障诊断报告' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      previewFrame.locator('main [data-block-type="callout"]').getByText('核心结论（已补充回滚预案）'),
    ).toBeVisible();
    await expect(previewFrame.locator('[data-block-type="visual_flow"]')).toBeVisible();
    await expect(previewFrame.locator('.wl-focus-pin').first()).toBeVisible();
    // 局部特写放大镜已嵌入 DOM（窄栏 360px 预览中按响应式隐藏，全屏 1360px 下可见）
    await expect(previewFrame.locator('.wl-zoom-loupe').first()).toBeAttached();
    const previewImg = previewFrame.locator('figure img').first();
    await expect(previewImg).toBeVisible();
    await expect.poll(() => previewImg.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const previewOverflow = await workbench.locator('iframe.report-preview-frame').evaluate((el) => {
      const iframe = el as HTMLIFrameElement;
      const doc = iframe.contentDocument;
      return {
        panelW: document.documentElement.clientWidth,
        iframeW: Math.round(iframe.getBoundingClientRect().width),
        docClientW: doc?.documentElement.clientWidth ?? 0,
        docScrollW: doc?.documentElement.scrollWidth ?? 0,
        heroRight: Math.round(doc?.querySelector('.wl-hero')?.getBoundingClientRect().right ?? 0),
        topbarCount: doc?.querySelectorAll('.wl-topbar').length ?? 0,
      };
    });
    expect(previewOverflow.docScrollW).toBeLessThanOrEqual(previewOverflow.docClientW);
    expect(previewOverflow.heroRight).toBeLessThanOrEqual(previewOverflow.docClientW);
    expect(previewOverflow.topbarCount).toBe(0);
    await saveEvidenceScreenshot(panel, 'final-workbench-report-preview.png', false);

    // 6b. Verify ZIP export contains non-empty REPORT.html (with real embedded images) + AI_HANDOFF.md + wl-report-data
    await workbench.locator('summary[aria-label="导出"]').click();
    const zipDownloadPromise = panel.waitForEvent('download');
    await workbench.getByRole('button', { name: '下载交付包 (.zip)' }).click();
    const zipDownload = await zipDownloadPromise;
    const zipPath = test.info().outputPath('v3-short-walkthrough.zip');
    await zipDownload.saveAs(zipPath);
    const zip = await JSZip.loadAsync(await readFile(zipPath));
    const zipHtml = await zip.file('REPORT.html')?.async('string');
    const zipAiHandoff = await zip.file('AI_HANDOFF.md')?.async('string');
    expect(zipHtml).toContain('data:image/');
    expect(zipHtml).toContain('<script type="application/json" id="wl-report-data">');
    expect(zipAiHandoff).toContain('结账提交 500 故障诊断报告');

    // 7. Open fullscreen interactive V3 HTML report in a new tab (MV3-safe report-viewer.html)
    const newPagePromise = context.waitForEvent('page');
    await workbench.getByRole('button', { name: '全屏' }).click();
    const reportTab = await newPagePromise;
    reportTab.setDefaultTimeout(10_000);
    await reportTab.setViewportSize({ width: 1360, height: 900 });
    await reportTab.waitForLoadState('domcontentloaded');
    const fullFrame = reportTab.frameLocator('iframe#viewer-frame');
    await expect(fullFrame.getByRole('heading', { name: '结账提交 500 故障诊断报告' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(reportTab.locator('#viewer-status')).toBeHidden();
    const toc = fullFrame.getByRole('complementary', { name: '报告章节目录' });
    await expect(toc).toBeVisible();
    const fullImg = fullFrame.locator('figure img').first();
    await expect(fullImg).toBeVisible();
    await expect.poll(() => fullImg.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    // Verify embedded machine-readable JSON + SVG focus pin + zoom loupe
    await expect(fullFrame.locator('script#wl-report-data')).toBeAttached();
    await expect(fullFrame.locator('.wl-focus-pin').first()).toBeVisible();
    await expect(fullFrame.locator('.wl-zoom-loupe').first()).toBeVisible();
    // Tech clues collapsed by default in reader mode, auto-open in engineer mode
    const techDetails = fullFrame.locator('details.wl-tech-drawer').first();
    await expect(techDetails).not.toHaveAttribute('open', '');
    await fullFrame.getByRole('button', { name: '研发视图' }).click();
    await expect(fullFrame.locator('html')).toHaveAttribute('data-audience', 'engineer');
    await expect(techDetails).toHaveAttribute('open', '');
    await expect(techDetails).toContainText('src/checkout.tsx:21');
    await fullFrame.getByRole('button', { name: '精读视图' }).click();
    await expect(techDetails).not.toHaveAttribute('open', '');
    await fullFrame.locator('html').evaluate(() => window.scrollTo(0, 0));

    await saveEvidenceScreenshot(reportTab, 'final-report-fullscreen-light.png', false);

    // Switch to AI 交接 view and capture screenshot
    await fullFrame.getByRole('button', { name: 'AI 交接' }).click();
    await expect(fullFrame.locator('html')).toHaveAttribute('data-audience', 'ai');
    await expect(fullFrame.locator('#wl-ai-handoff-text')).toBeVisible();
    await saveEvidenceScreenshot(reportTab, 'final-report-fullscreen-ai.png', false);

    // Back to reader + dark theme toggle + screenshot
    await fullFrame.getByRole('button', { name: '精读视图' }).click();
    await toc.locator('[data-action="toggle-theme"]').click();
    await expect(fullFrame.locator('html')).toHaveAttribute('data-theme', 'dark');
    await saveEvidenceScreenshot(reportTab, 'final-report-fullscreen-dark.png', false);

    // Verify lightbox + checklist work inside fullscreen viewer
    await fullFrame.locator('[data-lightbox-src]').first().click();
    const lightbox = fullFrame.locator('dialog#screenshot-lightbox');
    await expect(lightbox).toBeVisible();
    await reportTab.keyboard.press('Escape');
    await expect(lightbox).toBeHidden();

    const firstCheck = fullFrame.locator('[data-block-type="action_checklist"] input[type="checkbox"]').first();
    await firstCheck.check();
    await expect(firstCheck).toBeChecked();

    await reportTab.close();
  } finally {
    await context.close();
    await mock.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('renders both V2 minimalist workbench views and RawAssetsDrawer at narrow widths with WCAG AA contrast', async () => {
  const { context, extOrigin } = await launchExtension();
  try {
    const panel = await context.newPage();
    panel.setDefaultTimeout(10_000);
    await panel.goto(`${extOrigin}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'Walkthrough Lens' })).toBeVisible();
    await seedProfiles(panel, 'http://127.0.0.1:9501/v1');

    const fixtureSessionId = await panel.evaluate(async () => {
      const request = indexedDB.open('walkthrough-lens');
      const database = await new Promise<IDBDatabase>((resolveDb, reject) => {
        request.onsuccess = () => resolveDb(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = database.transaction(['sessions', 'documents', 'chatMessages', 'events'], 'readwrite');
      const sessionId = crypto.randomUUID();
      const now = Date.now() - 15_000;
      tx.objectStore('sessions').put({
        id: sessionId,
        title: '支付流程回归',
        mode: 'tab',
        startedAt: now,
        endedAt: now + 12_120,
        durationMs: 12_120,
        status: 'ready',
        outputTemplateId: 'builtin:auto-smart',
        pageContext: {
          url: 'https://example.test/checkout',
          title: '订单确认',
          viewport: { width: 1280, height: 720 },
        },
      });
      const reportJson = JSON.stringify({
        version: 2,
        title: '订单确认回归报告',
        skillId: 'builtin:auto-smart',
        generatedAt: now,
        blocks: [
          {
            id: 'hero-1',
            type: 'hero',
            title: '订单确认回归报告',
            subtitle: '验证订单表单在网关错误时能正确保留输入并提示重试。',
            badge: { text: '故障诊断', tone: 'danger' },
            meta: [{ label: '时长', value: '00:12' }],
          },
          {
            id: 'callout-1',
            type: 'callout',
            tone: 'warning',
            title: '核心结论',
            body: '网关返回 502 时需保留订单表单状态并提供一键重试。',
          },
        ],
      });
      const markdown = '# 订单确认回归报告\n\n验证订单表单在网关错误时能正确保留输入并提示重试。';
      tx.objectStore('documents').put({
        id: crypto.randomUUID(),
        sessionId,
        title: '订单确认回归报告',
        markdown,
        reportJson,
        currentVersion: 1,
        versions: [{ version: 1, markdown, reportJson, createdAt: now, summary: '首个版本' }],
        updatedAt: now,
      });
      tx.objectStore('chatMessages').put({
        id: crypto.randomUUID(),
        sessionId,
        role: 'assistant',
        content: [
          '**已整理复现路径**',
          '',
          '| 步骤 | 预期 |',
          '| --- | --- |',
          '| 重试 | 保留信息 |',
          '',
          '~~~ts',
          'const retry = true;',
          '~~~',
          '',
          '<img alt="应过滤的外部图片" src="https://example.test/preview.png">',
        ].join('\n'),
        createdAt: now,
        modelProfileId: 'fixture-vision',
      });
      tx.objectStore('events').put({
        id: crypto.randomUUID(),
        sessionId,
        kind: 'network_error',
        timestampMs: 2_370,
        errorDetail: {
          message: 'Gateway unavailable',
          requestUrl: 'https://example.test/api/checkout',
          httpStatus: 502,
        },
      });
      await new Promise<void>((resolveCommit, reject) => {
        tx.oncomplete = () => resolveCommit();
        tx.onerror = () => reject(tx.error);
      });
      database.close();
      return sessionId;
    });

    await panel.reload();
    await panel.getByRole('button', { name: /支付流程回归/ }).click();
    const workbench = panel.getByRole('region', { name: '工作台' });

    for (const [width, theme] of [
      [320, 'light'],
      [400, 'dark'],
    ] as const) {
      await panel.setViewportSize({ width, height: 860 });
      await panel.evaluate(async (nextTheme) => {
        const saved = (await chrome.storage.local.get('wl:settings'))['wl:settings'] ?? {};
        await chrome.storage.local.set({ 'wl:settings': { ...saved, theme: nextTheme } });
      }, theme);
      await panel.emulateMedia({ colorScheme: theme });
      await expect(panel.locator('html')).toHaveAttribute('data-theme', theme);

      const segmented = workbench.getByRole('tablist', { name: '工作台视图' });
      await expect(segmented.getByRole('tab')).toHaveCount(2);
      const chatTab = segmented.getByRole('tab', { name: 'Agent 对话' });
      const reportTab = segmented.getByRole('tab', { name: '报告预览' });
      await chatTab.click();
      await chatTab.press('ArrowRight');
      await expect(reportTab).toBeFocused();
      await reportTab.press('Enter');
      await expect(reportTab).toHaveAttribute('aria-selected', 'true');

      for (const [view, name] of [
        ['chat', 'Agent 对话'],
        ['report', '报告预览'],
      ] as const) {
        await workbench.getByRole('tab', { name }).click();
        await expect(workbench.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
        if (view === 'chat') {
          const reply = workbench.getByTestId('transcript-assistant');
          await expect(reply.locator('strong')).toHaveText('已整理复现路径');
          await expect(reply.getByRole('cell', { name: '保留信息' })).toBeVisible();
          await expect(reply.getByRole('img')).toHaveCount(0);
          await panel.evaluate(() => {
            const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
            navigator.clipboard.writeText = async (value) => {
              await writeText(value);
              document.body.dataset.copiedCode = value;
            };
          });
          await reply.getByRole('button', { name: '复制', exact: true }).click();
          await expect(reply.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
          await expect(panel.locator('body')).toHaveAttribute('data-copied-code', 'const retry = true;\n');

          const composer = workbench.getByRole('textbox', { name: '向 Agent 提问或微调报告' });
          await expect(composer).toHaveJSProperty('tagName', 'TEXTAREA');
          await composer.fill('第一行');
          const oneLineHeight = (await composer.boundingBox())!.height;
          await composer.press('Shift+Enter');
          await composer.press('End');
          await composer.press('b');
          await expect(composer).toHaveValue('第一行\nb');
          expect((await composer.boundingBox())!.height).toBeGreaterThan(oneLineHeight);
          await composer.dispatchEvent('compositionstart', { data: '拼' });
          await composer.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
          await composer.dispatchEvent('compositionend', { data: '拼' });
          await expect(composer).toHaveValue('第一行\nb');
          await composer.fill('');
        }

        const widthFits = await panel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        expect(widthFits, `工作台 ${name} 不应在 ${width}px 产生页面横向滚动`).toBe(true);

        const lowContrast = await workbench.evaluate((root) => {
          const context2d = document.createElement('canvas').getContext('2d')!;
          function channels(css: string) {
            context2d.clearRect(0, 0, 1, 1);
            context2d.fillStyle = css;
            context2d.fillRect(0, 0, 1, 1);
            return [...context2d.getImageData(0, 0, 1, 1).data];
          }
          function composite(top: number[], bottom: number[]) {
            const alpha = top[3]! / 255;
            return bottom.map((component, index) => top[index]! * alpha + component * (1 - alpha));
          }
          function luminance(rgb: number[]) {
            return rgb
              .slice(0, 3)
              .map((component) => {
                const normalized = component / 255;
                return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
              })
              .reduce((value, component, index) => value + component * [0.2126, 0.7152, 0.0722][index]!, 0);
          }
          return [
            ...root.querySelectorAll<HTMLElement>(
              'button:not(:disabled), [role="tab"], label, h4, p, code, a, input[placeholder], textarea[placeholder]',
            ),
          ]
            .filter((element) => element.getClientRects().length > 0 && element.checkVisibility({ visibilityProperty: true }))
            .flatMap((element) => {
              const placeholder = element.getAttribute('placeholder');
              const label = element.innerText.trim() || placeholder;
              if (!label) return [];
              const backgrounds = [];
              for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
                backgrounds.push(channels(getComputedStyle(parent).backgroundColor));
              }
              const background = backgrounds
                .reverse()
                .reduce((color, layer) => composite(layer, color), [255, 255, 255, 255]);
              const front = luminance(
                composite(channels(getComputedStyle(element, placeholder ? '::placeholder' : null).color), background),
              );
              const back = luminance(background);
              const contrast = (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
              return contrast < 4.5 ? [{ label, contrast }] : [];
            });
        });
        expect(lowContrast, `${width}px ${theme} ${name} 的可见文字对比度须至少为 4.5:1`).toEqual([]);

        if (width === 400 && theme === 'dark' && view === 'chat') {
          await saveEvidenceScreenshot(panel, 'v2-sidepanel-chat-dark.png');
        }
      }
    }

    // Verify RawAssetsDrawer opens cleanly and holds ASR settings + timeline
    await workbench.getByRole('button', { name: '查看原始录屏与素材' }).click();
    await expect(workbench.getByRole('heading', { name: '原始录屏与素材' })).toBeVisible();
    await workbench.getByRole('tab', { name: '语音转写配置' }).click();
    await expect(workbench.getByRole('combobox', { name: '转写方式' })).toHaveValue('independent');
    expect(await panel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await workbench.getByRole('button', { name: '关闭素材抽屉' }).click();

    // Handoff auto-opens the session directly into workbench
    await panel.evaluate(async (id) => {
      const { id: windowId } = await chrome.windows.getCurrent();
      await chrome.storage.session.set({
        [`wl:workbench-handoff:${windowId}`]: { sessionId: id, windowId, receivedAt: Date.now() },
      });
    }, fixtureSessionId);
    await panel.reload();
    await expect(workbench.getByRole('tab', { name: 'Agent 对话' })).toBeVisible();
  } finally {
    await context.close();
  }
});

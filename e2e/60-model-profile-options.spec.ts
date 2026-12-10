import { expect, test, type Page } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchExtension } from './helpers';

const key = 'mock-api-key-for-profile-options';
const profileName = '本地模型连接';

async function simulatePermissionPrompt(page: Page, granted: boolean) {
  await page.evaluate((result) => {
    // Playwright cannot operate Chrome's native optional-permission prompt.
    chrome.permissions.request = async ({ origins }) => {
      document.documentElement.dataset.requestedOrigin = origins?.join(',');
      return result;
    };
  }, granted);
}

test('saves and edits a profile that appears in the Side Panel reuse selector', async () => {
  test.setTimeout(40_000);
  const { context, extOrigin } = await launchExtension();
  try {
    const options = await context.newPage();
    await options.goto(`${extOrigin}/options.html`);
    await expect(options.getByRole('heading', { name: '主模型连接' })).toBeVisible();
    // Phase 7: 新手 3 步就绪向导条与新建连接默认开启视觉+工具调用
    await expect(options.getByRole('region', { name: '新手就绪向导' })).toBeVisible();
    await expect(options.getByLabel('多图输入')).toBeChecked();
    await expect(options.getByLabel('工具调用')).toBeChecked();
    await expect(options.getByRole('slider', { name: '每轮最多图片（0–24）' })).toHaveValue('8');
    // Phase 7: maxOutputTokens 连续键入 8192 不回弹，失焦提交
    const maxTokensInput = options.getByLabel('最大输出 Token 上限（1024–131072）');
    await maxTokensInput.fill('');
    await maxTokensInput.type('8192');
    await expect(maxTokensInput).toHaveValue('8192');
    await maxTokensInput.blur();
    await expect(maxTokensInput).toHaveValue('8192');
    await options.getByRole('button', { name: '智谱 GLM-4.6V', exact: true }).click();
    await options.getByLabel('原生视频').selectOption('public_video_url');
    const imageLimit = options.getByRole('slider', { name: '每轮最多图片（0–24）' });
    await imageLimit.press('Home');
    for (let i = 0; i < 8; i += 1) await imageLimit.press('ArrowRight');
    await expect(imageLimit).toHaveValue('8');
    await options.getByLabel('工具调用').check();
    await expect(options.getByLabel('Base URL')).toHaveValue('https://open.bigmodel.cn/api/paas/v4');
    await expect(options.getByLabel('主模型 ID')).toHaveValue('glm-4.6v');
    await expect(options.getByLabel('API Key')).toHaveValue('');
    await options.getByLabel('配置名称').fill(profileName);
    await options.getByLabel('Base URL').fill('http://127.0.0.1:4312/v1');
    await options.getByLabel('主模型 ID').fill('model-v1');
    await options.getByLabel('API Key').fill(key);

    await simulatePermissionPrompt(options, false);
    await options.getByRole('button', { name: '保存连接' }).click();
    await expect(options.getByRole('alert')).toContainText('未授权');
    const listProfiles = () =>
      options.evaluate(async () => {
        const raw = await chrome.runtime.sendMessage({
          v: 1,
          channel: 'wl/panel',
          type: 'list-model-profiles',
          payload: {},
          requestId: `e2e-${Math.random()}`,
          ts: Date.now(),
        });
        return raw as Array<{
          id: string;
          profileName: string;
          baseUrl: string;
          hasKey: boolean;
          apiKey?: string;
        }>;
      });
    expect((await listProfiles()).some((profile) => profile.profileName === profileName)).toBe(false);

    await simulatePermissionPrompt(options, true);
    await options.getByRole('button', { name: '保存连接' }).click();
    await expect(options.getByText('连接已保存', { exact: true })).toBeVisible();
    await expect(options.getByText('默认主模型')).toBeVisible();
    await expect(options.locator('html')).toHaveAttribute('data-requested-origin', 'http://127.0.0.1/*');
    await expect(options.getByLabel('API Key')).toHaveValue('');

    await options.reload();
    await options.getByRole('button', { name: `编辑 ${profileName}` }).click();
    await options.evaluate(() => {
      const set = chrome.storage.local.set.bind(chrome.storage.local);
      chrome.storage.local.set = (async (items: Record<string, unknown>) => {
        if ('wl:modelRolesEnabled' in items) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
        }
        return set(items);
      }) as typeof chrome.storage.local.set;
    });
    await options.getByLabel('启用高级角色分工').check();
    await options.getByRole('button', { name: 'ASR', exact: true }).click();
    await expect(options.getByRole('status')).toContainText('asr 已指定');
    await expect(options.getByLabel('Base URL')).toHaveValue('http://127.0.0.1:4312/v1');
    await expect(options.getByLabel('API Key')).toHaveValue('');
    await expect(options.getByText('密钥已保存。留空可沿用。')).toBeVisible();
    await options.getByLabel('主模型 ID').fill('model-v2');
    await simulatePermissionPrompt(options, true);
    await options.getByRole('button', { name: '保存连接' }).click();
    await expect(options.getByText('连接已保存', { exact: true })).toBeVisible();
    const savedProfile = (await listProfiles()).find((profile) => profile.profileName === profileName);
    expect(savedProfile).toMatchObject({ hasKey: true });
    expect(savedProfile).not.toHaveProperty('apiKey');
    expect(
      await options.evaluate(async () => (await chrome.storage.local.get('wl:modelProfiles'))['wl:modelProfiles']),
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ profileName, apiKey: key, modelId: 'model-v2' })]),
    );
    const panel = await context.newPage();
    await panel.goto(`${extOrigin}/sidepanel.html`);
    await expect(panel.getByRole('region', { name: '历史会话' })
      .or(panel.getByText(/暂无匹配的会话|暂无已完成会话/)).first()).toBeVisible();
    await panel.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const transaction = database.transaction('sessions', 'readwrite');
        const committed = new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
        });
        transaction.objectStore('sessions').put({
          id: crypto.randomUUID(),
          title: '转写配置复用',
          mode: 'tab',
          outputTemplateId: 'builtin:walkthrough-review',
          startedAt: Date.now() - 1000,
          endedAt: Date.now(),
          status: 'ready',
          durationMs: 1000,
          pageContext: {
            url: 'https://example.com',
            viewport: { width: 1024, height: 768 },
          },
        });
        await committed;
      } finally {
        database.close();
      }
    });
    await panel.reload();
    const history = panel.getByRole('region', { name: '历史会话' });
    const openLegacy = panel.getByRole('button', { name: '处理录制', exact: true });
    const openCurrent = history.getByRole('button').filter({ hasText: '转写配置复用' }).first();
    await openLegacy.or(openCurrent).first().click();
    await panel.getByRole('button', { name: '查看原始录屏与素材' }).click();
    await panel.getByRole('tab', { name: '语音转写配置' }).click();
    await panel.getByLabel('转写方式').selectOption('profile');
    await panel.getByLabel('主模型配置').selectOption({ label: profileName });
    await expect(panel.getByLabel('模型 ID')).toHaveValue('whisper-1');
    await expect(panel.getByLabel('API Key')).toHaveCount(0);

    await options.bringToFront();
    await options.getByLabel('Base URL').fill('http://127.0.0.1:4313/v1');
    await options.getByRole('button', { name: '保存连接' }).click();
    await expect(options.getByText('连接已保存', { exact: true })).toBeVisible();
    expect((await listProfiles()).find((profile) => profile.profileName === profileName)).toMatchObject({
      hasKey: false,
      baseUrl: 'http://127.0.0.1:4313/v1',
    });

    await options.setViewportSize({ width: 360, height: 760 });
    expect(
      await options.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    const screenshot = test.info().outputPath('model-profile-settings-narrow.png');
    await options.screenshot({ path: screenshot, fullPage: true });
    await test.info().attach('model-profile-settings-narrow', {
      path: screenshot,
      contentType: 'image/png',
    });
  } finally {
    await context.close();
  }
});

test('options persists ASR defaults and privacy settings', async () => {
  test.setTimeout(45_000);
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    await page.goto(`${extOrigin}/options.html`);
    await expect(page.getByRole('heading', { name: 'Walkthrough Lens 设置' })).toBeVisible();

    await page.getByRole('button', { name: '转写设置', exact: true }).click();
    await expect(page.getByLabel('本地 Whisper')).toBeChecked();
    await page.getByLabel('独立云端').click();
    await expect(page.getByLabel('独立云端')).toBeChecked();
    await page.getByLabel('服务预设').selectOption('groq');
    await expect(page.getByLabel('模型 ID')).toHaveValue('whisper-large-v3-turbo');
    await page.getByRole('button', { name: '保存转写设置' }).click();
    await expect(page.getByRole('status')).toContainText('设置已保存');
    await page.reload();
    await page.getByRole('button', { name: '转写设置', exact: true }).click();
    await expect(page.getByLabel('独立云端')).toBeChecked();
    await expect(page.getByLabel('模型 ID')).toHaveValue('whisper-large-v3-turbo');

    await page.getByRole('button', { name: '隐私录制' }).click();
    await page.getByLabel('外观主题').selectOption('dark');
    await page.getByLabel('保留天数').fill('14');
    await page.getByLabel('保留天数').press('Tab');
    await page.reload();
    await page.getByRole('button', { name: '隐私录制' }).click();
    await expect(page.getByLabel('外观主题')).toHaveValue('dark');
    await expect(page.getByLabel('保留天数')).toHaveValue('14');
    await page.getByRole('button', { name: '清理过期会话' }).click();
    await expect(page.getByRole('status')).toContainText('已清理');
  } finally {
    await context.close();
  }
});

test('options applies themes, edits model limits, and creates a new template', async () => {
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    await page.goto(`${extOrigin}/options.html`);
    await expect(page.getByRole('button', { name: 'Gemini 3.8 Flash' })).toBeVisible();
    await expect(page.getByLabel('请求超时（秒）')).toHaveValue('180');
    await expect(page.getByRole('slider', { name: '每轮最多图片（0–24）' })).toBeVisible();
    await page.getByRole('button', { name: '隐私录制' }).click();
    await page.getByLabel('外观主题').selectOption('dark');
    await expect(page.locator('.options-page')).toHaveCSS('color-scheme', 'dark');
    await page.getByRole('button', { name: '预设 Skill' }).click();
    await page.getByRole('button', { name: '新建 Skill' }).click();
    await page.getByLabel('Skill 名称').fill('交付复盘');
    await page.getByLabel('Skill 说明').fill('记录流程和需要跟进的事项');
    await page.getByLabel('系统提示词').fill('按时间和主题整理录制内容。');
    await page.getByRole('button', { name: '保存 Skill' }).click();
    await expect(page.getByText('交付复盘', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('.options-page')).toHaveCSS('color-scheme', 'dark');
    await page.getByRole('button', { name: '预设 Skill' }).click();
    await expect(page.getByText('交付复盘', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('every model shares the five thinking-depth choices and saves them per connection', async () => {
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`${extOrigin}/options.html`);
    await expect(page.getByRole('radiogroup', { name: '思考深度' }).getByRole('radio')).toHaveCount(5);
    await expect(page.locator('.model-presets').getByRole('button')).toHaveCount(10);
    const depth = page.getByRole('radiogroup', { name: '思考深度' });
    const labels = ['Default', 'Off', 'Low', 'Medium', 'High'];
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 820 });
      const labelWidths = await depth.locator('.thinking-segment span').evaluateAll((elements) =>
        elements.map((element) => ({ width: element.clientWidth, scrollWidth: element.scrollWidth })));
      expect(labelWidths).toHaveLength(5);
      expect(labelWidths.every(({ width, scrollWidth }) => scrollWidth <= width)).toBe(true);
    }
    await page.setViewportSize({ width: 360, height: 820 });
    for (const name of ['智谱 GLM-4.6V', 'Gemini 3.8 Flash', 'OpenAI GPT-4o', 'xAI Grok', 'DeepSeek Chat', 'Ollama（本地）']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(depth.getByRole('radio')).toHaveCount(labels.length);
      await expect(depth.getByRole('radio', { name: 'Default' })).toBeChecked();
    }
    await page.getByRole('button', { name: '智谱 GLM-4.6V', exact: true }).click();
    await depth.getByRole('radio', { name: 'Medium' }).check();
    await simulatePermissionPrompt(page, true);
    await page.getByLabel('配置名称').fill('统一思考深度测试');
    await page.getByRole('button', { name: '保存连接' }).click();
    await expect(page.getByText('连接已保存', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: '编辑 统一思考深度测试' }).click();
    await expect(depth.getByRole('radio', { name: 'Medium' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '智谱 GLM 深度思考' })).toHaveCount(0);
    await depth.getByRole('radio', { name: 'High' }).check();
    await expect(depth.getByRole('radio', { name: 'High' })).toBeChecked();
    await depth.getByRole('radio', { name: 'High' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(depth.getByRole('radio', { name: 'Medium' })).toBeChecked();
    const controls = depth;
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      const palette = await depth.getByRole('radio', { name: 'Medium' }).locator('..').locator('span').evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          color: style.color, background: style.backgroundColor,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(palette.overflow).toBeLessThanOrEqual(0);
      expect(contrastRatio(palette.color, palette.background)).toBeGreaterThanOrEqual(4.5);
      await controls.screenshot({ path: test.info().outputPath(`thinking-depth-360-${theme}.png`) });
    }
    await page.evaluate(async () => {
      const values = await chrome.storage.local.get('wl:modelProfiles');
      await chrome.storage.local.set({
        'wl:modelProfiles': values['wl:modelProfiles'].map((saved: Record<string, unknown>) => {
          const profile = { ...saved };
          delete profile.thinkingDepth;
          return { ...profile, extraBody: { thinking: { type: 'disabled' }, temperature: 0.4 } };
        }),
      });
    });
    await page.reload();
    await page.getByRole('button', { name: '编辑 统一思考深度测试' }).click();
    await expect(depth.getByRole('radio', { name: 'Off' })).toBeChecked();
    await depth.getByRole('radio', { name: 'Default' }).check();
    await simulatePermissionPrompt(page, true);
    await page.getByRole('button', { name: '保存连接' }).click();
    await expect(page.getByText('连接已保存', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: '编辑 统一思考深度测试' }).click();
    await expect(depth.getByRole('radio', { name: 'Default' })).toBeChecked();
  } finally {
    await context.close();
  }
});

test('settings tabs fit desktop and narrow viewports in light and dark themes', async () => {
  test.setTimeout(70_000);
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await context.newPage();
    await page.goto(`${extOrigin}/options.html`);
    const tabs = [
      ['models', '模型连接'],
      ['asr', '转写设置'],
      ['privacy', '隐私录制'],
      ['templates', '预设 Skill'],
    ] as const;
    for (const theme of ['light', 'dark'] as const) {
      await page.getByRole('button', { name: '隐私录制' }).click();
      await page.getByLabel('外观主题').selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1168, 360]) {
        await page.setViewportSize({ width, height: 820 });
        for (const [id, label] of tabs) {
          await page.getByRole('button', { name: label, exact: true }).click();
          const nav = page.getByRole('navigation', { name: '设置分类' });
          await expect(nav.getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
          const visual = await page
            .locator('.options-content section')
            .first()
            .evaluate((element) => {
              const content = element.closest('.options-content')!;
              const nav = document.querySelector('.options-nav')!;
              const heading = document.querySelector('h1')!;
              const page = document.querySelector('.options-page')!;
              return {
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                rightInset: document.documentElement.clientWidth - content.getBoundingClientRect().right + parseFloat(getComputedStyle(content).paddingRight),
                leftNavigation: nav.getBoundingClientRect().right <= content.getBoundingClientRect().left,
                color: getComputedStyle(heading).color,
                background: getComputedStyle(page).backgroundColor,
                text: element.textContent,
              };
            });
          expect(visual.overflow).toBeLessThanOrEqual(0);
          expect(visual.rightInset).toBeGreaterThanOrEqual(12);
          expect(visual.leftNavigation).toBe(true);
          expect(visual.text).not.toContain('builtin:');
          expect(contrastRatio(visual.color, visual.background)).toBeGreaterThanOrEqual(4.5);
          const path = test.info().outputPath(`options-${id}-${theme}-${width}.png`);
          await page.screenshot({ path, fullPage: true });
          await test.info().attach(`options-${id}-${theme}-${width}`, { path, contentType: 'image/png' });
        }
      }
    }
  } finally {
    await context.close();
  }
});

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = (color.match(/\d+/g) ?? [])
      .slice(0, 3)
      .map(Number)
      .map((component) => {
        const value = component / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [a, b] = [luminance(foreground), luminance(background)];
  return (Math.max(a!, b!) + 0.05) / (Math.min(a!, b!) + 0.05);
}

test('tests an unsaved connection and transcribes the bundled ASR sample against localhost', async () => {
  test.setTimeout(45_000);
  const directory = await mkdtemp(join(tmpdir(), 'wl-options-http-'));
  const extension = join(directory, 'extension');
  await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));

  let audioRequest: { contentType?: string; body: Buffer } | undefined;
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
      return;
    }
    const buffers: Buffer[] = [];
    for await (const part of request) buffers.push(Buffer.from(part));
    const body = Buffer.concat(buffers);
    if (request.url === '/v1/chat/completions') {
      const data = JSON.parse(body.toString()) as { model?: string };
      if (data.model !== 'fixture-model') {
        response.writeHead(422).end();
        return;
      }
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }));
      return;
    }
    if (request.url === '/v1/audio/transcriptions') {
      audioRequest = { body, contentType: request.headers['content-type'] };
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({
            text: 'This is a short transcription test.',
            segments: [{ text: 'This is a short transcription test.', start: 0, end: 3 }],
          }),
        );
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const args =
      test
        .info()
        .project.use.launchOptions?.args?.filter(
          (arg) => !arg.startsWith('--load-extension=') && !arg.startsWith('--disable-extensions-except='),
        ) ?? [];
    const { context, extOrigin } = await launchExtension({
      args: [...args, `--load-extension=${extension}`, `--disable-extensions-except=${extension}`],
    });
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      const page = await context.newPage();
      await page.goto(`${extOrigin}/options.html`);
      await page.getByLabel('Base URL').fill(endpoint);
      await page.getByRole('button', { name: '拉取模型列表' }).click();
      await expect(page.getByRole('status')).toContainText('已找到 1 个模型');
      await page.getByLabel('选择模型').selectOption('fixture-model');
      await page.getByRole('button', { name: '测试连通性' }).click();
      await expect(page.getByRole('status')).toContainText('连通成功');
      await expect(page.getByRole('list', { name: '已保存的连接' })).toHaveCount(0);
      await page.getByRole('button', { name: '转写设置', exact: true }).click();
      await page.getByRole('button', { name: '切换到云端 ASR' }).click();
      await page.getByLabel('服务预设').selectOption('custom');
      await page.getByLabel('Base URL').fill(endpoint);
      await page.getByLabel('模型 ID').fill('fixture-asr');
      await page.getByLabel('模型 ID').press('Tab');
      await page.getByRole('button', { name: '测试语音转写' }).click();
      await expect(page.getByRole('status')).toContainText('This is a short transcription test.');
      expect(audioRequest?.contentType).toMatch(/^multipart\/form-data/);
      expect(audioRequest?.body.includes(Buffer.from('RIFF'))).toBe(true);
      expect(audioRequest?.body.includes(Buffer.from('fixture-asr'))).toBe(true);
    } finally {
      await context.close();
    }
  } finally {
    await new Promise<void>((done, reject) => server.close((error) => (error ? reject(error) : done())));
    await rm(directory, { recursive: true, force: true, maxRetries: 2 });
  }
});

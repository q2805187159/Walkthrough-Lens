import {
  expect,
  test,
  type BrowserContext,
  type CDPSession,
  type Page,
} from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ScreenshotRecord } from '../src/storage/db';
import type { CapturedEvent } from '../src/types/schema';
import { envelope, launchExtension } from './helpers';

const ORIGIN = 'http://stage3.wl.test';
const VUE_RUNTIME = 'https://cdn.jsdelivr.net/npm/vue@3.5.22/dist/vue.global.js';

function tabCaptureLaunchArgs(): string[] {
  // Chromium's fake media UI replaces the permission path used for tab capture.
  const configured = test.info().project.use.launchOptions?.args ?? [];
  return configured.map((arg) =>
    arg === '--use-fake-ui-for-media-stream'
      ? '--auto-accept-camera-and-microphone-capture'
      : arg,
  );
}

const reactFixture = `import { createElement, version } from 'react';
import { createRoot } from 'react-dom/client';

function CheckoutPanel() {
  return createElement('main', null,
    createElement('h1', null, 'React ' + version),
    createElement('button', {
      id: 'checkout-action',
      'data-testid': 'react-checkout',
      onClick: () => {
        console.error('React checkout failed');
        void fetch('/api/checkout?private=fixture-secret');
      },
    }, '运行 React 结账'),
    createElement('label', null, '账户密码', createElement('input', {
      id: 'checkout-password', type: 'password', autocomplete: 'current-password',
    })),
  );
}

createRoot(document.getElementById('app')).render(createElement(CheckoutPanel));
`;

const vueFixture = `const CheckoutPanel = {
  name: 'VueCheckoutPanel',
  __file: 'src/VueCheckoutPanel.vue',
  render() {
    return Vue.h('main', null, [
      Vue.h('h1', null, 'Vue ' + Vue.version),
      Vue.h('button', {
        id: 'vue-checkout-action',
        'data-testid': 'vue-checkout',
        onClick() {
          console.error('Vue checkout failed');
          const xhr = new XMLHttpRequest();
          xhr.open('GET', '/api/checkout?private=fixture-secret');
          xhr.send();
        },
      }, '运行 Vue 结账'),
    ]);
  },
};
Vue.createApp(CheckoutPanel).mount('#app');
`;

interface FixtureBundler {
  rolldown(options: {
    input: string;
    platform: 'browser';
    transform: { define: Record<string, string> };
    plugins: Array<{
      name: string;
      resolveId(id: string): string | null;
      load(id: string): string | null;
    }>;
  }): Promise<{
    generate(options: {
      format: 'iife';
      sourcemap: 'inline';
    }): Promise<{ output: Array<{ code?: string }> }>;
    close(): Promise<void>;
  }>;
}

async function bundleReactFixture(): Promise<string> {
  // WXT already installs Rolldown inside its dependency graph.
  const require = createRequire(import.meta.url);
  const wxtRequire = createRequire(require.resolve('wxt'));
  const { rolldown } = (await import(
    pathToFileURL(wxtRequire.resolve('rolldown')).href
  )) as FixtureBundler;
  const fixtureModule = resolve('e2e', 'CheckoutPanel.js');
  const bundle = await rolldown({
    input: fixtureModule,
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"development"' } },
    plugins: [
      {
        name: 'stage3-react-fixture',
        resolveId: (id) => (id === fixtureModule ? id : null),
        load: (id) => (id === fixtureModule ? reactFixture : null),
      },
    ],
  });
  try {
    const { output } = await bundle.generate({ format: 'iife', sourcemap: 'inline' });
    const bundleCode = output.find((chunk) => chunk.code)?.code;
    if (!bundleCode) throw new Error('React fixture bundle is empty');
    return bundleCode;
  } finally {
    await bundle.close();
  }
}

async function loadVueFixture(): Promise<string> {
  const response = await fetch(VUE_RUNTIME, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok)
    throw new Error(`Vue fixture fetch failed with HTTP ${response.status}`);
  return response.text();
}

function fixturePage(scripts: string, rootFont: number): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" />
    <style>
      html { font-size: ${rootFont}px !important; color-scheme: dark; }
      body { color: white; background: #121218; margin: 36px; }
      button, input { font: 2rem Georgia !important; padding: 2rem !important; }
    </style></head><body><div id="app"></div>
    <script>
      window.fixtureNatives = { error: console.error, fetch, open: XMLHttpRequest.prototype.open, send: XMLHttpRequest.prototype.send };
      window.addEventListener('pageshow', (event) => { window.restoredFromCache = event.persisted; });
    </script>
    ${scripts}</body></html>`;
}

async function serveFixtures(
  context: BrowserContext,
  react: string,
  vue: string,
): Promise<void> {
  await context.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    switch (pathname) {
      case '/react':
        return route.fulfill({
          contentType: 'text/html',
          body: fixturePage('<script src="/react.js"></script>', 9),
        });
      case '/vue':
        return route.fulfill({
          contentType: 'text/html',
          body: fixturePage(
            '<script src="/vue-runtime.js"></script><script src="/vue.js"></script>',
            23,
          ),
        });
      case '/react.js':
        return route.fulfill({ contentType: 'application/javascript', body: react });
      case '/vue-runtime.js':
        return route.fulfill({ contentType: 'application/javascript', body: vue });
      case '/vue.js':
        return route.fulfill({ contentType: 'application/javascript', body: vueFixture });
      case '/api/checkout':
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":"fixture failure"}',
        });
      default:
        return route.fulfill({ status: 404, body: 'Not found' });
    }
  });
}

async function listRecords<T>(
  popup: Page,
  store: 'events' | 'screenshots',
  sessionId: string,
): Promise<T[]> {
  return popup.evaluate(
    ({ store, sessionId }) =>
      new Promise<T[]>((resolveRecords, rejectRecords) => {
        const request = indexedDB.open('walkthrough-lens');
        request.onerror = () => rejectRecords(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const records = db
            .transaction(store)
            .objectStore(store)
            .index('by-session')
            .getAll(sessionId);
          records.onerror = () => {
            db.close();
            rejectRecords(records.error);
          };
          records.onsuccess = () => {
            db.close();
            resolveRecords(records.result as T[]);
          };
        };
      }),
    { store, sessionId },
  );
}

async function toolbarMetrics(page: Page) {
  return page.getByRole('toolbar', { name: '录制控制' }).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const finish = element.querySelector('button[data-action="finish"]')!;
    return {
      width: rect.width,
      height: rect.height,
      bottom: innerHeight - rect.bottom,
      finishFontSize: getComputedStyle(finish).fontSize,
    };
  });
}

function pageMethodsRestored(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const natives = Reflect.get(window, 'fixtureNatives');
    return (
      console.error === natives.error &&
      fetch === natives.fetch &&
      XMLHttpRequest.prototype.open === natives.open &&
      XMLHttpRequest.prototype.send === natives.send
    );
  });
}

async function clickActionPopup(page: Page, extOrigin: string): Promise<void> {
  const browserSession = await page.context().browser()!.newBrowserCDPSession();
  try {
    await page.bringToFront();
    const getTargets = async () =>
      (await browserSession.send('Target.getTargets', { filter: [{}] })).targetInfos;
    const tab = (await getTargets()).find(
      (target) => target.type === 'tab' && target.url === page.url(),
    );
    if (!tab) throw new Error('Chrome action target tab missing');
    await browserSession.send('Extensions.triggerAction', {
      id: new URL(extOrigin).hostname,
      targetId: tab.targetId,
    });

    // The browser toolbar popup is not exposed as a Playwright Page.
    const nativePopupUrl = `${extOrigin}/popup.html`;
    const getPopup = async () =>
      (await getTargets()).find(
        (target) => target.type === 'page' && target.url === nativePopupUrl,
      );
    await expect.poll(getPopup, { timeout: 5_000 }).toBeDefined();
    const nativePopup = (await getPopup())!;
    const { sessionId } = await browserSession.send('Target.attachToTarget', {
      targetId: nativePopup.targetId,
      flatten: false,
    });
    const send = popupProtocol(browserSession, sessionId);
    const getButtonPosition = async () => {
      const result = await send<{ result: { value?: { x: number; y: number } } }>(
        'Runtime.evaluate',
        {
          expression: `(() => {
          const button = document.querySelector('button[aria-label="开始录制"]');
          if (!button || button.disabled) return;
          const { left, top, width, height } = button.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`,
          returnByValue: true,
        },
      );
      return result.result.value;
    };
    await expect.poll(getButtonPosition, { timeout: 5_000 }).toBeDefined();
    const point = (await getButtonPosition())!;
    await send('Input.dispatchMouseEvent', {
      ...point,
      type: 'mousePressed',
      button: 'left',
      clickCount: 1,
    });
    await send('Input.dispatchMouseEvent', {
      ...point,
      type: 'mouseReleased',
      button: 'left',
      clickCount: 1,
    });
    const recording = page
      .getByRole('toolbar', { name: '录制控制' })
      .waitFor({ timeout: 15_000 });
    const popupError = async () => {
      const result = await send<{ result: { value?: string } }>('Runtime.evaluate', {
        expression: 'document.body.innerText',
        returnByValue: true,
      }).catch(() => undefined);
      return result?.result.value;
    };
    await recording.catch(async (error: unknown) => {
      throw new Error(
        `Chrome action popup did not start recording. Last popup state: ${await popupError()}`,
        { cause: error },
      );
    });
  } finally {
    await browserSession.detach();
  }
}

function popupProtocol(browserSession: CDPSession, sessionId: string) {
  let nextId = 0;
  return async function send<T = unknown>(method: string, params: object): Promise<T> {
    const id = ++nextId;
    let timer: ReturnType<typeof setTimeout>;
    let onReply: (event: { sessionId: string; message: string }) => void;
    const result = new Promise<T>((resolveResult, rejectResult) => {
      timer = setTimeout(
        () => rejectResult(new Error(`Chrome action popup timed out on ${method}`)),
        5_000,
      );
      onReply = (event) => {
        if (event.sessionId !== sessionId) return;
        const response = JSON.parse(event.message) as {
          id?: number;
          error?: { message: string };
          result: T;
        };
        if (response.id !== id) return;
        if (response.error) rejectResult(new Error(response.error.message));
        else resolveResult(response.result);
      };
      browserSession.on('Target.receivedMessageFromTarget', onReply);
    });
    try {
      await browserSession.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      });
      return await result;
    } finally {
      clearTimeout(timer!);
      browserSession.off('Target.receivedMessageFromTarget', onReply!);
    }
  };
}

test('真实 React 19 和 Vue 3 页面在录制时保留胶囊尺寸、源码位置与错误事件', async () => {
  const [react, vue] = await Promise.all([bundleReactFixture(), loadVueFixture()]);
  const { context, extOrigin, sw } = await launchExtension({
    args: tabCaptureLaunchArgs(),
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  });
  try {
    await serveFixtures(context, react, vue);
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/react`);
    await expect(page.getByRole('heading')).toHaveText(/^React 19\./);

    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    await clickActionPopup(page, extOrigin);

    const toolbar = page.getByRole('toolbar', { name: '录制控制' });
    await expect(toolbar).toBeVisible({ timeout: 20_000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(toolbar.locator('.wl-lamp')).toHaveCSS('animation-name', 'none');
    await expect(toolbar.locator('.wl-wave i').first()).toHaveCSS('transition-duration', '0s');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(toolbar.locator('.wl-lamp')).toHaveCSS('background-color', 'rgb(239, 68, 68)');
    await expect(page.locator('.wl-caption')).toBeHidden();
    await toolbar.screenshot({ path: test.info().outputPath('capsule-recording-1280.png') });
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(toolbar.locator('button').last()).toBeInViewport();
    await toolbar.screenshot({ path: test.info().outputPath('capsule-recording-320.png') });
    await page.setViewportSize({ width: 1280, height: 800 });
    const popup = await context.newPage();
    await popup.goto(`${extOrigin}/popup.html`);
    const sessionId = await popup.evaluate(
      async (request) => {
        const snapshot = (await chrome.runtime.sendMessage(request)) as {
          sessionId?: string;
        };
        if (!snapshot.sessionId) throw new Error('Recording session missing');
        return snapshot.sessionId;
      },
      envelope('wl/panel', 'get-status', {}),
    );
    await page.bringToFront();
    const deliverCaption = (text: string) => sw.evaluate(async ({ url, message }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (tab?.id === undefined) throw new Error('Caption target tab missing');
      await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
    }, { url: page.url(), message: envelope('wl/capsule', 'live-caption', { sessionId, text }) });
    await deliverCaption('本地实时字幕夹具');
    const caption = page.locator('.wl-caption');
    await expect(caption).toBeVisible();
    expect(await caption.locator('#wl-caption-text').evaluate((node) => ({
      text: node.textContent,
      shadow: node.shadowRoot,
    }))).toEqual({ text: '', shadow: null });
    await caption.getByRole('button', { name: '折叠实时字幕' }).click();
    await expect(caption.getByRole('button', { name: '展开实时字幕' })).toHaveAttribute('aria-expanded', 'false');
    await deliverCaption('');
    await expect(caption).toBeHidden();
    const penMode = toolbar.getByRole('button', { name: '开启临时画笔' });
    await penMode.dispatchEvent('click');
    await expect(penMode).toHaveAttribute('aria-pressed', 'false');
    await expect(popup.getByText('● 录制中', { exact: false })).toBeVisible();
    const listEvents = () => listRecords<CapturedEvent>(popup, 'events', sessionId);

    const initialMetrics = await toolbarMetrics(page);
    expect(initialMetrics.bottom).toBe(20);
    await page.evaluate(() =>
      document.documentElement.style.setProperty('font-size', '26px', 'important'),
    );
    expect(await toolbarMetrics(page)).toEqual(initialMetrics);
    const screenshot = test.info().outputPath('capsule-26px-host-root.png');
    await page.screenshot({ path: screenshot });
    await test.info().attach('capsule-26px-host-root', {
      path: screenshot,
      contentType: 'image/png',
    });

    await page.mouse.move(0, 0);
    await expect
      .poll(() => toolbar.evaluate((node) => getComputedStyle(node).opacity), {
        timeout: 6_000,
      })
      .toBe('0.78');
    await toolbar.hover();
    await expect
      .poll(() => toolbar.evaluate((node) => getComputedStyle(node).opacity))
      .toBe('1');
    await page.getByLabel('账户密码').fill('fixture-password');
    await page.getByTestId('react-checkout').click();

    await expect.poll(listEvents, { timeout: 10_000 }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'click',
          coords: expect.objectContaining({
            x: expect.any(Number),
            y: expect.any(Number),
          }),
          timestampMs: expect.any(Number),
          target: expect.objectContaining({
            playwrightLocator: "getByTestId('react-checkout')",
          }),
          sourceHint: expect.objectContaining({
            framework: 'react19',
            componentStack: expect.arrayContaining(['CheckoutPanel']),
            resolutionMethod: 'debugStack_sourcemap',
            filePath: expect.stringMatching(/(?:^|\/)CheckoutPanel\.js$/),
            line: 7,
          }),
        }),
        expect.objectContaining({ kind: 'input', value: '[REDACTED]' }),
        expect.objectContaining({
          kind: 'console_error',
          errorDetail: expect.objectContaining({ message: 'React checkout failed', stack: expect.stringMatching(/stage3\.wl\.test/) }),
        }),
        expect.objectContaining({
          kind: 'network_error',
          errorDetail: expect.objectContaining({
            httpStatus: 500,
            requestUrl: `${ORIGIN}/api/checkout`,
          }),
        }),
      ]),
    );

    await page.goto(`${ORIGIN}/vue`);
    await expect(page.getByRole('heading')).toHaveText(/^Vue 3\./);
    await expect(toolbar).toBeVisible({ timeout: 10_000 });
    expect(await toolbarMetrics(page)).toEqual(initialMetrics);
    await page.getByTestId('vue-checkout').click();

    await page.keyboard.press('Alt+p');
    const resume = toolbar.getByRole('button', { name: '继续录制' });
    await expect(resume).toBeVisible();
    const pausedTimer = toolbar.getByLabel('已暂停时长');
    await expect(pausedTimer).toHaveCSS('border-top-style', 'dashed');
    await expect(toolbar.getByText('已暂停', { exact: true })).toBeVisible();
    await expect(toolbar.locator('.wl-lamp')).toHaveCSS('background-color', 'rgb(245, 158, 11)');
    await page.screenshot({ path: test.info().outputPath('capsule-paused-1280.png') });
    await page.keyboard.press('Alt+p');
    await expect(toolbar.getByRole('button', { name: '暂停录制' })).toBeVisible();

    const grip = toolbar.getByRole('button', { name: /拖动控制胶囊/ });
    const gripBounds = await grip.boundingBox();
    const toolbarBounds = await toolbar.boundingBox();
    if (!gripBounds || !toolbarBounds)
      throw new Error('Capsule drag controls are missing');
    const gripX = gripBounds.x + gripBounds.width / 2;
    const gripY = gripBounds.y + gripBounds.height / 2;
    await page.mouse.move(gripX, gripY);
    await page.mouse.down();
    await page.mouse.move(gripX - toolbarBounds.x + 12, gripY - toolbarBounds.y + 16, {
      steps: 6,
    });
    await page.mouse.up();
    await expect.poll(() => toolbar.boundingBox()).toMatchObject({ x: 0, y: 0 });

    await expect(toolbar.getByLabel('录制时长')).not.toHaveText(/^00:0[0-5]$/);
    await toolbar.getByRole('button', { name: '取消录制' }).click();
    const confirmation = page.getByRole('dialog', { name: '放弃本次录制？' });
    await expect(confirmation).toBeVisible();
    await confirmation
      .getByRole('button', { name: '继续录制' })
      .click({ timeout: 5_000 });
    await expect(confirmation).toBeHidden();
    await expect(toolbar.getByRole('button', { name: '暂停录制' })).toBeVisible();

    await toolbar.getByRole('button', { name: '手动打点' }).click();
    await expect(page.getByRole('status').filter({ hasText: '已打点 ·' })).toBeVisible();
    await toolbar.getByRole('button', { name: '开启临时画笔' }).click();
    await page.mouse.move(800, 400);
    await page.mouse.down();
    await page.mouse.move(855, 460, { steps: 5 });
    await page.mouse.up();
    await toolbar.getByRole('button', { name: '关闭临时画笔' }).click();

    await expect.poll(listEvents, { timeout: 10_000 }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'click',
          coords: expect.objectContaining({
            x: expect.any(Number),
            y: expect.any(Number),
          }),
          target: expect.objectContaining({
            playwrightLocator: "getByTestId('vue-checkout')",
          }),
          sourceHint: expect.objectContaining({
            framework: 'vue3',
            componentStack: ['VueCheckoutPanel'],
            filePath: 'src/VueCheckoutPanel.vue',
            resolutionMethod: 'vue_sfc',
          }),
        }),
        expect.objectContaining({ kind: 'manual_mark' }),
        expect.objectContaining({ kind: 'navigation', value: `${ORIGIN}/vue` }),
        expect.objectContaining({
          kind: 'annotation_draw',
          coords: expect.objectContaining({ x: 827.5, y: 430 }),
          target: expect.objectContaining({
            boundingBox: expect.objectContaining({ x: 800, y: 400, width: 55, height: 60 }),
          }),
          screenshotId: expect.any(String),
        }),
        expect.objectContaining({
          kind: 'console_error',
          errorDetail: expect.objectContaining({ message: 'Vue checkout failed', stack: expect.stringMatching(/stage3\.wl\.test/) }),
        }),
      ]),
    );
    await expect
      .poll(async () =>
        (await listEvents()).filter((event) => event.kind === 'network_error'),
      )
      .toHaveLength(2);
    const events = await listEvents();
    expect(events.filter((event) => event.kind === 'click')).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('fixture-password');
    expect(JSON.stringify(events)).not.toContain('fixture-secret');
    const annotation = events.find((event) => event.kind === 'annotation_draw')!;
    expect(
      await listRecords<ScreenshotRecord>(popup, 'screenshots', sessionId),
    ).toContainEqual(
      expect.objectContaining({
        id: annotation.screenshotId,
        timestampMs: annotation.timestampMs,
        width: expect.any(Number),
        height: expect.any(Number),
      }),
    );

    await toolbar.getByRole('button', { name: '完成录制' }).click();
    await expect(toolbar).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => pageMethodsRestored(page)).toBe(true);

    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${ORIGIN}/react`);
    await expect(page.getByRole('heading')).toHaveText(/^React 19\./);
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'restoredFromCache')))
      .toBe(true);
    await expect(toolbar).toHaveCount(0);
    await expect.poll(() => pageMethodsRestored(page)).toBe(true);
  } finally {
    await context.close();
  }
});

test('GitHub 仓库布局夹具上根字号变化时胶囊尺寸保持稳定', async () => {
  const { context, extOrigin, sw } = await launchExtension({
    args: tabCaptureLaunchArgs(),
  });
  try {
    const page = await context.newPage();
    // Keep the HTTPS host and browser-injected capsule while making the host DOM independent of GitHub availability.
    await page.route('https://github.com/react/react', (route) => route.fulfill({
      contentType: 'text/html; charset=UTF-8',
      body: '<!doctype html><html><head><meta charset="utf-8"><title>react/react</title>'
        + '<style>body{margin:2rem;font:1rem system-ui}main{max-width:70rem;margin:auto}'
        + 'nav{margin-bottom:1rem}h1{font-size:2rem}</style></head>'
        + '<body><nav aria-label="Repository">Code · Issues · Pull requests</nav>'
        + '<main><h1>react/react</h1><p>The library for web and native user interfaces.</p></main>'
        + '</body></html>',
    }));
    const response = await page.goto('https://github.com/react/react', {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    expect(response?.ok()).toBe(true);
    await expect(page.getByRole('heading', { name: /react/i }).first()).toBeVisible();

    await sw.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));
    await clickActionPopup(page, extOrigin);
    const toolbar = page.getByRole('toolbar', { name: '录制控制' });
    const originalMetrics = await toolbarMetrics(page);
    expect(originalMetrics.bottom).toBe(20);
    await page.evaluate(() =>
      document.documentElement.style.setProperty('font-size', '27px', 'important'),
    );
    expect(await toolbarMetrics(page)).toEqual(originalMetrics);

    const screenshot = test.info().outputPath('capsule-github-27px-host-root.png');
    await page.screenshot({ path: screenshot });
    await test.info().attach('capsule-github-27px-host-root', {
      path: screenshot,
      contentType: 'image/png',
    });
    await toolbar.getByRole('button', { name: '完成录制' }).click({ timeout: 5_000 });
    await expect(toolbar).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await context.close();
  }
});

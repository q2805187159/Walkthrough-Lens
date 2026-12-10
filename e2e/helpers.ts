import { expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import path from 'node:path';
import { cp, mkdir } from 'node:fs/promises';

// process.cwd()：playwright test 从仓库根运行（import.meta.url 在 test runner 下不可靠）。
const repoRoot = process.cwd();

export const EXT_ID_HINT = 'ccjoijilkkpmkbnilbhllghjhjhddde'; // edge://extensions 显示的 ID（仅供人工对照）

export interface Launched {
  context: BrowserContext;
  /** 当前 SW（重启后由测试更新）。 */
  sw: Worker;
  /** 扩展 origin（chrome-extension://<id>），在 SW 仍健康时捕获——SW 重启/异常后 url() 可能失效。 */
  extOrigin: string;
}

/** 启动带扩展的 Playwright Chromium（扩展参数与假媒体设备在 playwright.config.ts 的 launchOptions）。 */
export async function launchExtension(
  overrides: Pick<NonNullable<Parameters<typeof import('@playwright/test').chromium.launchPersistentContext>[1]>, 'args' | 'ignoreDefaultArgs'> = {},
  modelCacheStorageDirectory?: string,
): Promise<Launched> {
  // 使用 test fixture 的 launchOptions（含 --load-extension），与 config 单一来源。
  const { chromium } = await import('@playwright/test');
  // 每个 test 独立 profile：持久化上下文有目录锁，并行/连续运行不能共用。
  const profileDir = path.join(repoRoot, '.e2e-profile', `t-${process.pid}-${Date.now()}`);
  if (modelCacheStorageDirectory) {
    const target = path.join(profileDir, 'Default', 'Service Worker', 'CacheStorage');
    await mkdir(path.dirname(target), { recursive: true });
    await cp(modelCacheStorageDirectory, target, { recursive: true });
  }
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    ...(test.info().project.use.launchOptions ?? {}),
    ...overrides,
    viewport: { width: 1280, height: 800 },
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) {
    try {
      sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    } catch (err) {
      // 诊断：SW 未出现——通常是扩展 SW 顶层抛错导致注册失败。收集 console/CDP 信息。
      const pages = context.pages().map((p) => p.url());
      const info = await Promise.all(
        context.backgroundPages().map(async (b) => b.url()),
      );
      throw new Error(
        `[e2e] 扩展 SW 未出现。pages=${JSON.stringify(pages)} backgroundPages=${JSON.stringify(info)} ` +
          `（检查 .output/chrome-mv3/background.js 顶层是否抛错：chrome://extensions 的「错误」按钮）`,
        { cause: err },
      );
    }
  }
  // 收集 SW console 便于失败时定位。
  sw.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(`[sw:${m.type()}]`, m.text());
  });
  // SW 重启后 Playwright 会给新的 Worker 对象：持续跟踪，避免拿已销毁的实例。
  context.on('serviceworker', (w) => {
    w.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.log(`[sw:${m.type()}]`, m.text());
    });
  });
  // 扩展 origin：从 SW 内部的 chrome.runtime.id 构造（sw.url() 在 test runner 的 Worker
  // 未就绪时可能为空）。
  const id = await sw.evaluate(() => chrome.runtime.id);
  const extOrigin = `chrome-extension://${id}`;
  console.log('[e2e] ext origin:', extOrigin);
  return { context, sw, extOrigin };
}

/** 取当前存活的扩展 SW（SW 可能已重启，旧的 Worker 实例失效）。 */
export function liveSw(context: BrowserContext): Worker {
  const workers = context.serviceWorkers();
  const sw = workers.find((w) => w.url().includes('background')) ?? workers.at(-1);
  if (!sw) throw new Error('无存活 SW');
  return sw;
}

/** Windows desktop capture requires a click in the visible extension capture document. */
export async function chooseWindowsDisplay(launched: Launched): Promise<void> {
  if (process.platform !== 'win32') return;
  const picker = () => launched.context.pages().find((page) =>
    page.url().startsWith(`${launched.extOrigin}/capture-picker.html?`));
  await expect.poll(() => !!picker(), { timeout: 10_000 }).toBe(true);
  await picker()!.getByRole('button', { name: '选择窗口或屏幕' }).click();
}


/** 打开一个普通 http 页面（content script 注入目标），返回该页。 */
export async function openContentPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.route('http://wl.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><h1>走查页</h1></body></html>' }),
  );
  await page.goto('http://wl.test/app');
  return page;
}

/**
 * 授予 activeTab（模拟用户在该标签页点击了扩展图标）。
 * tabCapture 要求扩展「已被当前页面调用」；真机由用户点 action 满足，e2e 用
 * chrome.tabs.update 激活目标页 + chrome.action.openPopup 不可用（无手势），
 * 故用 CDP 的 Extensions.invokeAction 等价路径：直接以 action 点击方式激活。
 * 退而求其次：Chromium 对 --load-extension 的未打包扩展，tabCapture 在标签页被
 * 激活且调用方为扩展上下文时放行（实测）。
 */
export async function activateTab(context: BrowserContext, page: Page): Promise<void> {
  // 把内容页带到前台（SW 的 queryActiveTab 取当前窗口活动页）。
  await page.bringToFront();
  const target = context.pages().find((p) => p === page);
  if (!target) throw new Error('content page not in context');
}

/** 在 SW 里执行表达式（直接驱动真实装配代码）。 */
export function inSw<T>(sw: Worker, fn: string, arg?: unknown): Promise<T> {
  return sw.evaluate(fn, arg) as Promise<T>;
}

/** 信封（与 src/shared/protocol.ts 一致；SW 侧会 zod 校验）。 */
export function envelope(channel: string, type: string, payload: unknown) {
  return { v: 1, channel, type, payload, requestId: `e2e-${Math.random().toString(36).slice(2)}`, ts: Date.now() };
}

import { defineConfig } from '@playwright/test';
import path from 'node:path';

const repoRoot = process.cwd();
const extPath = path.join(repoRoot, '.output', 'chrome-mv3');

/**
 * 扩展真机 e2e（AGENTS.md §4.3：pnpm test:e2e）。
 *
 * 用 Playwright 自带 Chromium 以持久化上下文 + --load-extension 加载 .output/chrome-mv3。
 * 本机 Chrome 137+（实测 158）已移除 --load-extension，故用 Playwright Chromium。
 *
 * 媒体授权模型（Stage 2 真机实验结论）：麦克风是 origin 级 Web 内容权限——
 * 可见扩展页在用户手势内 getUserMedia → 按 chrome-extension://<id> 记录 → offscreen 共享
 * （与公开可用项目 chrome-recorder-extension 的实现一致）。
 * 浏览器原生权限 prompt 无法被 Playwright 点击，CDP grantPermissions 也不支持扩展 origin
 * （「Permission can't be granted to opaque origins」），故 e2e 用
 * --use-fake-ui-for-media-stream 让 Chromium 自动接受媒体权限（对所有 origin 放行）——
 * 真机的 prompt 交互由人工验收覆盖（docs/manual-test-stage2.md）。
 * 屏幕选择器用 --auto-select-desktop-capture-source 自动选（真机由用户点选）。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    headless: false,
    viewport: { width: 1280, height: 800 },
    launchOptions: {
      args: [
        `--disable-extensions-except=${extPath}`,
        `--load-extension=${extPath}`,
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--auto-select-desktop-capture-source=Entire screen',
        '--autoplay-policy=no-user-gesture-required',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    },
  },
});

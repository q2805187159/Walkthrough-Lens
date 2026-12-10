#!/usr/bin/env node
/**
 * pnpm build 末尾的 manifest 静态校验（计划 Task 1 Interfaces）。
 * 校验 .output/chrome-mv3：MV3、background SW、side_panel、两个 content_scripts
 *（其一 world=MAIN）、权限集、optional_host_permissions 与 HTML 入口完整性。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(fileURLToPath(new URL('..', import.meta.url)), '.output', 'chrome-mv3');
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function entryScript(html) {
  const htmlPath = join(outDir, html);
  if (!existsSync(htmlPath)) return;
  const src = /<script[^>]+src="([^"]+)"/.exec(readFileSync(htmlPath, 'utf-8'))?.[1];
  if (!src) {
    fail(`${html} 未引用任何 script`);
    return;
  }
  const path = join(outDir, src.replace(/^\//, ''));
  if (existsSync(path)) return path;
  fail(`${html} 引用的脚本不存在：${src}`);
}

function reachableScripts(entry) {
  const visited = new Set();
  const sources = [];
  const queue = [entry];
  for (const file of queue) {
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(file)) {
      fail(`静态导入的脚本不存在：${file}`);
      continue;
    }
    const source = readFileSync(file, 'utf-8');
    sources.push(source);
    for (const specifier of source.matchAll(/(?:\bfrom|\bimport)\s*["'](\.\.?\/[^"'\n]+\.js)["']/g)) {
      queue.push(resolve(dirname(file), specifier[1]));
    }
  }
  return sources;
}

const manifestPath = join(outDir, 'manifest.json');
if (!existsSync(manifestPath)) fail('manifest.json 不存在');
else {
  const m = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  if (m.manifest_version !== 3) fail(`manifest_version=${m.manifest_version}，应为 3`);
  if (!m.background?.service_worker) fail('缺 background.service_worker');
  if (!m.side_panel?.default_path) fail('缺 side_panel.default_path');
  if (m.options_ui?.page !== 'options.html' || m.options_ui.open_in_tab !== true) {
    fail('options_ui 必须在独立标签页打开 options.html');
  }
  for (const [command, key] of Object.entries({
    'toggle-recording': 'Alt+Shift+R',
    'toggle-pause': 'Alt+Shift+P',
    'mark-moment': 'Alt+Shift+M',
  })) {
    if (m.commands?.[command]?.suggested_key?.default !== key) {
      fail(`快捷键 ${command} 必须绑定 ${key}`);
    }
  }
  const cs = m.content_scripts ?? [];
  if (cs.length < 2) fail(`content_scripts=${cs.length}，应 ≥2`);
  if (!cs.some((c) => c.world === 'MAIN')) fail('缺 world=MAIN 的 content script');
  for (const [script, world, markers] of [
    ['capsule', 'ISOLATED', ['walkthrough-lens-capsule', 'data-walkthrough-ignore', 'events-batch']],
    ['probe', 'MAIN', ['wl/page-probe/v1', '_debugStack', '__vueParentComponent']],
  ]) {
    const bundle = `content-scripts/${script}.js`;
    if (!cs.some((entry) => entry.world === world && entry.js?.includes(bundle))) {
      fail(`${bundle} 缺少 ${world} 声明`);
      continue;
    }
    const file = join(outDir, bundle);
    if (!existsSync(file)) {
      fail(`${bundle} 缺失`);
      continue;
    }
    const contents = readFileSync(file, 'utf-8');
    for (const marker of markers) {
      if (!contents.includes(marker)) fail(`${bundle} 缺少装配标记：${marker}`);
    }
  }
  const requiredPerms = ['offscreen', 'sidePanel', 'tabCapture', 'storage', 'tabs', 'clipboardWrite'];
  for (const p of requiredPerms) {
    if (!(m.permissions ?? []).includes(p)) fail(`缺权限 ${p}`);
  }
  const ohp = m.optional_host_permissions ?? [];
  if (!ohp.includes('https://*/*')) fail('缺 optional_host_permissions https://*/*');
  if (!ohp.includes('http://localhost/*')) fail('缺 optional_host_permissions http://localhost/*');

  // manifest 声明的 HTML 入口。
  const manifestHtmlEntries = [
    m.side_panel?.default_path,
    m.action?.default_popup,
    m.options_ui?.page,
  ];
  // 不进 manifest 的固定入口（I2：offscreen 与 permissions 页最易静默缺失）。
  const fixedHtmlEntries = ['offscreen.html', 'permissions.html', 'capture-picker.html', 'report-viewer.html'];
  for (const html of [...manifestHtmlEntries.filter(Boolean), ...fixedHtmlEntries]) {
    if (!existsSync(join(outDir, html))) fail(`HTML 入口不存在：${html}`);
  }

  // 入口 bundle 内容级断言：HTML 引用的 script 必须真的挂载了应用（React 页面含
  // createRoot；offscreen 含引擎）。真机 bug 回归：入口 main.tsx 被清空成只导 CSS，
  // popup 弹出空白小框——只查 HTML 存在拦不住。
  for (const html of ['popup.html', 'sidepanel.html', 'options.html', 'permissions.html', 'capture-picker.html']) {
    const path = entryScript(html);
    if (!path) continue;
    const js = readFileSync(path, 'utf-8');
    if (!js.includes('createRoot')) fail(`${html} 的入口 bundle 不含 createRoot（应用未挂载）`);
  }
  for (const [html, markers] of [
    ['offscreen.html', ['recording-started', 'start-tab-capture', 'start-display-capture', 'capture-annotation', 'process-artifacts', 'extract-frame-at']],
    ['capture-picker.html', ['wl/capture-picker', 'wl:capturePicker', 'start-display-capture']],
  ]) {
    const path = entryScript(html);
    if (!path) continue;
    const sources = reachableScripts(path);
    for (const marker of markers) {
      if (!sources.some((source) => source.includes(marker))) fail(`${html} bundle 缺少引擎装配标记：${marker}`);
    }
  }
  const assets = join(outDir, 'assets');
  const files = existsSync(assets) ? readdirSync(assets) : [];
  const workers = files.filter((file) => /^whisper\.worker-.+\.js$/.test(file));
  const [whisper] = workers;
  if (workers.length !== 1) fail(`本地 Whisper 应只打包一个 Worker，实际为 ${workers.length}`);
  const wasm = files.find((file) => /^ort-wasm-simd-threaded\.asyncify-.+\.wasm$/.test(file));
  if (!whisper || !wasm) {
    fail('缺少本地 Whisper Worker 或 ONNX WASM 资源');
  } else {
    const worker = readFileSync(join(assets, whisper), 'utf-8');
    if (!worker.includes(wasm) || !worker.includes('walkthrough-lens-whisper-cache')) {
      fail('Whisper Worker 未绑定打包的 WASM 或模型缓存');
    }
    if (worker.includes('onnxruntime-node') || worker.includes('transformers.node.mjs')) {
      fail('Whisper Worker 错误包含 Transformers.js Node 构建');
    }
  }
  const extensionCsp = m.content_security_policy?.extension_pages ?? '';
  if (!extensionCsp.includes("'wasm-unsafe-eval'") || extensionCsp.includes("'unsafe-eval'")) {
    fail('扩展 CSP 必须允许本地 WASM，并继续禁用 JavaScript eval');
  }
  for (const name of [
    'jszip-MIT.txt', 'pako-MIT.txt', 'pako-Zlib.txt',
    'dompurify-Apache-2.0.txt', 'lucide-ISC.txt', 'marked-MIT.txt', 'pi-MIT.txt',
  ]) {
    if (!existsSync(join(outDir, 'licenses', name))) fail(`缺少第三方许可声明：${name}`);
  }

  // pi-agent-core (the Agent loop engine) is bundled into the Service Worker. Its heavy
  // provider SDKs (openai / @google/genai / @aws-sdk / proxy-agent) must stay behind
  // dynamic import() and never reach the bundle; the bundle must also remain free of
  // Node builtins and of eval/new Function (MV3 CSP).
  const sw = readFileSync(join(outDir, m.background.service_worker), 'utf-8');
  for (const needle of ['node:fs', 'node:http', 'node:crypto', 'require("node', 'BedrockRuntimeClient', 'GoogleGenAI', '@anthropic-ai/sdk', 'proxy-agent', '@smithy/', '@google/genai', 'from"openai', 'require("openai', "from'openai", "require('openai"]) {
    if (sw.includes(needle)) fail(`Service Worker bundle 含禁止内容：${needle}`);
  }
  if (/eval\s*\(|new Function\s*\(/.test(sw)) fail('Service Worker bundle 含 eval / new Function（违反 MV3 CSP）');
  if (!sw.includes('init_report') || !sw.includes('get_session_evidence') || !sw.includes('add_report_block')) fail('Service Worker bundle 未包含 V2 工作台 Agent 6 工具集');
}

if (errors.length > 0) {
  console.error('❌ build 产物校验失败：');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log('✅ build 产物校验通过（MV3 manifest + 入口完整性）');

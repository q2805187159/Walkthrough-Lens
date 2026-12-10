/**
 * 开源演示素材捕获（不进仓库门禁，本地运行）：
 *   node --experimental-strip-types scripts/capture-demo-media.mts gif|social|all
 *
 * gif：真实 Chromium + 真实扩展（假媒体设备）驱动一条完整走查——
 *      popup 发起标签页录制 → 3-2-1 倒计时 → 悬浮胶囊工具条（打点/画笔/暂停）→
 *      完成录制自动处理 → Side Panel 工作台（Agent 对话/报告预览/素材抽屉/全屏报告三视图）。
 *      逐帧截图后用 ffmpeg 调色板编码为 docs/media/demo-recording.gif。
 * social：渲染 1280×640 品牌卡片 → docs/media/social-preview.png。
 *
 * 复用 e2e/playwright.config.ts 的扩展加载参数（单一事实源）。
 */
import { chromium } from '@playwright/test';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const run = promisify(execFile);
const repoRoot = resolve('.');
const extension = resolve('.output/chrome-mv3');
const outDir = join(repoRoot, 'docs', 'media');
const mode = (process.argv[2] ?? 'all') as 'gif' | 'social' | 'all';

const GIF_FPS = 8;
const GIF_WIDTH = 640;
const FRAME_MS = Math.round(1000 / GIF_FPS);

interface Frame { file: string }

async function ffmpeg(...args: string[]): Promise<void> {
  const { stdout, stderr } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { cwd: repoRoot });
  if (stdout.trim()) console.log(stdout.trim());
  if (stderr.trim()) console.error(stderr.trim());
}

/* ------------------------------ 场景 A+B：真机 GIF ------------------------------ */

async function captureGif(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const framesDir = await mkdtemp(join(tmpdir(), 'wl-gif-frames-'));
  const profile = await mkdtemp(join(tmpdir(), 'wl-gif-profile-'));
  const frames: Frame[] = [];
  let frameIndex = 0;

  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: GIF_WIDTH, height: 400 },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--use-fake-device-for-media-stream',
      '--auto-accept-camera-and-microphone-capture', // tab capture 的假媒体 UI（e2e tabCaptureLaunchArgs 同款）
      '--auto-select-desktop-capture-source=Entire screen',
      '--autoplay-policy=no-user-gesture-required',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  async function shoot(page: import('@playwright/test').Page, label: string): Promise<void> {
    const file = join(framesDir, `f${String(frameIndex++).padStart(5, '0')}-${label}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    frames.push({ file });
  }

  /** 连拍一段（不动 UI，用于呈现倒计时/处理过程的时间感）。 */
  async function burst(page: import('@playwright/test').Page, label: string, count: number, gapMs = FRAME_MS): Promise<void> {
    for (let i = 0; i < count; i++) {
      await shoot(page, label);
      await page.waitForTimeout(gapMs);
    }
  }

  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
    worker.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.log(`[sw:${m.type()}]`, m.text());
    });
    const origin = `chrome-extension://${await worker.evaluate(() => chrome.runtime.id)}`;

    // ---- 内容页（被走查的应用）：真实 http URL（tabs.query url 过滤需要），红→蓝→绿三状态 ----
    const content = await context.newPage();
    await content.route('http://wl.test/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;height:100%;font-family:system-ui,sans-serif}
      #app{height:100%;display:flex;flex-direction:column;justify-content:center;padding:24px;box-sizing:border-box;background:#fee2e2;transition:background .4s}
      h1{font-size:22px;margin:0 0 10px;color:#7f1d1d}
      p{font-size:13px;color:#991b1b;margin:4px 0}
      button{font-size:14px;padding:8px 18px;margin-top:12px;border:0;border-radius:8px;background:#dc2626;color:#fff}
    </style></head><body><div id="app">
      <h1>结账演示站 · Checkout Demo</h1>
      <p>订单 OM-20481 · ¥1,280.00</p>
      <p id="status">点击「提交订单」后接口返回 500，页面卡在加载态。</p>
      <button id="submit">提交订单</button>
    </div><script>
      const app = document.getElementById('app');
      const status = document.getElementById('status');
      const states = [
        ['#fee2e2', '#7f1d1d', '#dc2626', '点击「提交订单」后接口返回 500，页面卡在加载态。'],
        ['#dbeafe', '#1e3a8a', '#2563eb', '网络面板可见 POST /api/checkout 返回 500 Internal Server Error。'],
        ['#dcfce7', '#14532d', '#16a34a', '修复后重新提交：订单创建成功，跳转支付页。'],
      ];
      let i = 0;
      document.getElementById('submit').addEventListener('click', () => {
        i = (i + 1) % states.length;
        const [bg, fg, btn, text] = states[i];
        app.style.background = bg;
        document.querySelector('h1').style.color = fg;
        document.querySelectorAll('p').forEach((p) => (p.style.color = fg));
        const b = document.getElementById('submit');
        b.style.background = btn;
        status.textContent = text;
      });
    </script></body></html>`,
    }));
    await content.goto('http://wl.test/app');
    await content.setViewportSize({ width: GIF_WIDTH, height: 400 });

    // 预置麦克风授权状态（与 e2e readyToRecord 一致），否则 popup 开始按钮走引导分支
    await worker.evaluate(() => chrome.storage.session.set({ 'wl:micGranted': true }));

    // ---- popup UI 展示：先以标签页呈现并拍摄（含模式选择），随后关闭，不干扰真实 action popup 流程 ----
    // 注入 tabs.query 补丁（e2e 同款）：让 popup 认为活动页是内容页，模式按钮不因 protectedPage 禁用
    const popupTab = await context.newPage();
    await popupTab.addInitScript((targetUrl) => {
      const queryTabs = chrome.tabs.query.bind(chrome.tabs);
      Object.defineProperty(chrome.tabs, 'query', {
        configurable: true,
        value: async (query: chrome.tabs.QueryInfo) => {
          if (query.active && query.currentWindow) {
            const found = await queryTabs({ url: targetUrl });
            if (found.length > 0) return found;
          }
          return queryTabs(query);
        },
      });
    }, 'http://wl.test/app');
    await popupTab.goto(origin + '/popup.html');
    await popupTab.getByRole('button', { name: '录制当前标签页' }).waitFor();
    await burst(popupTab, 'popup', 4, 260);
    await popupTab.getByRole('button', { name: '录制当前标签页' }).click();
    await shoot(popupTab, 'popup-mode');
    await burst(popupTab, 'popup-ready', 3, 260);
    await popupTab.close();

    // ---- 真实浏览器 action popup 启动录制（e2e clickActionPopup 同款 CDP 路径），最多重试 3 次 ----
    // 活动页=内容页：activeTab 合法授予，protectedPage=false，胶囊绑定内容页
    let started = false;
    for (let attempt = 1; attempt <= 3 && !started; attempt++) {
      await content.bringToFront();
      await content.waitForTimeout(400);
      const browserSession = await context.browser()!.newBrowserCDPSession();
      const getTargets = async () =>
        (await browserSession.send('Target.getTargets', { filter: [{}] })).targetInfos;
      const tab = (await getTargets()).find((t) => t.type === 'tab' && t.url === 'http://wl.test/app');
      if (!tab) throw new Error('content tab not found for action trigger');
      await browserSession.send('Extensions.triggerAction', {
        id: new URL(origin).hostname,
        targetId: tab.targetId,
      });
      const nativePopupUrl = origin + '/popup.html';
      let popupSession: string | undefined;
      for (let i = 0; i < 50 && !popupSession; i++) {
        const target = (await getTargets()).find((t) => t.type === 'page' && t.url === nativePopupUrl);
        if (target) {
          popupSession = (await browserSession.send('Target.attachToTarget', {
            targetId: target.targetId,
            flatten: false,
          })).sessionId;
        } else {
          await content.waitForTimeout(100);
        }
      }
      if (!popupSession) throw new Error('native popup target not found');
    // flatten:false 协议：Runtime 域要经 Target.sendMessageToTarget 转发（e2e popupProtocol 同款）
    let nextId = 0;
    const popupSend = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      const id = ++nextId;
      const result = new Promise<T>((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`popup CDP timeout on ${method}`)), 5_000);
        const onReply = (event: { sessionId: string; message: string }) => {
          if (event.sessionId !== popupSession) return;
          const parsed = JSON.parse(event.message) as { id?: number; error?: { message: string }; result: T };
          if (parsed.id !== id) return;
          browserSession.off('Target.receivedMessageFromTarget', onReply);
          clearTimeout(timer);
          if (parsed.error) rej(new Error(parsed.error.message));
          else res(parsed.result);
        };
        browserSession.on('Target.receivedMessageFromTarget', onReply);
      });
      await browserSession.send('Target.sendMessageToTarget', {
        sessionId: popupSession,
        message: JSON.stringify({ id, method, params }),
      });
      return result;
    };
    const getStartPoint = async (): Promise<{ x: number; y: number } | undefined> => {
      const r = await popupSend<{ result?: { value?: { x: number; y: number } } }>('Runtime.evaluate', {
        expression: `(() => {
          const b = document.querySelector('button[aria-label="开始录制"]');
          if (!b || b.disabled) return;
          const { left, top, width, height } = b.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`,
        returnByValue: true,
      });
      return r.result?.value;
    };
    let point: { x: number; y: number } | undefined;
    for (let i = 0; i < 50 && !point; i++) {
      point = await getStartPoint();
      if (!point) await content.waitForTimeout(100);
    }
    if (!point) {
      const dump = await popupSend<{ result?: { value?: string } }>('Runtime.evaluate', {
        expression: `(() => {
          const b = document.querySelector('button[aria-label="开始录制"]');
          return JSON.stringify({
            ready: document.readyState,
            title: document.title,
            body: (document.body?.innerText ?? '').slice(0, 300),
            startBtn: b ? { disabled: b.disabled, text: b.textContent } : null,
            buttons: [...document.querySelectorAll('button')].map((x) => ({ label: x.getAttribute('aria-label'), disabled: x.disabled, pressed: x.getAttribute('aria-pressed') })).slice(0, 12),
          });
        })()`,
        returnByValue: true,
      }).catch((e: Error) => ({ result: { value: `dump failed: ${e.message}` } }));
      throw new Error(`开始录制 button never enabled; popup state: ${dump.result?.value ?? 'n/a'}`);
    }
    // 真实手势确认「当前标签页」模式（上次运行残留的模式偏好可能是 screen），再点开始
    const modePoint = (await popupSend<{ result?: { value?: { x: number; y: number } | null } }>('Runtime.evaluate', {
      expression: `(() => {
        const b = document.querySelector('button[aria-label="录制当前标签页"]');
        if (!b || b.disabled) return null;
        if (b.getAttribute('aria-pressed') === 'true') return { skip: true };
        const { left, top, width, height } = b.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
      })()`,
      returnByValue: true,
    })).result?.value;
    if (modePoint && !('skip' in modePoint)) {
      await popupSend('Input.dispatchMouseEvent', { ...modePoint, type: 'mousePressed', button: 'left', clickCount: 1 });
      await popupSend('Input.dispatchMouseEvent', { ...modePoint, type: 'mouseReleased', button: 'left', clickCount: 1 });
      await content.waitForTimeout(300);
    }
    await popupSend('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
    await popupSend('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    // 注意：此处不可抢焦点——真实 popup 失焦即关闭，会截断 start() 的 async 链（e2e 同款纪律）
    await browserSession.detach();
    // 诊断：轮询 SW 状态机快照，看清录制到底进了哪个状态（e2e waitForState 同款读法）
    let lastState = '';
    const stateDeadline = Date.now() + 40_000;
    while (Date.now() < stateDeadline) {
      const snap = await worker.evaluate(() => chrome.storage.session.get('wl:recorderSnapshot')) as Record<string, { state?: string; detail?: string; sessionId?: string }>;
      const s = snap['wl:recorderSnapshot'];
      const cur = s ? `${s.state}${s.detail ? `(${s.detail})` : ''}` : 'null';
      if (cur !== lastState) {
        console.log(`[state] ${cur}`);
        lastState = cur;
      }
      if (s?.state === 'recording') break;
      await content.waitForTimeout(400);
    }
    const snapNow = (await worker.evaluate(() => chrome.storage.session.get('wl:recorderSnapshot')) as Record<string, { state?: string; detail?: string; sessionId?: string }>)['wl:recorderSnapshot'];
    if (snapNow?.state !== 'recording') {
      // 抖动重试（真机 popup 启动链路偶发无响应）：重新触发一次 action popup 流程
      console.log('[retry] recording not started, retrying action popup flow');
      continue;
    }
    started = true;
    }
    if (!started) throw new Error('录制启动重试 3 次仍未进入 recording');
    await content.bringToFront();
    await burst(content, 'countdown', 10, 220); // 3-2-1 倒计时
    await content.waitForTimeout(600);
    const toolbar = content.getByRole('toolbar', { name: '录制控制' });
    await toolbar.waitFor({ timeout: 30_000 }); // 倒计时 + 引擎准备（e2e 用 20s 量级）
    await burst(content, 'recording', 6, 200);

    // 演示「提交订单」失败态 → 打点（胶囊标记关键节点）
    await content.getByRole('button', { name: '提交订单' }).click();
    await content.waitForTimeout(500);
    await toolbar.getByRole('button', { name: '手动打点' }).click();
    await shoot(content, 'mark');
    await burst(content, 'recording2', 5, 200);

    // 切换应用状态（蓝：定位到 500）→ 再打点 → 绿：修复成功
    await content.getByRole('button', { name: '提交订单' }).click();
    await content.waitForTimeout(500);
    await toolbar.getByRole('button', { name: '手动打点' }).click();
    await shoot(content, 'mark2');
    await burst(content, 'recording3', 5, 200);
    await content.getByRole('button', { name: '提交订单' }).click();
    await content.waitForTimeout(500);
    await burst(content, 'recording4', 5, 200);

    await toolbar.getByRole('button', { name: '完成录制' }).click();
    await burst(content, 'finishing', 8, 200); // 完成胶囊/处理过渡

    // ---- Side Panel 工作台：会话已 ready，播种报告文档（引用真实关键帧）后导航演示 ----
    const panel = await context.newPage();
    await panel.goto(origin + '/sidepanel.html');
    await panel.getByRole('heading', { name: 'Walkthrough Lens' }).waitFor();

    // 先等录制会话进入 ready（真实处理链路：合并 + 关键帧抽取，录屏越长越慢），再断言 UI
    const sessionId = await panel.evaluate(async () => {
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        const db = await new Promise<IDBDatabase>((res, rej) => {
          const q = indexedDB.open('walkthrough-lens');
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
        const tx = db.transaction(['sessions', 'screenshots'], 'readonly');
        const sessions = await new Promise<Array<{ id: string; status: string; startedAt: number }>>((res, rej) => {
          const q = tx.objectStore('sessions').getAll();
          q.onsuccess = () => res(q.result as Array<{ id: string; status: string; startedAt: number }>);
          q.onerror = () => rej(q.error);
        });
        const ready = sessions.filter((s) => s.status === 'ready').sort((a, b) => b.startedAt - a.startedAt)[0];
        if (ready) {
          const shots = await new Promise<Array<{ id: string }>>((res, rej) => {
            const q = tx.objectStore('screenshots').getAll();
            q.onsuccess = () => res(q.result as Array<{ id: string }>);
            q.onerror = () => rej(q.error);
          });
          db.close();
          return JSON.stringify({ sessionId: ready.id, shots: shots.map((s) => s.id) });
        }
        db.close();
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error('录制会话未在 90s 内进入 ready');
    });
    const { sessionId: sid, shots } = JSON.parse(sessionId) as { sessionId: string; shots: string[] };
    const shot = (n: number) => shots[Math.min(n, shots.length - 1)] ?? '00000000-0000-4000-8000-000000000000';

    // 播种对话与报告文档（zod 校验字段与 src/types/schema.ts 一致）
    await panel.evaluate(async ({ sid, s1, s2 }: { sid: string; s1: string; s2: string }) => {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const q = indexedDB.open('walkthrough-lens');
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      const now = Date.now();
      const doc = {
        id: '00000000-0000-4000-8000-000000000201',
        sessionId: sid,
        title: '结账提交 500 故障诊断报告',
        markdown: `# 结账提交 500 故障诊断报告\n\n## 事项 1 · 提交订单返回 500（探针实测）\n\n![失败现场](screenshot:${s1})\n\n**复现步骤**\n\n1. 在结账页点击「提交订单」\n2. 观察网络面板：POST /api/checkout → 500\n\n**疑似代码位置**\n\n- \`src/Checkout.tsx:42\`（探针实测，置信度 0.9）\n\n## 事项 2 · 修复后下单成功\n\n![恢复现场](screenshot:${s2})\n\n订单创建成功并跳转支付页，问题闭环。`,
        currentVersion: 1,
        versions: [],
        updatedAt: now,
      };
      const chats = [
        { id: '00000000-0000-4000-8000-000000000301', sessionId: sid, role: 'user' as const, content: '整理这次走查，重点看提交订单的 500 错误。', createdAt: now - 60_000 },
        { id: '00000000-0000-4000-8000-000000000302', sessionId: sid, role: 'assistant' as const, content: '已生成《结账提交 500 故障诊断报告》：2 个事项、2 张关键帧标注、1 处探针实测代码位置。', createdAt: now - 50_000, modelProfileId: 'builtin:demo-preview' },
      ];
      const tx = db.transaction(['documents', 'chatMessages'], 'readwrite');
      tx.objectStore('documents').put(doc);
      const store = tx.objectStore('chatMessages');
      chats.forEach((m) => store.put(m));
      await new Promise<void>((res, rej) => {
        tx.oncomplete = () => res();
        tx.onabort = () => rej(tx.error);
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    }, { sid, s1: shot(0), s2: shot(1) });

    // 打开会话 → 工作台（Agent 对话视图）
    const history = panel.getByRole('region', { name: '历史会话' });
    await panel.reload();
    await history.waitFor({ timeout: 30_000 });
    await history.getByRole('list').getByRole('button').first().click();
    const workbench = panel.getByRole('region', { name: '工作台' });
    await workbench.waitFor({ timeout: 15_000 });
    await panel.waitForTimeout(800);
    await shoot(panel, 'workbench-chat');
    await burst(panel, 'workbench-chat2', 4, 250);

    // 报告预览
    await workbench.getByRole('tab', { name: '报告预览' }).click();
    await panel.waitForTimeout(900);
    await shoot(panel, 'workbench-report');
    await burst(panel, 'workbench-report2', 5, 250);

    // 素材抽屉：真实关键帧
    await workbench.getByRole('button', { name: '查看原始录屏与素材' }).click();
    await panel.waitForTimeout(900);
    await shoot(panel, 'drawer');
    await burst(panel, 'drawer2', 5, 250);
    await workbench.getByRole('button', { name: '关闭素材抽屉' }).click();
    await panel.waitForTimeout(500);

    // 全屏报告三视图（尽力而为：全屏按钮在「报告预览」页签内；全屏在新标签页打开）
    const fullscreenBtn = workbench.getByRole('button', { name: '全屏' }).first();
    if (await fullscreenBtn.isVisible().catch(() => false)) {
      await fullscreenBtn.click();
      await panel.waitForTimeout(1200);
      const reportPage = context.pages().find((p) => p.url().includes('report-viewer'));
      const target = reportPage ?? panel;
      if (reportPage) await reportPage.waitForLoadState('load').catch(() => undefined);
      await shoot(target, 'report-full');
      for (const view of ['研发视图', '精读视图', 'AI 交接']) {
        const btn = target.getByRole('button', { name: view }).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          await target.waitForTimeout(900);
          await shoot(target, `view-${view}`);
        }
      }
    }

    // ---- 编码 GIF（调色板两遍法）----
    const palette = join(framesDir, 'palette.png');
    const concatList = join(framesDir, 'frames.txt');
    const lines = frames.map((f) => `file '${f.file.replace(/\\/g, '/')}'\nduration ${FRAME_MS / 1000}`).join('\n');
    await writeFile(concatList, lines + `\nfile '${frames.at(-1)!.file.replace(/\\/g, '/')}'\n`);
    // 统一尺寸 + 调色板
    await ffmpeg('-y', '-f', 'concat', '-safe', '0', '-i', concatList, '-vf', `scale=${GIF_WIDTH}:-2:flags=lanczos,palettegen=max_colors=128`, palette);
    const gifPath = join(outDir, 'demo-recording.gif');
    await ffmpeg('-y', '-f', 'concat', '-safe', '0', '-i', concatList, '-i', palette, '-lavfi', `scale=${GIF_WIDTH}:-2:flags=lanczos [x]; [x][1:v] paletteuse=dither=bayer`, gifPath);
    const size = (await stat(gifPath)).size;
    console.log(`GIF done: ${gifPath} (${(size / 1024 / 1024).toFixed(2)} MB, ${frames.length} frames @${GIF_FPS}fps)`);
    if (size > 6 * 1024 * 1024) console.warn('⚠ GIF 超过 6MB，考虑降 fps 或 max_colors');
  } finally {
    await context.close();
  }
}

/* ------------------------------ Social preview 卡片 ------------------------------ */

async function captureSocial(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
  const lensSvg = await readFile(join(repoRoot, 'scripts', 'social-lens.svg'), 'utf8').catch(() => '');
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{width:1280px;height:640px;overflow:hidden;font-family:'Segoe UI',system-ui,-apple-system,sans-serif;
      background:radial-gradient(1100px 620px at 78% 18%, #1e3a8a 0%, #0b1220 55%, #070b14 100%);color:#e6edf7;position:relative}
    .glow{position:absolute;width:520px;height:520px;border-radius:50%;filter:blur(90px);opacity:.35}
    .g1{background:#2563eb;top:-160px;right:-80px}
    .g2{background:#7c3aed;bottom:-200px;left:-120px;opacity:.25}
    .wrap{position:relative;z-index:2;padding:64px 72px;height:100%;display:flex;flex-direction:column}
    .brand{display:flex;align-items:center;gap:18px}
    .logo{width:64px;height:64px;display:flex}
    .name{font-size:44px;font-weight:800;letter-spacing:-.5px}
    .name b{color:#60a5fa;font-weight:800}
    .tagline{margin-top:26px;font-size:27px;font-weight:600;line-height:1.5;max-width:760px}
    .tagline .arrow{color:#60a5fa;font-weight:800}
    .sub{margin-top:12px;font-size:17px;color:#9fb0cc;max-width:720px;line-height:1.55}
    .chips{display:flex;gap:12px;margin-top:30px;flex-wrap:wrap}
    .chip{font-size:15px;font-weight:600;padding:8px 16px;border-radius:999px;border:1px solid #2c3d5e;background:#101a2e;color:#c9d7ee}
    .chip.hot{background:#1d4ed8;border-color:#3b82f6;color:#fff}
    .flow{margin-top:auto;display:flex;gap:14px;align-items:stretch}
    .card{flex:1;border:1px solid #26365a;border-radius:14px;background:#0d1626cc;padding:16px 18px}
    .card h3{font-size:15px;color:#7fa4d9;margin-bottom:8px;font-weight:700}
    .card p{font-size:14.5px;line-height:1.5;color:#dbe6f7}
    .pill{position:absolute;top:52px;right:84px;z-index:3;display:flex;gap:10px;align-items:center;
      background:#101a2e;border:1px solid #2c3d5e;border-radius:999px;padding:10px 18px;font-size:14px;box-shadow:0 10px 40px #0008}
    .dot{width:10px;height:10px;border-radius:50%;background:#ef4444;box-shadow:0 0 12px #ef4444}
    .url{position:absolute;bottom:26px;right:76px;font-size:14px;color:#5f7396}
  </style></head><body>
    <div class="glow g1"></div><div class="glow g2"></div>
    <div class="pill"><span class="dot"></span> REC · 结账演示站 <span style="color:#5f7396">01:24</span></div>
    <div class="wrap">
      <div class="brand">
        <div class="logo">${lensSvg || '<svg viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="#60a5fa"/></svg>'}</div>
        <div class="name">Walkthrough <b>Lens</b></div>
      </div>
      <div class="tagline">录屏走查 <span class="arrow">→</span> 带标注截图与复现步骤的 AI 工作清单</div>
      <div class="sub">Record, narrate, and turn walkthroughs into annotated, reproducible step-by-step reports.<br>纯客户端 MV3 扩展 · BYOK 自带模型 Key · 无服务端 · 本地脱敏导出</div>
      <div class="chips">
        <span class="chip hot">边录边口述</span>
        <span class="chip">四级多模态路由</span>
        <span class="chip">只读探针代码定位</span>
        <span class="chip">本地 WebGPU Whisper</span>
        <span class="chip">Markdown · ZIP · HTML</span>
      </div>
      <div class="flow">
        <div class="card"><h3>🎙️ 录制 + 口述</h3><p>悬浮胶囊 + 全局快捷键，录屏时不离开被测页面</p></div>
        <div class="card"><h3>🤖 AI 整理</h3><p>转写、关键帧与页面线索自动组装成可复核的事项清单</p></div>
        <div class="card"><h3>📋 一键交付</h3><p>交互式 HTML 报告、交付 ZIP 与 Markdown，导出前本地脱敏</p></div>
      </div>
    </div>
    <div class="url">github.com/q2805187159/Walkthrough-Lens · MIT</div>
  </body></html>`, { waitUntil: 'load' });
  const out = join(outDir, 'social-preview.png');
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1280, height: 640 } });
  await browser.close();
  console.log(`Social preview done: ${out}`);
}

/* ------------------------------ 入口 ------------------------------ */

if (mode === 'gif' || mode === 'all') await captureGif();
if (mode === 'social' || mode === 'all') await captureSocial();
void readdir; void rm;

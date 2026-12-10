# AGENTS.md —— Walkthrough Lens 全局工程规范（所有 Stage 的上下文锚点）

> 本文件是仓库根目录的全局上下文锚点。任何 Agent/开发者开始工作前必须先读本文件与 [docs/architecture-rfc.md](docs/architecture-rfc.md)（Stage 0 架构 RFC，含核验过的依赖矩阵 §3.1 与 MV3/模型平台事实）。与 RFC 冲突时以 RFC 为准；与上游产品规格 [docs/walkthrough_extension_agent_spec.md](docs/walkthrough_extension_agent_spec.md) 冲突时以 RFC 核验过的事实为准。

## 1. 项目是什么

「Walkthrough Lens」：Chromium MV3 浏览器扩展。参考 Blurt 范式（边录屏边口述 → 自动整理），把一次录屏走查拆成带标注截图、复现步骤、疑似代码位置的事项清单 + 键盘极速审核；通用引擎支持任意口述意图（SOP/测试规格/竞评/复盘）。纯客户端 + BYOK（用户自带模型 Key），无服务端。

## 2. 技术栈与工具链（Stage 0 核验锁定）

| 项 | 选择 | 版本基线（2026-11-26 核验） |
|---|---|---|
| 扩展框架 | WXT | 0.21.5（MIT） |
| 语言 | TypeScript | ≥5.4 |
| UI | React 19 + Tailwind CSS v4 | react 19.3.1 / tailwindcss 4.3.5（MIT） |
| AI Agent 引擎 | `@earendil-works/pi-agent-core` + `pi-ai`（原 `@mariozechner/*`，已迁移） | 1.7.0（MIT，2026-12-03 核验；Vercel AI SDK 规划时候选、**未实际引入**） |
| 转写 | 云端 + @huggingface/transformers（WebGPU Whisper，本地可选） | 4.3.2（Apache-2.0） |
| 存储 | idb（IndexedDB 封装） | 8.0.4（ISC） |
| 校验 | zod v4 | 4.6.7（MIT） |
| 图标/工具 | lucide-react 1.81.0（ISC）· jszip 3.10.2（**双许可，按 MIT 行使**；传递依赖 pako 1.0.11 为 MIT AND Zlib）· @medv/finder 4.0.2（MIT） |
| 运行时 | Node ≥22 · pnpm · Chrome ≥116（tabCapture×offscreen）、Side Panel 114+ |

版本漂移纪律：写 lockfile 前重拉 npm `latest`/具体 tag 复核（见 RFC 附录 A 的链接）；新依赖必须过 license 白名单。

## 3. 目录规范（WXT srcDir 约定）

```
Walkthrough-Lens/           # 仓库根目录
├── AGENTS.md                # 本文件（全局锚点）
├── docs/
│   ├── architecture-rfc.md  # 架构 RFC（Stage 0 交付）
│   ├── walkthrough_extension_agent_spec.md  # 上游产品规格
│   ├── agent.html           # 规格的 HTML 渲染（只读参考）
│   └── superpowers/
│       ├── plans/           # 各 Stage 实施计划
│       └── specs/           # 设计文档（brainstorming 产出）
├── entrypoints/             # WXT 入口约定（srcDir=repo root）
│   ├── background.ts        # L1 SW 状态机总控 + BYOK 代理
│   ├── capsule.content.ts   # L3 悬浮胶囊 + 事件采集（ISOLATED，注意文件名是 capsule.content.ts 而非 content/）
│   ├── probe.content.ts     # L4 MAIN world 只读探针
│   ├── offscreen/           # L2 采集与转写引擎（运行时由 chrome.offscreen.createDocument 创建，不进 manifest）
│   ├── sidepanel/           # L5 工作台
│   ├── popup/               # 快捷启动入口
│   ├── options/             # 设置页（BYOK 配置中心 UI）
│   └── permissions/         # 可见权限引导页（麦克风/origin 授权）
├── src/
│   ├── shared/              # 跨上下文共享：协议信封（protocol.ts）/纯函数与工具（licenseCheck）
│   ├── storage/             # L6 IndexedDB 封装（db.ts v2：mediaChunks 三元主键）+ kvStorage + modelProfiles
│   ├── state/               # 状态机（recorderState）+ 快照持久化（sessionStore）
│   ├── probe/               # React/Vue/异常/网络探针逻辑（Stage 3）
│   ├── media/               # 引擎编排（recordingEngine）/音频管线（audioPipeline）/offscreen 装配（offscreenWiring）/RMS/分片队列/合并
│   ├── asr/                 # 云端 ASR / 本地 Whisper Worker / 音频转换与时间戳
│   ├── privacy/             # 发送模型文本前的本地脱敏
│   ├── background/          # SW 装配（wiring.ts）/router / offscreenManager / recovery / micPermission / micGrant / pageContext
│   ├── ai/                  # 输出模板注册表（outputTemplates）、四级模态路由引擎（Stage 5）
│   ├── types/schema.ts      # 核心数据契约（zod）
│   └── style.css            # Tailwind v4 入口
├── scripts/                 # 门禁脚本（license-check.mjs / verify-build.mjs）
├── tests/                   # Vitest 单测（*.test.ts；helpers/messageRouter.ts 模拟 Chrome 多上下文消息路由）
├── e2e/                     # 真机 e2e（Playwright Chromium 加载扩展；pnpm test:e2e）
├── wxt.config.ts            # WXT 配置（manifest 权限声明）
├── eslint.config.js         # ESLint flat config
├── vitest.config.ts         # Vitest 配置（含 coverage 阈值）
├── playwright.config.ts     # 真机 e2e 配置（--load-extension + 假媒体设备）
└── package.json             # pnpm scripts：dev/build/typecheck/lint/test/test:e2e/license:check
```

- 规则：跨上下文共享的代码（协议/类型/纯函数）放 `src/shared/`；任何 entrypoint 不得直接 import 另一个 entrypoint 的内部模块。
- 公共媒体/UI 工具放 `src/` 对应域目录，禁止在 `entrypoints/` 之间互相 import。
- 工作台通过 `wl/workbench-stream` 转发带请求 ID 的进度、取消及终态。录制完成回执与 Chrome 窗口绑定，处理和导出读取同一会话。修改该链路时覆盖断线、停止和会话切换。
- 模型配置统一使用 `Default / Off / Low / Medium / High` 表达思考深度。Background 负责将已保存的档位转换为模型协议参数，沿用旧连接时保留原有 Extra Body 行为。
- 测试与源文件同构或置 `tests/`，命名 `*.test.ts(x)`。
- 文档产物：plans → `docs/superpowers/plans/`，specs → `docs/superpowers/specs/`（superpowers 工作流约定）。

## 4. TDD 要求（硬性）

1. **任何行为变更先写失败测试**：测试名即行为名（红-绿-重构），提交信息体现 RED→GREEN。
2. 每个模块的交付以测试证明：状态机迁移、消息协议 zod 校验、四级路由决策表（§9.2 输入输出矩阵）、脱敏正则、能力探测降级、分片写入与恢复，都必须有表驱动单测。
3. 测试命令统一走 `pnpm test`（Vitest）；扩展加载/烟雾测试走 `pnpm test:e2e`（Playwright + chromium with-extension）。
4. 覆盖率门禁：`src/ai/`、`src/state/`、`src/shared/` 核心分支 ≥85% 行覆盖（Vitest coverage v8）。
5. **提交前必须全绿**：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`（见 §5 质量门禁）。
6. 禁止跳过失败测试（skip/todo 需在 PR 说明中列出理由）。

## 5. pnpm 质量门禁命令

提交前（每次 commit，合并前必跑）：

```bash
pnpm lint          # ESLint（含 license 白名单检查）
pnpm typecheck     # tsc --noEmit
pnpm test          # Vitest 单测（TDD 红绿）
pnpm test:e2e      # 真机 e2e：Playwright Chromium 加载扩展，真实 MediaRecorder/IndexedDB（e2e/*.spec.ts）
pnpm build         # wxt build → .output/chrome-mv3（含入口 bundle 内容级断言）
pnpm license:check # 依赖许可证审计（MIT/Apache-2.0/ISC/BSD/双许可 MIT 分支白名单）
```

任何一项红 → 不得 commit（pre-commit 钩子强制）。

**装配层验证纪律（Stage 2 真机 bug 系列的教训，7 个 bug 全出在装配层）**：
- `src/background/wiring.ts` 与 `src/media/offscreenWiring.ts` 是**唯一**的装配逻辑所在，必须可在 Node 中用 fake-browser 端到端驱动（`tests/wiring.test.ts` / `tests/offscreen-wiring.test.ts`）；entrypoint 只做薄壳绑定。
- 所有 `chrome.*` 适配层**直接用 `@types/chrome` 的真实类型**，禁止手写签名强转（真 Chrome 抛「No matching signature」而 fake-browser 不校验签名，手写签名是多个真机 bug 的共同根因）。
- 任何跨上下文消息（`chrome.tabs.sendMessage` / `runtime.sendMessage`）在目标文档可能未就绪时，必须有就绪握手或重试——不要假设 createDocument/tab 加载后 listener 已注册。
- **onMessage listener 返回值纪律（Stage 2 popup 闪烁 bug，3 个错误假设后由真机实验定位）**：`runtime.sendMessage` 会投递给**所有其它扩展上下文**（SW / offscreen / popup 页同时收到）。任一上下文的 listener 若对不处理的消息返回 **`Promise<undefined>`（async 函数）**，Chrome 在该 Promise resolve 时把整体响应定为 `null`，抢掉真正应答的上下文。因此：**不处理的消息必须同步 `return undefined`**（不能用 async 函数、不能 return false）；每个上下文只挂一个 listener；SW 的辅助处理（握手/回执）合并在主 listener 内分发。

## 6. MV3 工程禁区（任何 Stage 不得违反）

1. 禁止 `eval` / `new Function` / 远程代码加载（MV3 CSP）。
2. 禁止在 Background SW 存放跨生命周期的可变全局态——必须落 `chrome.storage.session` 并支持冷启动恢复。
3. 禁止在 SW 直接操作 DOM / `MediaRecorder` / `AudioContext` / `getUserMedia`——取流和录制均在同一媒体文档。标签页模式用 Offscreen，Windows 桌面模式与受限环境用可信可见选窗页，详见 RFC §5.8。
4. 禁止 content script / MAIN world 探针接触 API Key 或发起模型请求——一切 AI 请求经 Background 代理（密钥隔离）。
5. 禁止把 Blob/大二进制写入 `chrome.storage`（local/session）——只进 IndexedDB。
6. 禁止未校验的跨上下文消息处理——所有 runtime message 先 zod 校验（防宿主页面伪造）。
7. 禁止 `setTimeout`/`setInterval` 跨 SW 生命周期计时——用 `chrome.alarms`（≥30s）或消息驱动。
8. 禁止在隐藏 Offscreen 弹权限窗——麦克风等授权在可见的 Side Panel/引导页完成。
9. 禁止复用 Screenity（GPL-3.0）或任何 GPL/AGPL 项目的代码/资源/图标——交互可参考，代码零复用。
10. 禁止 `alert`/`confirm`/`prompt` 于扩展 UI——使用自绘组件（Shadow DOM 内）。
11. 禁止把用户的录屏自动上传到用户配置之外的任何第三方（含转存以适配 GLM video_url——必须显式用户通道）。
12. 禁止在探针里写宿主页面（只读纪律）；异常劫持必须记录后透传原行为。
13. 禁止使用宿主的 rem 依赖（胶囊样式 px 锁死，防 `html{font-size}` 缩放破坏）。
14. 同一时刻只允许 1 个 Offscreen Document（`runtime.getContexts` 幂等创建，用后关闭）。
15. 禁止依赖 `@huggingface/transformers` 的 node 构建（必须 web 构建 + onnxruntime-web）。
16. 测试时禁止开着 SW DevTools 跑长录测试（掩盖 SW 回收 bug）。

Stage 4 本地 Whisper 用扩展内打包的 ONNX WASM，CSP 只为 WASM 增加 `'wasm-unsafe-eval'`。模型首次使用时下载权重并写入专属 Cache Storage。录制后的媒体处理复用单一 Offscreen，按 `BLOBS` 与 `WORKERS` 用途创建。

## 7. 许可证红线

- 运行时/开发依赖零 GPL。白名单：MIT、Apache-2.0、ISC、Zlib、BSD-2/3、BlueOak-1.0.0、0BSD、Unlicense、双许可 `(MIT OR GPL-*)` 的 MIT 分支（jszip 3.10.2 已裁定）。SPDX `AND` 表达式的每个分支都必须单独通过白名单（如 pako 1.0.11 的 MIT AND Zlib）。另有程序化放行（`src/shared/licenseCheck.ts` 与 RFC 附录 B 已裁定）：**BlueOak-1.0.0**（MIT 等价宽松许可，graceful-fs 等）、**0BSD / Unlicense**（公有领域/BSD 系；仅由 `pi-ai` 懒加载 provider SDK 传递引入，不进扩展 bundle——2026-12-03 裁定）、**MPL-2.0**（仅限构建工具链传递依赖——不出现在扩展运行时 bundle，文件级弱传染非 GPL 系；若未来有 MPL 代码进入扩展 bundle，须回到 RFC 重新裁定）。
- 新增依赖流程：先核验（registry license 字段 + 源头 LICENSE 文件）→ 更新 RFC §3.1 矩阵 → `pnpm license:check` 过白名单 → 再引入。
- 对 GPL 项目的正确姿势：读公开文档理解交互意图 → 从意图出发自研实现；不读源码后"改写"。
- AI 生成代码的出处自觉：发现生成的代码与某 GPL 项目高度相似时，重写。

## 8. 提交规范

- Conventional Commits：`feat:` / `fix:` / `docs:` / `test:` / `refactor:` / `chore:` / `build:`
- 一次提交一个意图；测试与实现同 commit（TDD 红绿对）。
- 涉及架构决策变更必须同步更新 RFC 与本文件。
- 文档改动（docs:）也走门禁（lint 对 md 表格/链接的检查在 Stage 1 配置）。

## 9. 会话纪律（多 Stage 执行）

- 每个 Stage 建议新会话；开场先读 AGENTS.md + RFC（5 分钟锚点）。
- 工作流：`brainstorming（如需细化）→ writing-plans → TDD 实现 → 验收 → code-review`。
- 长任务必须用 ledger（`docs/superpowers/plans/<plan>.md` 配套 progress 记录）防上下文退化。
- 报告风格：先结论后细节；所有断言附证据（命令输出/文档链接/核验日期）。

## 10. 常见坑速查（详细避坑见 RFC §12 与上游规格 §8）

- React 19 无 `_debugSource`：走 `_debugStack` + Source Map（show-component 思路）。
- GLM 视频仅公网 URL（≤200MB、MP4/MKV/MOV），无通道 → 自动 Tier 2。
- Gemini inline <20MB / Files API ≈2GB/文件；Tier 1 需用户显式开启。
- 悬浮胶囊 rem 陷阱：px 锁死。
- 胶囊、事件采集和 MAIN 探针绑定当前标签页会话。桌面窗口/全屏模式沿用 RFC §5.8 的媒体链路。录制期间的扩展 UI 须用 `data-walkthrough-ignore="true"` 标记。
- MediaRecorder 分片 `timeslice=5000` 即写 IndexedDB，防 OOM。
- `@medv/finder`（不是 `finder`）。

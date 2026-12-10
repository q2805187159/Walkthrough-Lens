# Walkthrough Lens —— 录屏走查浏览器插件 · 架构 RFC（Stage 0）

- **文档状态**：Draft v1（待用户批准）
- **核验日期**：2026-11-26（所有版本号与协议结论均以当日 npm registry / GitHub API / 官方文档第一手数据为准）
- **读者**：后续所有 Stage 的实现者与评审者
- **上游规格**：[docs/walkthrough_extension_agent_spec.md](walkthrough_extension_agent_spec.md)（产品完整规格书：交互动线、数据契约、Stage 0-6 路线图）；本 RFC 是其 Stage 0 交付物，与其冲突时以本 RFC 核验过的事实为准
- **上游参考**：[AGIHunt/blurt](https://github.com/AGIHunt/blurt)（MIT，交互范式参考）、[alyssaxuu/screenity](https://github.com/alyssaxuu/screenity)（GPL-3.0，仅交互参考、零代码复用）

---

## 1. 愿景与问题陈述

### 1.1 一句话愿景

把「口喷鸡 Blurt」的「**边录屏边口头吐槽 → 自动拆成带标注截图、复现步骤、疑似代码位置的事项清单 + 键盘极速审核**」范式，从 Mac 桌面端搬到 Chromium MV3 浏览器内，且对被走查页面保持最小侵入。

### 1.2 问题陈述

一名开发者/测试/产品在走查一个 Web 页面时，典型流程是：录屏 + 口头吐槽 → 录完把视频丢给 AI 整理 → 拿到一份不错的清单 → 但截图要自己截、复现步骤要自己写、疑似代码位置要自己翻。Blurt 证明了这条链路可以自动化，但它是一条 Mac 桌面链路：纯录屏像素 + 口述转写，**没有 DOM 级、Console 级、Network 级的上下文**，也够不到 Chrome 里才有的 Side Panel 协作界面。

Walkthrough Lens 的核心命题：**在浏览器内，用比像素更便宜、更精确的信号（DOM 事件、控制台错误、网络失败、组件源码位置）与录屏像素互相印证，把「录屏走查」的整理成本压到接近零。**

### 1.3 目标用户

| 用户 | 场景 | 得到什么 |
|---|---|---|
| 前端开发者 | 走查自己负责的页面 | 带疑似代码位置的事项清单（React/Vue 组件名 + 源码行号） |
| QA / 测试 | 功能走查 | 带复现步骤与断言截图的测试规格 |
| 产品 / 设计 | 体验走查 | 体验问题清单 + 截图标注 |
| 桌面软件走查者 | 本地软件（非浏览器页面） | 纯像素链路（无探针增强） |
| 任意用户 | 整理成 SOP 教程 / 竞品评审 / 复盘报告 | 自由图文文档画布 + 多轮多模态 AI 对话 |

---

## 2. 目标 / 非目标 / 反目标

### 2.1 目标（Goals）

1. **录制**：当前标签页（tabCapture，含 tab 音频与麦克风）或桌面窗口/全屏（getDisplayMedia，兼容本地软件走查）。
2. **探针**：DOM 事件流（点击/输入/导航）、Console 拦截（error/warn）、Network 元数据（失败/慢请求）、React 18&19 与 Vue 3 源码级组件定位（dev 构建最佳，生产构建尽力）。
3. **悬浮胶囊**：Shadow DOM 隔离的录制控制 UI，呼吸灯、实时音量波形、打点、临时画笔、暂停/继续、完成、取消（带防误触二次确认）。
4. **Side Panel 整理**：录制完成 → 在 Side Panel 内多轮多模态 AI 对话整理录屏；结构化事项清单 + 自由图文文档画布双视图；首发内置「录屏走查」预设 + 用户自定义输出模板或自由口述。
5. **BYOK**：用户可完全自定义任意 AI 模型的 Base URL / API Key / Model ID（智谱 GLM-4.6V/5V-Turbo、Gemini、OpenAI/Codex、xAI Grok、DeepSeek、本地 Ollama 等）。
6. **四级异构模态自适应路由引擎**：把同一份录制工件按所选模型的模态能力自动适配为「原生视频 / 关键帧图集+语音剧本 / 拼图故事板 / 纯文本」。
7. **隐私**：本地优先——录制工件全部存 IndexedDB，AI 调用仅在用户显式发起整理时发生，且内容仅发给用户自己配置的模型端点。

### 2.2 非目标（Non-Goals）

- 不做移动浏览器（Firefox/Safari desktop 与移动端不在首发范围）。
- 不做「云端整理服务/后端」——插件纯客户端 + BYOK 直连。
- 不做通用型屏幕标注工具（Screenity 的完整编辑器）——标注仅限录制期间的临时画笔。
- 不做视频编辑器（剪辑/拼接/转码导出 MP4 之外格式）。
- 不做自动修复 Bug、自动提交 Issue 到外部系统（首版导出 Markdown/图片，集成 Jira/GitHub 属后续 Stage 可选）。
- 不做实时协作/多用户。

### 2.3 反目标（Anti-Goals，技术失败即产品失败）

- **依赖任何 GPL 代码**（包括 Screenity 代码复用）——许可红线，详见 §3.1。
- **把用户 API Key 发给除用户配置端点以外的任何第三方**（包括扩展自己的"云服务"）。
- **录制到用户未明确授权的内容**——启动录制必须来自用户手势，桌面录屏走系统选择器，tabCapture 走用户手势。
- **对页面渲染/交互造成可感知影响**——悬浮胶囊 Shadow DOM 隔离、探针零重排、离屏转写。

---

## 3. Stage 0 核验结论（事实基座）

> 本章所有版本号、License、平台/模型能力均为 2026-11-26 第一手核验：npm registry `latest` dist-tag（含 `license` 字段）、GitHub REST API（repo 与 release 元数据）、developer.chrome.com 官方文档、各模型官方文档。核验链接见附录 A。**未列出的库一概不引入。**

### 3.1 拟缝合依赖矩阵（运行时）

| 库 | 核验版本 | License | MV3 / 兼容性结论 | 本项目用途 |
|---|---|---|---|---|
| `wxt` | 0.21.5 | MIT | MV3 框架本体；engines 要求 Node ≥22；peer vite ^6.3.4\|\|^7\|\|^8、TS ≥5.4 | 扩展构建框架（content/background/sidepanel/offscreen/unlisted 入口约定） |
| `react` / `react-dom` | 19.3.1 | MIT | 无环境限制；Side Panel 页面与 Shadow DOM 胶囊均可用 | 全部扩展 UI |
| `ai` | 7.0.183 | Apache-2.0 | **未实际引入**（2026-12-03 核对 `package.json`：Stage 5 以手写 fetch transport 实现，见 §4 取舍表修订） | 规划时的多模态对话候选；现由 `@earendil-works/pi-agent-core` + 自定义 StreamFn 承担 |
| `@ai-sdk/google` | 4.0.128 | Apache-2.0 | 同上 | Gemini（Tier 1a 视频链路） |
| `@ai-sdk/openai` | 4.0.125 | Apache-2.0 | 同上 | OpenAI/Codex |
| `@ai-sdk/xai` | 5.0.52 | Apache-2.0 | 同上 | Grok |
| `@ai-sdk/openai-compatible` | 3.0.96 | Apache-2.0 | 同上 | 智谱 GLM、DeepSeek、本地 Ollama 等 OpenAI 兼容端点 |
| `@ai-sdk/react` | 4.0.188 | Apache-2.0 | **未实际引入**（同 `ai`） | 规划候选，未使用 |
| `@huggingface/transformers` | 4.3.2 | Apache-2.0 | web 构建（`transformers.web.js`）+ onnxruntime-web，WebGPU 优先、WASM 兜底；在 offscreen worker 内运行 | Whisper 浏览器端离线转写 |
| `idb` | 8.0.4 | ISC | 无限制 | IndexedDB 封装（会话/事件/帧 Blob 持久化） |
| `jszip` | 3.10.2 | **(MIT OR GPL-3.0-or-later)** | 无限制 | 导出 Markdown+图片 zip。**双许可按 MIT 分支行使**（见 §3.2） |
| `pako` | 1.0.11（`jszip` 传递依赖） | **(MIT AND Zlib)** | 无限制；SPDX `AND` 要求同时遵守两项宽松许可 | JSZip 压缩实现；npm registry 与包内 `LICENSE` / `lib/zlib/README` 已核验 |
| `zod` | 4.6.7 | MIT | 无限制；满足 `ai` 的 peer 约束 | 消息协议、配置、输出 schema 校验 |
| `lucide-react` | 1.81.0 | ISC | peer react ^16.5.1…^19 | 图标，2026-12-01 复核 registry 与上游 tag |
| `marked` | 18.4.0 | MIT | Node ≥20 构建，浏览器运行 | Markdown 解析，保留上游许可文本 |
| `dompurify` | 3.5.0 | Apache-2.0（从 MPL-2.0 OR Apache-2.0 择一） | 浏览器 DOM | HTML 净化，类型传递依赖 `@types/trusted-types` 为 MIT |
| `tailwindcss` + `@tailwindcss/vite` | 4.3.5 / 4.3.5 | MIT | Vite 插件，与 WXT(Vite) 兼容；vite peer ^5.2\|\|^6\|\|^7\|\|^8 | 样式（Tailwind v4 CSS-first 配置） |
| `@medv/finder` | 4.0.2 | MIT | 纯 DOM 工具函数，任意 world 可用 | DOM 元素 → 稳定 CSS 选择器（复现步骤/标注锚点）。**注意：包名已从 `@medv/finder` scoped 形式发布，legacy `finder` 包不可用** |
| `@earendil-works/pi-agent-core` | 1.7.0 | MIT | 2026-12-03 核验：`Agent` 运行时只从 `pi-ai` 导入抽象 helper（`EventStream`/`toToolDeclaration`/`validateToolArguments`）；engines Node ≥22.19；传递依赖 `pi-ai`、`pi-schema` 均 MIT | 工作台多轮 Agent Loop 引擎：`Agent` 类（`subscribe`/`steer`/`followUp`/`abort`/`state.messages`），必填 `streamFn` 槽位由本项目 Background `modelProxy` 适配 |
| `@earendil-works/pi-ai` | 1.7.0 | MIT | 2026-12-03 核验：重型 provider SDK（`openai`、`@google/genai`、`@aws-sdk/*`、`@anthropic-ai/sdk`、`proxy-agent`）全部位于 `dist/api/*.lazy.js` 的动态 `import()` 之后；实测仅含 `Agent` 的浏览器 bundle **156 KB（gzip 38 KB）**，bundle 内 `node:` 导入 0 处、`eval`/`new Function` 0 处。`dist/utils/provider-env.js` 的 `require("node:fs")` 位于 `typeof process === "undefined"` 守卫之后，SW 中永不执行 | `StreamFn` 契约与 `AssistantMessageEventStream`、pi `Message` 类型；本项目**不调用**其内置 provider，只复用抽象层 |

**peer 交集裁定**：vite 取 ^8（wxt devDeps 与 @tailwindcss/vite peer 均满足）；TypeScript ≥5.4；Node ≥22；包管理器 pnpm。

### 3.2 参考项目、许可证隔离与 GPL 红线

| 项目 | 核验状态（2026-11-26） | License | 参考方式与隔离措施 |
|---|---|---|---|
| [AGIHunt/blurt](https://github.com/AGIHunt/blurt) | Swift/Mac，main 分支活跃（2026-09 创建，持续更新至 2026-11） | MIT | **产品范式参考**（录屏→口述→清单→键盘审核的信息结构）；零代码复用（语言/平台不同） |
| [alyssaxuu/screenity](https://github.com/alyssaxuu/screenity) | 活跃，19k stars | **GPL-3.0** | **仅交互/UX 参考**（悬浮工具条、标注交互、防误触设计）；**严禁复制任何代码、资源、图标**。隔离手段：本仓库 CI 质量门禁含 license 检查，且贡献规范明令禁止「参照 Screenity 源码改写」——所有同类交互必须从交互意图出发自行实现 |
| [sidorares/show-component](https://github.com/sidorares/show-component) | v2.3.0（2026-02-25 release，含 Chrome 扩展产物） | MIT | **React 探针的实现参考**：React 19 `element._debugStack` → owner 链 → sourceMappingURL 解析 → 源码 file:line；其 Memo/ForwardRef/i18n 包装组件的归一化处理思路可借鉴。MIT 允许代码级借鉴，但本项目探针为独立实现，只移植算法思路 |
| [aidenybai/react-grab](https://github.com/aidenybai/react-grab) | @react-grab/cli 0.2.0（2026-08） | MIT | 「抓取任意 UI 元素喂给 agent」的**取数口径参考**（元素序列化的信息取舍） |
| [privatenumber/vue-dom-hints](https://github.com/privatenumber/vue-dom-hints) | **已归档**（archived，最后 release v1.3.0 = 2023-02） | MIT | Vue 探针**仅思路参考**：`__vueParentComponent` 遍历 + dev 构建 `__file` 溯源。归档不可依赖，Vue 3 探针完全自研（见 §7） |
| [antonmedv/finder](https://github.com/antonmedv/finder) | master，scoped npm 包 4.0.2 | MIT | 作为 npm 依赖直接使用（非复制代码） |

**GPL 政策（全 Stage 生效）**：
1. 运行时与开发依赖零 GPL。jszip 3.10.2 为 `(MIT OR GPL-3.0-or-later)` 双许可——npm 分发同一制品，用户可择一行使；本项目**选择 MIT 分支**（与 GPL 感染无关）。其传递依赖 pako 1.0.11 声明 `(MIT AND Zlib)`，pako 包含 MIT 与 Zlib 两项文本；`license:check` 对 `AND` 表达式逐项检查，只有每一项均在白名单时放行。
2. Screenity（GPL-3.0）与任何 GPL/AGPL 项目：只读交互意图，禁止代码/资源/图标复用。
3. 新增依赖必须先过 `pnpm license:check`（白名单：MIT / Apache-2.0 / ISC / Zlib / BSD / BlueOak-1.0.0 / 0BSD / Unlicense / 可行使的 MIT* 双许可分支），白名单外一律禁用；`AND` 表达式须全部命中白名单。

### 3.3 MV3 平台事实（核验自 developer.chrome.com）

| 事实 | 结论与对架构的约束 |
|---|---|
| 标签页捕获 | Chrome 116+：`tabCapture.getMediaStreamId` 可在 Service Worker 内于用户手势后调用，返回 streamId；**流必须在 offscreen document 兑换**（`getUserMedia` + `chromeMediaSource: 'tab'`，音视频同流）；offscreen reason 用 `USER_MEDIA` |
| 桌面/窗口捕获 | 使用 `getDisplayMedia` 的浏览器选择器授权。Windows 使用独立可信选窗页保留用户手势。其他环境优先在 Offscreen（`DISPLAY_MEDIA`）执行，遇上下文受限时转可见页。取流与录制在同一文档。 |
| Side Panel | `chrome.sidePanel`，Chrome 114+，MV3 专属；`side_panel.default_path` 指定入口页 |
| SW 生命周期 | 空闲 ~30s 回收、单事件处理 5min 硬上限；`chrome.*` API 调用/事件与 WebSocket 活动会重置 30s 计时；**`setTimeout`/`setInterval` 不保活**；DevTools 挂着永不回收（会掩盖 bug，测试必须关掉） |
| 动态主机授权 | `optional_host_permissions`（如 `"https://*/*"`、`"http://localhost/*"`）+ 用户手势内 `chrome.permissions.request({ origins })`；授权持久保存——BYOK 任意 Base URL 的授权基础 |
| Content Script world | WXT `defineContentScript({ world: 'ISOLATED' \| 'MAIN' })`；探针需 MAIN world（读 React/Vue 内部对象），胶囊 UI 驻留 ISOLATED world |
| MV3 CSP | 扩展页禁止 `eval`/`new Function`/远程代码；模型权重（数据）远程拉取不受「远程代码」约束，但 WASM 运行时文件须随扩展打包或走 `web_accessible_resources` |

### 3.4 模型能力事实（路由引擎的输入，核验自各官方文档）

| 模型/平台 | 原生视频 | 多图输入 | 纯文本 | 关键限制（第一手核验） | 适配 Tier |
|---|---|---|---|---|---|
| Google Gemini | ✅ | ✅ | ✅ | inline 传视频要求**总请求 <20MB**；更大走 **Files API**（约 2GB/文件、约 1h 视频时长上限量级；上传后以 file URI 引用） | Tier 1a |
| 智谱 GLM-4.6V / 4.5V / 5V(-Turbo) | ✅ | ✅ | ✅ | **视频仅支持公网 URL**（`video_url`，官方明确不支持 Base64），单视频 ≤200MB，格式 MP4/MKV/MOV；图片支持 base64 与 URL | Tier 1b / Tier 2 |
| OpenAI（GPT-4o 类/Codex） | ❌ | ✅（有图数与分辨率限制） | ✅ | 无视频输入 | Tier 2 → Tier 3 |
| xAI Grok | ❌ | ✅（部分模型支持图片输入） | ✅ | 无视频输入（核验于 2026-11：chat 模型无视频输入模态） | Tier 2 → Tier 3 |
| DeepSeek | ❌ | 实验（V4-Flash-Vision-Exp） | ✅ | 主力 chat 模型纯文本 | Tier 4 |
| 本地 Ollama | 取决于用户模型 | 取决于用户模型 | ✅ | `http://localhost:11434`；模态由用户实际模型决定 | Tier 2-4 |

> 路由引擎**不硬编码上表**：每个模型档案（ModelProfile）携带用户可改的模态能力声明，内置预设仅是初值。上表是「内置预设」的事实依据。

### 3.5 原则声明（贯穿后续所有 Stage）

1. **只依赖已核验清单**：新增任何运行时/开发依赖前必须重新核验版本与 License 并更新 §3.1 矩阵；License 不在白名单（MIT / Apache-2.0 / ISC / BSD / 双许可 MIT 分支）内的一律拒绝。
2. **Screenity 零代码红线**：所有录屏/标注交互均从交互意图出发自行实现。
3. **事实随核验漂移**：模型能力（如 GLM 视频仅 URL、Gemini Files API 限额）以官方文档当前版本为准，路由引擎将其做成**数据**（ModelProfile 能力字段）而非硬编码分支，允许用户覆盖。
4. **本地优先隐私模型**：录制工件默认只落本地 IndexedDB；任何网络传输仅在用户显式发起整理且已配置模型端点时发生。

---

## 4. 关键取舍（Alternatives Considered）

| 决策点 | 备选方案 | 选择 | 理由 |
|---|---|---|---|
| 扩展框架 | WXT / 原生 JS / Plasmo | **WXT** | Vite 原生、TS 清单生成、Shadow DOM UI 与 offscreen/sidepanel 入口约定齐全（上游规格指定） |
| 多模态接入 | Vercel AI SDK / 手写 fetch 适配各家 | **Vercel AI SDK + openai-compatible 自适配** | 一套 TS 接口覆盖 Gemini/OpenAI/xAI/任意兼容端点，结构化输出（zod）与流式原生支持；深度定制需求通过 provider 自定义实现 |
| 转写引擎 | 仅云端 / 仅本地 / 双轨 | **双轨（默认云端，可选本地 WebGPU Whisper）** | 敏感内网场景纯本地；普通用户享受云端精度与词级时间戳 |
| 录制管线 | content script 内 getDisplayMedia / offscreen 统一采集 | **offscreen 统一采集** | content script 跨导航即断；offscreen 才能跨导航持续录制（MV3 官方模式） |
| 原始视频 → 模型 | 直传整段视频 / 抽帧+剧本 | **默认 Tier 2（关键帧图集+剧本），Tier 1 仅用户显式开启** | 继承 Blurt 的省 Token 范式；且 GLM 视频仅公网 URL（浏览器端无公网地址可用），直传对多数模型不可行 |
| UI 栈 | React + Tailwind / 原生 DOM / Vue | **React 19 + Tailwind v4** | 生态与 AI SDK React 绑定（`@ai-sdk/react`）契合；Shadow DOM 样式隔离走 WXT `createShadowRootUi` + px 锁死 |
| 状态持久化 | 内存态 / chrome.storage / IndexedDB 分层 | **分层：session 态走 `chrome.storage.session`，工件走 IndexedDB，设置走 `chrome.storage.local`** | SW 被回收后可恢复；大工件不占 storage 配额 |

---

## 5. 六层 MV3 运行时架构

### 5.0 总览图

```
┌────────────────────────────────────────────────────────────────────┐
│ Chromium 浏览器进程模型（同一扩展，六个隔离运行时）                    │
├────────────────────────────────────────────────────────────────────┤
│ L1 Background Service Worker (entrypoints/background.ts)           │
│    全局状态机总控 · tabCapture streamId 获取 · Offscreen/SidePanel  │
│    生命周期管理 · BYOK 代理转发（CORS 绕过 + 密钥隔离） · 消息总线    │
├────────────────────────────────────────────────────────────────────┤
│ L2 Offscreen Document (entrypoints/offscreen/)                     │
│    MediaRecorder · tabCapture/getDisplayMedia/麦克风混音            │
│    · RMS 音量电平 · 5s 分片落 IndexedDB · 关键帧抽取与 Canvas 标注   │
│    · WebGPU Whisper 本地转写（worker）                              │
├────────────────────────────────────────────────────────────────────┤
│ L3 Content Script - ISOLATED world (entrypoints/content/)          │
│    Shadow DOM 悬浮胶囊 · 点击波纹 · 临时画笔 · 实时字幕条            │
│    · 事件采集（finder 选择器）· 密码脱敏                             │
├────────────────────────────────────────────────────────────────────┋────┐
│ L4 Page Probe - MAIN world (entrypoints/probe.content.ts)          │ 页面│
│    React 18 _debugSource / React 19 _debugStack+SourceMap          │ 沙盒│
│    · Vue __vueParentComponent · console/网络劫持（只读）             │    │
├────────────────────────────────────────────────────────────────────┤────┤
│ L5 Side Panel (entrypoints/sidepanel/)                             │    │
│    启动器 · 处理进度 · 事项清单审核（键盘流） · 多轮多模态对话        │    │
│    · 双视图（清单/文档画布） · 导出                                  │    │
├────────────────────────────────────────────────────────────────────┤────┤
│ L6 存储 (src/storage/)                                              │    │
│    IndexedDB: 音视频分片 Blob / 关键帧 / 转写 / 事件 / 事项 / 对话   │    │
│    chrome.storage.local: 设置+ModelProfile(密钥)                    │    │
│    chrome.storage.session: 状态机快照(SW 重启恢复)                  │    │
└────────────────────────────────────────────────────────────────────┴────┘
```

### 5.1 L1 Background Service Worker —— 状态机总控与 BYOK 代理

**职责**：全局状态机（`IDLE → PREPARING → RECORDING → PAUSED → PROCESSING → READY / FAILED`）唯一权威持有者；`tabCapture.getMediaStreamId`（用户手势后，Chrome 116+）；Offscreen Document 与 Side Panel 的幂等创建/释放；BYOK 模型请求的 Background 代理（见 §8.3）；跨上下文消息路由。

**生命周期纪律**（MV3 硬约束）：
- 状态机当前态**必须**每次变更即写入 `chrome.storage.session`；SW 被 Chrome 回收后冷启动时从 session 快照恢复，绝不依赖内存全局变量。
- SW 空闲 ~30s / 单事件 5min 硬上限：所有录制重活下沉 L2，SW 只做编排。
- 状态机迁移由消息驱动，事件处理函数力求 <50ms 返回，长任务 `await` 前先持久化状态。
- 不得用 `setTimeout`/`setInterval` 跨 SW 生命周期计时（重启即丢），需要周期任务用 `chrome.alarms`（最小 30s）。

### 5.2 L2 Offscreen Document —— 采集与转写引擎

**职责**：唯一的 DOM 媒体上下文。承载 `MediaRecorder`（WebM/VP9+Opus）、tabCapture 流兑换（`getUserMedia` + `chromeMediaSource: 'tab'`）、麦克风采集与 `AudioContext` 混音（tab 音频接 `destination` 保回放 + 混合流 + **独立纯净人声轨**供 ASR）、实时 RMS 音量电平（驱动胶囊波形）、5 秒分片写 IndexedDB、Canvas 关键帧标注、WebGPU Whisper worker。

**关键工程约束**：
- Chrome 同一扩展仅允许 **1 个** Offscreen Document，通过 `chrome.runtime.getContexts` 幂等创建。录制使用 `USER_MEDIA` 或 `DISPLAY_MEDIA`，需要专用后处理文档时使用 `BLOBS` 与 `WORKERS`。
- Offscreen 无法直接弹麦克风授权窗：首次在 Side Panel（可见上下文+用户手势）完成 `getUserMedia` 授权，之后 Offscreen 静默调用。
- 分片纪律：`timeslice = 5000ms`，`ondataavailable` 即异步写 IndexedDB 并释放引用，防 OOM。
- 录屏结束后若无转写/抽帧任务，及时 `chrome.offscreen.closeDocument` 释放内存。
- Stage 4 的 Whisper Worker 从扩展包装载 ONNX WASM，CSP 使用 `'wasm-unsafe-eval'`。权重文件单独下载并缓存，推理使用本地 PCM。云端 ASR 由 Background 代理，只读取独立麦克风轨。

### 5.3 L3 Content Script（ISOLATED）—— 悬浮胶囊与事件采集

**职责**：WXT `createShadowRootUi` 渲染人体工程学胶囊（呼吸灯、4 柱音量波形、打点、画笔、暂停/继续、完成、防误触二次确认取消、拖拽磁吸、3s 静默半透明 0.78）；点击波纹；临时画笔层（2.5s 自动渐隐+最清晰瞬截帧）；实时字幕条；宿主交互事件采集（click/input/navigation，`@medv/finder` 生成稳定 CSS 选择器 + Playwright 语义定位器优先级）。

**关键工程约束**：
- 胶囊与波纹/画笔层全部封在 Shadow DOM；全部尺寸 **px 锁死**（防宿主 `html{font-size}` 缩放）。
- 插件自身 UI 宿主与交互图层使用 `data-walkthrough-ignore="true"` 标记，事件采集按 composed path 过滤。
- 密码框（`input[type=password]`、`autocomplete*=cc-`、`data-sensitive`）强制 `[REDACTED]`，绝不采明文。
- Content script 无密钥、无网络调用权：一切 AI 请求经消息走 Background 代理。

### 5.4 L4 Page Probe（MAIN world）—— 源码定位与异常探针

**职责**：在宿主页面主 JS 环境**只读**采集：React 18 `fiber._debugSource`；React 19 `fiber._debugStack`（配 Source Map 解析还原 file:line）；Vue 3 `__vueParentComponent.type.__file`；`console.error` / `window.onerror` / `unhandledrejection` 劫持（记录后透传）；失败 `fetch`/`XMLHttpRequest` 元数据（不含请求体）。
**约束**：所有劫持 `try/catch` 兜底零副作用；录制结束即卸载；不触碰任何密钥；探针能力对生产构建（无 sourcemap）自动降级为「组件名+DOM 定位器」两档（能力声明区分 dev/prod）。

### 5.5 L5 Side Panel —— 工作台

**职责**：`chrome.sidePanel`（Chrome 114+）。录制启动器（3 个高频开关）、4 步流水线进度、双视图（结构化事项卡片 / 自由图文文档画布）、全键盘审核（`J/K/Enter/X/E/Space`）、多轮多模态对话（流式、Tool Calling：`update_issue`/`merge_issues`/`request_extra_frame` 等）、历史会话、导出（zip/md/html）、模型配置中心 UI。
**约束**：不做媒体采集（经 offscreen）；密钥仅在设置页出现；切标签页不关闭。

### 5.6 L6 存储

三层：IndexedDB（`idb` 封装；分片 Blob/关键帧/转写/事件/事项/对话；配额监控与保留策略默认 7 天）；`chrome.storage.local`（设置 + ModelProfile，密钥部分；受 MV3 CSP 约束无 eval）；`chrome.storage.session`（状态机快照）。
**约束**：原始音视频 Blob **永不进 chrome.storage**（配额小）；密钥存 ModelProfile 仅 Background/Side Panel 设置页可见。

### 5.7 消息协议（runtime message bus）

统一信封（所有跨上下文消息，zod 校验）：

```ts
type Envelope<TPayload, TResp = unknown> = {
  v: 1;                    // 协议版本
  channel: 'wl/media' | 'wl/capsule' | 'wl/probe' | 'wl/panel' | 'session/*';
  type: string;            // 通道内命令名，如 'start-recording'
  payload: TPayload;
  requestId: string;       // UUID，响应用
  ts: number;              // 发送时刻 epoch ms
};
```

| 通道 | 方向 | 主要命令（非穷举） | 说明 |
|---|---|---|---|
| `wl/media` | SW ⇄ offscreen | `start-tab-capture` / `start-display-capture` / `pause` / `resume` / `stop` / `cancel` / `audio-level`（offscreen→SW，20Hz） / `chunk-saved` / `keyframe-extracted` | 录制引擎控制与回执 |
| `wl/capsule` | offscreen/SW ⇄ content | `set-state`（呼吸灯/计时/暂停态视觉） / `show-caption` / `start-pen` / `ripple` | 胶囊状态广播 |
| `wl/probe` | content ⇄ MAIN probe |（见下）`attach` / `detach` / `snapshot` | 经 `window.postMessage` 中继 |
| `wl/panel` | panel/offscreen ⇄ SW | `session-open` / `get-status` / `ai-stream`（流式 token 转发；offscreen 本地转写亦经此代理） / `export` / `settings/*` / `model/*` | 工作台与总控（offscreen 仅作为 ASR/流量的代理客户端，不承载业务命令） |
| `session/*` | 各层 → SW → 落库 | `events-batch` / `transcript-segment` / `issue-updated` | 高频数据流（batched） |

**纪律**：
- 所有消息 **先 zod 校验再处理**，未通过即丢弃并记 `protocol-violation` 日志（防宿主页面伪造 `window.postMessage` 冒充探针）。
- 高频流（事件、音频电平）必须 batch（如 250ms 窗口），防 SW 事件风暴触发回收-重启循环。
- 流式 AI 响应：Background 与 offscreen/panel 间用长连 `Port`（`runtime.connect`）分帧转发，避免每 token 一次消息。
- MAIN world 探针与 ISOLATED content 之间走 `window.postMessage`。信封使用每个录制文档独立的 nonce、同 window/同源检查与 zod 校验。页面能够观察同 world 消息，因此探针记录视为页面观测数据。录制控制、截图和落库由扩展上下文按会话所属标签页校验。

### 5.8 录制数据流（两种模式）

**tab 模式**（默认）：用户点工具栏/Side Panel「开始」（用户手势）→ SW `getMediaStreamId({targetTabId})` → 建 offscreen（`USER_MEDIA`）→ offscreen 兑换 tab 流（音+视频）→ tab 音频接 `destination`（用户照常听声）+ 麦克风流 → `MediaStreamAudioDestinationNode` 混合流 + 独立人声轨 → `MediaRecorder`（混合流, timeslice 5s）→ IndexedDB。同时 content script 注入胶囊+事件采集，MAIN probe 附着。

**screen 模式**：Background 建立会话。Windows 直接打开 `capture-picker.html`，用户在可见页点击后使用 `getDisplayMedia({ video: { frameRate: 15, displaySurface: 'window' }, audio: true })` 打开 Chromium 选择器。该偏好优先呈现应用窗口，用户也可选择整个屏幕。其他环境先尝试 Offscreen 的 `DISPLAY_MEDIA` 路径，浏览器报告上下文受限时切至同一选窗页。关闭选择器或拒绝授权会结束当次准备。

选窗页只领取与当前浏览器标签页和会话匹配的可信票据。MediaStream 与同一文档内的录制引擎共享生命周期，5 秒分片直接写 IndexedDB。切至其他应用时保持选窗页打开，浏览器结束共享时引擎冲刷末尾分片，关闭选窗页时状态机保留已写入的分片。该模式依赖时间戳、场景差分和打点，采集范围限于屏幕媒体。

### 5.9 交付物双视图与模板协议

双视图共享同一份会话数据模型（见上游规格 §5.1 契约）：① 结构化清单（卡片审核流）；② 自由图文文档画布（块级：段落/标题/图片/代码块/步骤）。输出模板（OutputPreset）= 用户可编辑的 System Prompt 片段 + zod 输出 schema 选择（清单型 `WalkthroughIssue[]` / 文档型 `DocumentDraft`）。首发内置「录屏走查」预设；SOP/测试规格/竞评等由用户口述或多轮对话生成，不硬编码场景分支。

---

## 6. 录制子系统（详细设计要点）

（按上游规格 §4.1/§8：麦克风授权引导、混音三路、分片防 OOM、SW 休眠恢复、跨导航录制、chrome:// 等受保护页面自动引导切桌面模式——细节见上游规格，此处为 RFC 级摘要，Stage 2 实施计划再展开。）

## 7. 探针子系统（详细设计要点）

（按上游规格 §5 与 §8.1：React 19 `_debugStack`+SourceMap、Vue 3 `__vueParentComponent`、生产降级、异常劫持只读透传、探针能力两档声明——Stage 3 实施计划再展开。）

---

## 8. BYOK 自定义模型配置中心

### 8.1 ModelProfile（数据模型）

```ts
type ModelProfile = {
  id: string; profileName: string;
  protocol: 'openai_compatible' | 'google_gemini' | 'openai_native' | 'xai_grok';
  baseUrl: string; apiKey?: string; modelId: string;
  thinkingDepth?: 'default' | 'off' | 'low' | 'medium' | 'high';
  customHeaders?: Record<string,string>;
  extraBody?: Record<string,unknown>;
  capabilities: ModelCapabilityProfile;        // 见 §9.1
};
```

内置预设：智谱 GLM（`https://open.bigmodel.cn/api/paas/v4`，glm-4.6v / 5v 系）、Gemini、OpenAI/Codex、xAI Grok、DeepSeek、Ollama（`http://localhost:11434/v1`，Key 可空）。

设置页统一显示 `Default / Off / Low / Medium / High` 并按连接保存。Background 将已适配的档位映射到原生字段，`Default` 使用服务默认思考深度。旧连接没有此字段时继续使用已经保存的请求参数。未适配的端点保留高级请求参数，设置页说明实际行为。

- GLM-5.4 官方档位使用 `low / high / max`。未适配端点统一使用 `Off` 档：不附加思考扩展参数，保持该端点已接受的请求形式。 [智谱思考参数](https://docs.z.ai/guides/capabilities/thinking)
- Gemini 3.8 Flash 使用 `generationConfig.thinkingConfig.thinkingLevel`。 [Gemini 思考配置](https://ai.google.dev/gemini-api/docs/thinking)
- GPT-5.4 的 Chat Completions 在启用推理时走工作台直接整理路径，省略与该档位冲突的采样参数。 [OpenAI Chat Completions 兼容说明](https://developers.openai.com/api/docs/guides/migrate-to-responses)

### 8.2 动态域名授权（MV3 最小权限）

- manifest `optional_host_permissions: ["https://*/*", "http://localhost/*"]` + `http://127.0.0.1/*`。
- 用户新增/编辑 ModelProfile 保存时，在 Side Panel（用户手势上下文）调 `chrome.permissions.request({ origins: [originPattern] })` 申请**仅该 baseUrl origin** 的 host 权限；拒绝则该 Profile 标记 `blocked: permission-denied`，UI 明示。
- 复用文件上传（Gemini Files API）同样需要对应 upload origin 授权。

### 8.3 Background 代理（CORS 绕过与密钥隔离）

- 所有模型 HTTP 请求**只**在 Background SW 发起（扩展页对第三方 origin 的 CORS 通常被拒；SW 无 CORS 限制，且密钥永不进入页面上下文）。
- 请求流：Side Panel/offscreen ⇄（`wl/panel` 通道 Port）⇄ Background：组请求（注入 `Authorization` 等）→ fetch → 流式分帧回传。
- **密钥纪律**：API Key 只存 `chrome.storage.local` 的 ModelProfile；仅 Background 读到内存发起请求；Panel 设置页显示为掩码（`sk-***`），content script / MAIN world / 被走查页面**永不可见**。
- API Key 不得发给用户配置 origin 之外的任何端点（含扩展自己的任何服务——本扩展无服务端）。

---

## 9. 四级异构模态自适应路由引擎

### 9.1 能力探测与 ModelCapabilityProfile

```ts
type ModelCapabilityProfile = {
  supportsNativeVideo: 'none' | 'gemini_files_api' | 'public_video_url';
  supportsMixedVideoAndImage: boolean;
  maxImagesPerTurn: number;            // 0 = 不支持图
  supportsNativeAudio: boolean;
  supportsStructuredOutput: 'json_schema' | 'json_object' | 'prompt_fallback';
  supportsToolCalling: boolean;
};
```

能力来源：内置预设初值（依据 §3.4 核验表）+ 连通性测试实测修正 + 用户手动覆写。**路由是数据驱动**，模型换代只改数据不改代码。

### 9.2 路由决策（决策表）

| 条件（按序评估，首中即路由） | 去处 |
|---|---|
| ① Profile `supportsNativeVideo = 'gemini_files_api'` 且 会话时长/体积在 Files API 限额内 且 用户开启「原生视频优先」 | **Tier 1a**：Gemini Files API 直传 |
| ② `supportsNativeVideo = 'public_video_url'`（GLM 系）**且** 存在可用的公网 URL 通道（见 9.3）且 体积 ≤200MB 且 用户开启「原生视频优先」 | **Tier 1b**：GLM `video_url` 直传 |
| ③ `maxImagesPerTurn >= 8` 且 关键帧总数 ≤ 限 | **Tier 2**：关键帧图集+时间对齐剧本（默认黄金方案） |
| ④ `1 <= maxImagesPerTurn <= 7` 或 图数超限 | **Tier 3**：拼图故事板（Contact Sheet，2×2/3×2 网格，本地 canvas 拼接，单图带编号+时间戳） |
| ⑤ `maxImagesPerTurn = 0` 或 探测失败 | **Tier 4**：纯文本剧本兜底 |
| ⑥ 任意 Tier 执行失败（413/415/超时） | **按 Profile 型号单向降级**：gemini 型 `1a→2→3→4`；GLM/URL 型 `1b→2→3→4`；其余 `2→3→4`。**降级永不跨 Provider**（一个 ModelProfile 只对应一个端点与一组密钥，见 §8）；每次降级提示用户原因 |

### 9.3 Tier 1 互斥隔离与体积降级（核心安全阀）

依据核验事实（§3.4）：**GLM 视频仅公网 URL、单视频 ≤200MB、MP4/MKV/MOV；且智谱明确「不支持同时理解文件、视频和图像」**——请求体严禁混发 `image_url` 与视频。

- **Tier 1a（Gemini Files API）**：总请求 <20MB 可 inline；更大走 Files API（约 2GB/文件量级）。Files 上传由 Background 代理（§8.3），需 upload origin 授权。多轮对话复用 `fileUri`。
- **Tier 1b（GLM video_url）**：浏览器端录屏文件**没有公网 URL**（IndexedDB Blob）。因此 Tier 1b 仅在存在「用户提供的转存通道」时可用：默认关闭，UI 显式说明「GLM 原生视频需要公网可访问的视频 URL（如你的对象存储/中转服务）；没有则自动用 Tier 2」。**严禁**为绕过此限制把用户录屏自动上传到任何第三方托管（隐私红线）。
- **体积/时长降级**：录屏 >3 分钟或 WebM 体积超阈值（如 >20MB 走 Files、>200MB GLM 拒收）→ 自动降级 Tier 2 并提示。WebM→MP4 转码（GLM 格式兼容性）涉及音频重编解码，列为 Stage 5 的可选增强（`WebCodecs` 管线），不阻塞主链路。
- Tier 1 会话中，事项的截图**不由模型请求返回**，由本地按事件时间戳反查本地关键帧并挂载（本地渲染红圈/编号标注）。

### 9.4 Tier 2/3/4 细节

- **Tier 2（默认）**：时间对齐剧本（`[00:12] 语音:` / `[00:13] 点击: getByRole(...)` / `[00:14] 网络错误: POST /api → 500` + 源码线索）+ 编号关键帧图集（红圈/边框/时间戳徽章，长边 ≤1280px、WebP 82%）。支持 `request_extra_frame(timestampMs)` 工具按需补抽帧。
- **Tier 3**：Offscreen Canvas 拼图（每 4–6 帧 2×2/3×2 网格 + 标题栏），图数压缩到 ≤7；本地仍绑定单张原图。
- **Tier 4**：纯文本高信息密度剧本（转写+DOM 语义摘要+报错栈+源码路径）；本地按时间戳挂回截图——纯文本模型也能产出带图清单。

### 9.5 成本护栏

默认策略「最省 Token」：除非用户显式开「原生视频优先」，永远 Tier 2 起。Tier 1 每次发起前显示预估体积/时长与目标端点，二次确认（防大文件意外上传）。转写失败绝不删原始音视频（IndexedDB 保底）。

---

## 10. Side Panel 工作台（详细设计要点）

录制结束手势在可用时打开 Side Panel。Background 按 Chrome 真实窗口标识保存待交接会话，分片写完且 IndexedDB 会话已就绪后，受信侧栏可按所属窗口领取一次。用户可在历史会话重新打开已完成录制。

工作台沿用同一个 `wl/workbench-stream` Port 完成语音转写、关键帧提取、探针证据对齐和多模态生成。用户在高级区编辑的转写设置作用于本次请求。停止或断线取消对应 Offscreen 或模型任务，并约束派生产物事务。会话原始分片继续保留，模型撤销仅反转该请求实际改动过的记录。结果由事项、图文文档、多轮对话和时间轴四个视图读取。

**多轮 Agent 编排（2026-12-03 重构）**：支持工具调用的模型不再被要求一次性输出 `ModelOutputSchema` JSON，而是通过 `@earendil-works/pi-agent-core` 的 `Agent` 多轮循环逐条调用原子工具写入请求级 `records`（`create_item` / `create_document` / `append_document_section` / `update_*` / `merge_items` / `delete_item` / `get_session_telemetry` / `request_extra_frame`），最终轮用自然语言汇报、**不解析 JSON**；写类工具完成后经 `records_changed` 实时推送计数，最终仍由 `commitWorkbenchRecords` 单事务落库。`Agent` 的必填 `streamFn` 由 `src/ai/piModelAdapter.ts` 以既有 Background `modelProxy` 适配——所有 HTTP 仍只在 SW 发起，密钥不进 UI，pi 的重型 provider SDK 永不被调用、不进 bundle（`verify-build.mjs` 断言）。`request_extra_frame` 返回的帧作为 `ImageContent` 直接进入下一轮，并在系统消息的 `[IMG_EXTRA]` 索引中登记以便 `create_item` 引用，受 `maxImagesPerTurn` 约束。生命周期：`agent.abort()` 随时停止且不落库；`steer` 命令运行中插话；每轮 `prompt()` 前打快照以支持一键撤销本轮全部改动；会话级 `AgentMessage[]` 持久化到 IndexedDB v4 `agentTranscripts`，刷新或重开侧栏可恢复完整工具调用记录。仅 `supportsToolCalling === false` 的模型保留降级分支：文档模式流式直出 Markdown，清单模式使用平衡括号提取器 `parseChecklistFallback`（绝不误报「没有可用内容」）。端点拒绝 `tools` 字段时自动降级到非工具路径**一次**。

## 11. 存储设计（详细设计要点）

（按上游规格 §4 L6 与 §8.5：idb 封装、分片写、配额监控、保留 7 天、清空入口、密钥隔离——Stage 1/2 展开。）

**DB v4（2026-12-03）**：新增 `agentTranscripts` store（keyPath `sessionId`，每会话一条）持久化 pi `AgentMessage[]` 对话记录（含工具调用块，纯 JSON、不含 Blob），供侧栏刷新/重开时恢复完整 Agent 对话流；v3→v4 为只新增 store 的加法迁移，不删旧数据。`saveAgentTranscript` 只校验每条消息的 `role`/`timestamp` 信封并 `.passthrough()` 其余键，避免剥离 `content`/`toolCall`。

---

## 12. 风险登记册（Top 风险与缓解）

| # | 风险 | 等级 | 事实依据 | 缓解策略 |
|---|---|---|---|---|
| R1 | SW 生命周期导致录制中断 | 高 | SW 30s idle / 5min 单事件上限（§3.3） | 状态持久化 `storage.session` + 重活全下沉 offscreen + 消息驱动恢复（§5.1） |
| R2 | GLM 原生视频仅公网 URL，浏览器端无 URL 可用 | 高 | §3.4 核验：不支持 Base64、≤200MB | Tier 1b 默认关闭，显式用户通道才启用，无通道自动 Tier 2（§9.3）；绝不自动上传第三方托管 |
| R3 | 模型能力漂移（新增/下线模态） | 高 | 各家 API 快速演进 | ModelCapabilityProfile 数据化 + 用户覆写（§9.1），路由零硬编码 |
| R4 | 生产构建无 sourcemap/_debugStack，源码定位失效 | 中 | React 生产包剥离调试字段 | 能力两档声明（dev/prod），prod 降级组件名+DOM 定位器；防幻觉约束（filePath 为空时 reason 标"推测"） |
| R5 | `<all_urls>` 探针注入引发商店/用户信任摩擦 | 中 | MV3 宽 host 权限审查 | 录制会话期才 `permissions.request` 单 origin 动态注入（activeTab 式体验），隐私政策明示 |
| R6 | WebGPU 不可用（旧机型/驱动黑名单） | 中 | transformers.js WebGPU 分支需硬件支持 | WASM 兜底 + 云端 ASR 双轨（§4 取舍表） |
| R7 | IndexedDB 配额被大录屏撑爆 | 中 | 浏览器配额有限 | 5s 分片+配额监控+保留策略（7 天）+一键清空（§5.6） |
| R8 | 宿主页面伪造探针消息（window.postMessage 冒充） | 中 | MAIN world 与页面同环境 | 信封 nonce + 来源校验 + zod 校验（§5.7） |
| R9 | jszip 双许可误用 | 低 | §3.2 MIT/GPL 双许可 | MIT 分支声明 + license:check 白名单（AGENTS.md 红线） |
| R10 | Tailwind rem 缩放陷阱（宿主 font-size 破坏胶囊） | 低 | 上游规格 §8.3 | Shadow DOM + px 锁死（§5.3） |
| R11 | 长会话上下文退化（多 Stage 实施） | 中 | 上游规格 §7 纪律 | 每 Stage 新会话 + AGENTS.md 锚点 + RFC 作为稳定上下文 |
| R12 | 白屏/内网无网环境下整体不可用 | 中 | 插件依赖外网模型 | Tier 4 纯文本兜底 + 本地 Ollama Profile + 本地 Whisper 双轨保转写 |
| R13 | offscreen 麦克风授权盲区 | 中 | Chrome 不允许隐藏文档弹权限窗 | 首次授权在 Side Panel 可见上下文完成（§5.2） |
| R14 | 视频 WebM 与 GLM MP4/MKV/MOV 格式不兼容 | 低 | §3.4 | Tier 1b 仅显式通道；格式转换列 Stage 5 可选增强（§9.3） |
| R15 | 频繁 SW 回收-重启打断流式 AI 转发 | 中 | SW 生命周期 + 流式长连接 | Port 长连分帧转发 + 事件驱动保活（`chrome.runtime` 消息/API 调用重置 30s 计时）；**不依赖 fetch 保活**（fetch 响应 >30s 未到达本身即 SW 终止风险，§3.3）；断线重连协议 |
| R16 | Offscreen 独立窗口选择可能等待未决 | 中 | Windows 上从 Offscreen 选择独立应用窗口曾持续停在准备阶段。 | Windows 通过可见选窗页取得用户手势并就地录制。其他环境支持在上下文错误时切入同一路径。 |

---

## 13. Stage 划分建议（与上游规格 §7 对齐）

| Stage | 范围 | 关键交付 | 依赖 |
|---|---|---|---|
| **Stage 0（本文档）** | 开源核验 + 架构 RFC + AGENTS.md | §3 事实基座、§5-§9 架构、AGENTS.md | — |
| Stage 1 | WXT 脚手架 + zod 契约 + 质量门禁 | `pnpm dev/build` 可加载 MV3；schema.ts；db.ts；门禁绿 | Stage 0 |
| Stage 2 | 录制核心引擎（offscreen 双模式） | tab/screen 录制、混音、分片落盘、SW 休眠恢复 | Stage 1 |
| Stage 3 | 悬浮 UI + 事件采集 + 源码探针 | Shadow DOM 胶囊全功能、React/Vue 定位、异常/网络探针 | Stage 2 |
| Stage 4 | ASR 双轨 + 关键帧抽取标注 + 脱敏 | 转写带时间戳、Canvas 标注帧、故事板、脱敏模块 | Stage 2/3 |
| Stage 5 | 多模态 AI 引擎 + Side Panel 工作台 | BYOK 配置中心、四级路由、多轮对话、键盘审核 | Stage 3、4 |
| Stage 6 | 导出协议 + 端到端回归 + 发布 | 4 形态导出、真实走查回归 | Stage 5 |

每个 Stage 遵循 `brainstorming（如需）→ writing-plans → TDD → 验收 → review`；Stage 1 启动前应把本 RFC 与 AGENTS.md 作为会话核心上下文锚点。

---

## 附录 B：与上游规格的差异与对齐说明

| 主题 | 上游规格（spec） | 本 RFC（核验后） | 裁定 |
|---|---|---|---|
| finder 包名 | `antonmedv/finder` | npm 实际发布为 scoped **`@medv/finder`**（4.0.2） | 以 RFC 为准：依赖用 `@medv/finder` |
| Tier 2/3 图片阈值 | Tier 2 要求 `maxImagesPerTurn > 4` | Tier 2 要求 `>= 8`、Tier 3 覆盖 1–7 | 以 RFC 为准：给多图上限 5–7 的视觉模型留出「直接多图」与「拼图」之间的缓冲带，减少不必要的拼图降质 |
| 降级链 | 未明确 | **按 Profile 型号单向降级，永不跨 Provider**（gemini 型 1a→2→3→4；GLM 型 1b→2→3→4） | 以 RFC 为准（单 Profile = 单端点/单密钥，跨 Provider 降级违背 §8 密钥隔离） |
| screen 模式取流点 | 「Side Panel 调 getDisplayMedia 后流转交 offscreen」 | 取流和录制在同一文档，Windows 使用可信独立选窗页。 | 以 RFC 为准（§5.8、R16） |
| 事项实体命名 | §5.1 `WalkthroughIssue`（category 固定枚举） | Stage 1 schema 落地为 **`StructuredItem`**（kind 自由 string：bug/action/step/insight/note/任意）——底层通用、不绑定单一业务场景 | 以 RFC 为准（用户 Stage 1 指令 §3 通用化裁定） |
| 意图预设命名 | §5.1 `intentPreset` 枚举 | Stage 1 落地为 **`outputTemplateId`**（指向可插拔 OutputTemplatePreset 注册表） | 以 RFC 为准（同上） |
| 内置预设 id 形态 | 未定义 | slug（`builtin:glm-4.6v` 等，跨版本稳定引用）；用户自建项用 UUID | 以 RFC 为准（Stage 1 Ruling，ledger 记录） |
| license 白名单扩权 | 未定义 | 程序化放行 **BlueOak-1.0.0**（MIT 等价宽松许可）与 **MPL-2.0**（仅限构建工具链传递依赖，不进扩展运行时 bundle；文件级弱传染非 GPL 系；如进入 bundle 须重新裁定） | 以 RFC 为准（Stage 1 Ruling，同步 AGENTS.md §7） |
| license 白名单扩权（0BSD / Unlicense） | 未定义 | 2026-12-03 放行 **0BSD** 与 **Unlicense**：仅由 `pi-ai` 懒加载 provider SDK 传递引入（`tslib`、`fast-sha256`），源头 LICENSE 已核验为公有领域/BSD 系，零 copyleft，不进扩展 bundle。`pnpm license:check` 现覆盖 250 个运行时依赖全部过白名单 | 以 RFC 为准（Stage 5 Agent 重构 Ruling，同步 AGENTS.md §7） |
| 多模态接入（修订） | Vercel AI SDK | **未引入** Vercel AI SDK；Stage 5 以手写 fetch transport 实现。2026-12-03 起多轮 Agent 编排改用 `@earendil-works/pi-agent-core@1.7.0`（MIT）的 `Agent` 类，HTTP 仍只由 Background `modelProxy` 发起（`streamFn` 适配，密钥不进 UI） | 以 RFC 为准（2026-12-03 核验，§3.1） |
| license 审计范围 | 未定义 | **只审 `--prod` 运行时依赖树**：传染载体是打进 bundle 的代码，构建工具链许可（含 CC-BY-4.0 数据包）不构成运行时义务；脚本 fail-closed | 以 RFC 为准（Stage 1 Ruling） |
| 事项字段名（3 处） | `sourceTranscript` / `reproSteps` / `keyframeIds` | `sourceQuote` / `steps` / `screenshotIds`（用户 Stage 1 指令 §3 逐字实现，通用化命名） | 以 RFC 为准 |
| 会话终态（Stage 2） | 未定义 | status/状态机增 **`'cancelled'`** 终态（取消是用户显式动作，与 failed 区分）；ready/failed 允许补一次 CANCEL 清理残留 | 以 RFC 为准（Stage 2 Ruling） |
| DB v2（Stage 2） | mediaChunks 主键 `['sessionId','seq']` | **`['sessionId','track','seq']`**（track: 'av'/'mic' 双轨：混合音视频轨 + 独立纯麦克风轨供 ASR）；v1→v2 开发期迁移删旧 store（无存量数据） | 以 RFC 为准（Stage 2 Ruling） |
| DB v4（2026-12-03） | 未定义 | 新增 `agentTranscripts` store（keyPath `sessionId`）持久化 pi Agent 对话记录；v3→v4 只新增 store、不删旧数据 | 以 RFC 为准（Stage 5 Agent 重构 Ruling） |
| 工作台输出契约（2026-12-03） | 模型一次性输出 `ModelOutputSchema` JSON | 工具模型经 pi `Agent` 多轮调用原子工具写入、最终轮自然语言不解析 JSON；仅非工具模型保留降级分支（Markdown 直出 / 平衡括号提取）；「补充整理要求」输入框移除，统一为 Agent 对话框 + 素材就绪状态条 | 以 RFC 为准（2026-12-03 用户指令 §1–§2） |
| 模式 B 主路径 | Stage 2 使用在 Offscreen 内取流。 | 2026-12-02 核验 Windows 可见选窗页、独立应用窗口回放与同一录制补帧。 | 以 RFC §5.8 为准。 |
| wl/panel 命令（Stage 2） | §5.7 表未列 | 增 `start-session` / `pause` / `resume` / `finish` / `cancel` / `get-status` / `mic-permission-result`（M15 信封纪律兑现：入站全部 parseEnvelope） | 以 RFC 为准（Stage 2 Ruling） |
| GLM video_url 直传 | 描述为 Tier 1 可用路径 | 核验：仅公网 URL、≤200MB、MP4/MKV/MOV、不支持与图像混发 | 以 RFC 为准：Tier 1b 默认关，显式通道才启用（隐私红线） |
| Gemini Files API 限额 | "2GB/20GB" | 官方现行文档：inline <20MB，Files API 约 2GB/文件量级 | 以 RFC 为准（数值随官方漂移，路由按能力数据化） |
| React 探针 | 列 react-grab、bippy、show-component、LocatorJS 等多参考 | 核验聚焦：show-component v2.3.0（含 Chrome 扩展参考）为 React 19 路径主参考；vue-dom-hints 已归档 | 以 RFC 为准：探针自研，思路参考不复制 |
| ASR | 云端+本地双轨 | 一致 | 对齐 |
| Six-layer 架构、消息协议、双视图、四级路由命名 | §4/§5.3 | §5/§9 完全对齐并细化 | 对齐 |

---

## 附录 A：核验证据链接（全部第一手，核验于 2026-11-26）

**npm registry（`latest` dist-tag，含 license 字段）**

| 包 | registry 链接 |
|---|---|
| wxt | https://registry.npmjs.org/wxt/latest |
| react / react-dom | https://registry.npmjs.org/react/latest · https://registry.npmjs.org/react-dom/latest |
| ai | https://registry.npmjs.org/ai/latest |
| @ai-sdk/google | https://registry.npmjs.org/@ai-sdk/google/latest |
| @ai-sdk/openai | https://registry.npmjs.org/@ai-sdk/openai/latest |
| @ai-sdk/xai | https://registry.npmjs.org/@ai-sdk/xai/latest |
| @ai-sdk/openai-compatible | https://registry.npmjs.org/@ai-sdk/openai-compatible/latest |
| @ai-sdk/react | https://registry.npmjs.org/@ai-sdk/react/latest |
| @huggingface/transformers | https://registry.npmjs.org/@huggingface/transformers/latest |
| idb | https://registry.npmjs.org/idb/latest |
| jszip | https://registry.npmjs.org/jszip/latest |
| zod | https://registry.npmjs.org/zod/latest |
| lucide-react | https://registry.npmjs.org/lucide-react/latest |
| tailwindcss / @tailwindcss/vite | https://registry.npmjs.org/tailwindcss/latest · https://registry.npmjs.org/@tailwindcss/vite/latest |
| @medv/finder | https://registry.npmjs.org/@medv/finder/latest |

**GitHub API（仓库/license/release 元数据）**

- blurt: https://api.github.com/repos/AGIHunt/blurt（MIT；main 活跃）
- screenity: https://api.github.com/repos/alyssaxuu/screenity（**GPL-3.0**）
- show-component: https://api.github.com/repos/sidorares/show-component · https://api.github.com/repos/sidorares/show-component/releases/latest（v2.3.0，2026-02-25）
- react-grab: https://api.github.com/repos/aidenybai/react-grab · https://api.github.com/repos/aidenybai/react-grab/releases/latest（@react-grab/cli 0.2.0，2026-08-16）
- vue-dom-hints: https://api.github.com/repos/privatenumber/vue-dom-hints（**archived**；v1.3.0，2023-02-20）
- finder: https://api.github.com/repos/antonmedv/finder

**官方文档**

- Chrome 屏幕捕获指南（tabCapture×offscreen、getDisplayMedia×offscreen）：https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture
- chrome.offscreen：https://developer.chrome.com/docs/extensions/reference/api/offscreen · chrome.sidePanel：https://developer.chrome.com/docs/extensions/reference/api/sidePanel · chrome.permissions：https://developer.chrome.com/docs/extensions/reference/api/permissions
- SW 生命周期（30s/5min、事件与 API 重置计时、116+ WebSocket）：https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- Gemini 视频（Files API、20MB inline 限额）：https://ai.google.dev/gemini-api/docs/video-understanding
- 智谱 GLM 视觉模型：GLM-5.3-Flash（多模态输入模态、image_url）https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash · GLM-4.6V（video_url 公网 URL 约束）https://docs.bigmodel.cn/cn/guide/models/vlm/glm-4.6v · GLM-4.5V（图/视频/文件互斥）https://docs.bigmodel.cn/cn/guide/models/vlm/glm-4.5v
- xAI 图像理解（≤20MiB、jpg/png、无图数上限、无视频输入）：https://docs.x.ai/developers/model-capabilities/images/understanding
- DeepSeek 多模态实验模型公告：https://api-docs.deepseek.com/news/news260821
- transformers.js（WebGPU/WASM、Whisper）：https://huggingface.co/docs/transformers.js

> 版本会漂移。**任何后续 Stage 在写入 lockfile 前应重新拉取 npm `latest`/具体 tag 复核一次**，并在 PR 描述附核验结果；本表以核验日为时间戳。




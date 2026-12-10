<div align="center">

# 🔍 Walkthrough Lens

**录屏走查 → 带标注截图与复现步骤的 AI 工作清单**

*Record, narrate, and turn walkthroughs into annotated, reproducible step-by-step reports.*

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/q2805187159/Walkthrough-Lens/actions/workflows/ci.yml/badge.svg)](https://github.com/q2805187159/Walkthrough-Lens/actions/workflows/ci.yml)
[![Chrome](https://img.shields.io/badge/Chrome-116%2B-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tests](https://img.shields.io/badge/Tests-Vitest%20%2B%20Playwright-6E9F18?logo=vitest&logoColor=white)](#-开发)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#-参与贡献)

**简体中文** | [English](README.en.md)

一边录屏、一边口述，Walkthrough Lens 把这次走查自动整理成一份带标注截图、复现步骤和疑似代码位置的事项清单——纯浏览器扩展，无服务端，模型 Key 由你自己持有（BYOK）。

</div>

---

## ✨ 它解决什么问题

给产品提 bug、做功能验收、写操作 SOP、整理竞品体验报告……你总免不了「录一遍屏，再花一小时写文档」。Walkthrough Lens 把这两步合成一步：

```
 🎙️ 录屏 + 口述          🤖 AI 整理              📋 交付
┌──────────────┐   ┌───────────────────┐   ┌──────────────────┐
│ 悬浮胶囊 · 打点 │ → │ 转写 + 关键帧 + 页面线索 │ → │ Markdown / ZIP / HTML │
│ 快捷键极速操作  │   │ 多模态智能路由          │   │ 带标注截图 · 复现步骤   │
└──────────────┘   └───────────────────┘   └──────────────────┘
```

**30 秒真机演示**（真实录制链路：popup 发起 → 悬浮胶囊打点 → 自动处理 → 工作台报告）：

![Walkthrough Lens 真机演示：录制走查并整理为带截图的报告](docs/media/demo-recording.gif)

## 🌟 核心特性

- **🎥 悬浮胶囊 + 键盘极速流**——录屏时不离开当前页面：悬浮胶囊控制开始/暂停/标记，全局快捷键 `Alt+Shift+R / P / M` 随手打点。
- **🗣️ 边录边说，自动转写**——口述即素材：云端 ASR（OpenAI Whisper、Groq、智谱 GLM-ASR、Gemini Audio，词级时间戳）与**本地 WebGPU Whisper**（`@huggingface/transformers`，离线可用）双轨可切。
- **🧠 四级多模态智能路由**——按模型能力自动选择：原生视频直传 → 关键帧组图 → 音频转写文本 → 纯文本兜底，同一份录屏在任何模型上都能出结果。
- **🤖 Agent 多轮工作台**——多轮对话持续精修输出；真实 Token 计量、上下文自动压缩、断点恢复与上游容错重试，长任务不掉链。
- **🔬 只读页面探针**——React/Vue 组件树定位、控制台异常与网络事件采集，事项清单里的代码位置区分「探针实测」与「AI 推理」，可复核不瞎猜。
- **🛡️ 隐私内建**——密钥只存本地；AI 请求一律经 Background 直连你配置的端点；导出前自动扫描明文密码、Bearer Token、JWT 与 API Key；扩展无任何服务端、无遥测。
- **📦 三通道交付**——复制 Markdown、下载交付 ZIP（`REPORT.md` + `data.json` + `screenshots/`）、单文件离线 HTML；输出模板支持 JSON 导入导出与自定义编辑。
- **🔌 BYOK 十大官方预设**——智谱 GLM、Gemini、OpenAI、xAI Grok、DeepSeek、通义千问、硅基流动、OpenRouter、本地 Ollama 一键填充，任意 OpenAI 兼容端点即填即用。

## 🏗️ 架构一览

Chromium MV3 六层上下文协作，所有 AI 请求经 Service Worker 代理，内容脚本永不接触密钥：

```mermaid
flowchart TB
    subgraph Page["网页 / 桌面应用"]
        L3["L3 悬浮胶囊<br/>capsule.content · 事件采集"]
        L4["L4 只读探针<br/>probe.content · MAIN world"]
    end
    subgraph Extension["Walkthrough Lens 扩展"]
        L1["L1 Background SW<br/>状态机总控 · BYOK 代理"]
        L2["L2 Offscreen 文档<br/>MediaRecorder · ASR 引擎"]
        L5["L5 Side Panel 工作台<br/>Agent 多轮 · 审核导出"]
        L6[("L6 IndexedDB<br/>分片 · 关键帧 · 会话")]
    end
    User(["用户口述 + 操作"]) --> L3
    L3 --> L1
    L1 --> L2
    L2 --> L6
    L4 -.只读采集.-> Page
    L4 --> L1
    L1 -- "转写文本 / 关键帧 / 视频（按 Tier 路由）" --> AI(["你配置的模型端点"])
    L6 --> L5
    AI --> L5
    L5 --> Out(["Markdown · ZIP · HTML"])
```

- **密钥隔离**：Key 仅存于扩展本地配置，L1 代理转发，L3/L4 内容脚本零接触。
- **最小权限**：不预授权任何站点；保存端点 URL 时按 Origin 动态申请 `chrome.permissions`。
- **崩溃韧性**：媒体分片 `timeslice=5000ms` 即时落盘 IndexedDB，Service Worker 被回收后可冷启动恢复会话。

## 🚀 快速开始

### 环境要求

| 依赖 | 版本 |
|---|---|
| Chrome / Edge（Chromium） | ≥ 116（tabCapture × offscreen；Side Panel 需 114+） |
| Node.js（仅构建需要） | ≥ 22 |
| pnpm | ≥ 9 |

### 构建与安装

```bash
pnpm install
pnpm build     # 产出 .output/chrome-mv3
pnpm zip       # 可选：产出 .output/walkthrough-lens-<版本>-chrome.zip
```

1. 打开 `chrome://extensions`，开启右上角「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `.output/chrome-mv3` 目录（或把 ZIP 解压后选择含 `manifest.json` 的目录）。
3. 点击工具栏中的 Walkthrough Lens 图标，选择录制模式，或「打开 Side Panel」进入工作台。

> 详细安装指引见 [Chrome 官方文档](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)。

### 三分钟上手

1. **配置模型**：扩展详情页 →「扩展程序选项」进入设置页（Side Panel 处理区也有入口）。
2. **选预设、填 Key**：在「快速使用预设」选择模型服务商，填入你的 API Key，点「保存连接」后可「测试连通性」，或用「拉取模型列表」核对模型 ID。
3. **开始走查**：在目标页面呼出胶囊开始录制，边操作边口述，重要节点按 `Alt+Shift+M` 打点。
4. **AI 整理**：回到 Side Panel 的「Agent 对话」区，点「一键生成精美报告」（也可直接在聊天框描述整理意图）；需要更换语音转写时，在素材区点「重新转写」。
5. **审核导出**：用键盘快捷键逐条确认/编辑事项，然后复制 Markdown 或下载交付包（工作台内聚焦时 `Ctrl+Shift+C` 快速复制）。

## 🔌 模型配置（BYOK）

内置十大官方预设，保存后可一键「拉取模型列表」核对模型 ID；所有预设均可在设置页修改或替换为任意 OpenAI 兼容端点（自建中转、企业网关等）：

| 服务商 | 预设 | 协议 |
|---|---|---|
| 智谱 AI | GLM-4.6V · GLM-5V-Turbo | OpenAI-Compatible |
| Google | Gemini 3.8 Flash | Gemini 原生 |
| OpenAI | GPT-4o | OpenAI 原生 |
| xAI | Grok | xAI 原生 |
| DeepSeek | DeepSeek Chat | OpenAI-Compatible |
| 阿里云 | 通义千问 DashScope | OpenAI-Compatible |
| 硅基流动 | SiliconFlow | OpenAI-Compatible |
| OpenRouter | OpenRouter | OpenAI-Compatible |
| 本地 | Ollama（`localhost:11434`，Key 可空） | OpenAI-Compatible |

- **思考深度**统一以 `Default / Off / Low / Medium / High` 表达，Background 负责按端点协议转换为原生参数。
- **转写引擎**独立配置：可复用主模型、使用独立云端 ASR，或完全本地（WebGPU Whisper）。
- API Key 仅保存在浏览器本地配置中；扩展不含任何内置 Key，也不会上报任何数据。

## 📤 导出与脱敏

| 通道 | 内容 | 适用场景 |
|---|---|---|
| **复制 Markdown** | 当前工作台视图，截图内嵌 Data URL | 快速贴进 Issue / 文档 |
| **交付 ZIP** | `REPORT.md` + `data.json` + `screenshots/` | 归档、交接、离线阅读 |
| **单文件 HTML** | 截图全内嵌，按审核状态筛选事项 | 发给不需要装任何工具的人 |

每次导出前，扩展会在**本地**扫描文本中的明文密码、`Bearer` Token、JWT 与 API Key 模式并要求确认；扫描不上传任何内容。截图像素不在扫描范围，含敏感画面的截图请自行处理（内置截图标注编辑器支持马赛克遮盖）。

## 🔐 隐私与数据边界

- **本地优先**：录屏分片、关键帧、转写与整理结果全部存放在浏览器 IndexedDB，不经过任何第三方服务器。
- **你触发才发送**：仅在主动「处理录制 / AI 整理」时，按所选模型能力将音频、文本、关键帧（或经你显式开启的原生视频）发送到**你自己配置**的端点。
- **无服务端**：项目是纯客户端扩展，没有后端、没有账号体系、没有遥测。
- **导出护栏**：脱敏扫描 + 导出确认双层防护，防止密钥随手外泄。

## 🛠️ 开发

```bash
pnpm dev            # WXT 开发模式（热更新）
pnpm lint           # ESLint 静态检查
pnpm typecheck      # tsc --noEmit
pnpm test           # Vitest 单测（TDD 红绿）
pnpm test:e2e       # Playwright 真机 e2e：加载扩展 + 真实 MediaRecorder/IndexedDB
pnpm build          # wxt build + 入口 bundle 内容级断言
pnpm license:check  # 依赖许可证审计（零 GPL 白名单）
```

**工程约定**

- **TDD 硬门槛**：任何行为变更先写失败测试；`src/ai/`、`src/state/`、`src/report/`、`src/shared/` 核心分支行覆盖率 ≥ 85%（c8）。
- **提交前门禁**：`lint && typecheck && test` 由 pre-commit 钩子强制；`build` 与 `license:check` 由 CI 在 push/PR 时强制；`test:e2e` 建议提交前本地运行。
- **Conventional Commits**：`feat:` / `fix:` / `docs:` / `test:` / `refactor:` / `chore:` / `build:`。
- **装配层可测**：跨上下文装配逻辑集中在可注入假件的 wiring 层，Node 环境端到端可驱动。

**目录速览**

```
├── entrypoints/        # WXT 入口：background / capsule.content / probe.content / offscreen / sidepanel / options / popup / permissions
├── src/
│   ├── shared/         # 协议信封 · 纯函数（许可证检查等）
│   ├── storage/        # IndexedDB 封装 · 模型配置
│   ├── state/          # 录制状态机 · 快照持久化
│   ├── media/          # 录制引擎 · 音频管线 · offscreen 装配
│   ├── asr/            # 云端 ASR · 本地 Whisper Worker · 时间戳
│   ├── privacy/        # 导出前本地脱敏
│   ├── background/     # SW 装配 · 消息路由 · 恢复
│   ├── ai/             # 输出模板 · 多模态路由引擎 · Agent
│   └── types/          # zod 核心数据契约
├── tests/              # Vitest 单测（多上下文消息路由模拟）
├── e2e/                # Playwright 真机 e2e
└── scripts/            # 门禁脚本（license-check / verify-build）
```

## ❓ FAQ

<details>
<summary><b>和普通录屏工具有什么不同？</b></summary>

普通录屏只给你一段视频。Walkthrough Lens 在录制的同时采集口述、页面事件与组件线索，整理出的是**可执行的事项清单**：每条带标注截图、复现步骤和疑似代码位置，且标注「探针实测」还是「AI 推理」。
</details>

<details>
<summary><b>我的 API Key 和录制数据存在哪里？</b></summary>

全部在本地：Key 存于扩展本地配置，媒体与文本数据存于浏览器 IndexedDB。AI 请求由 Background 直连你配置的端点，本项目没有任何服务端。
</details>

<details>
<summary><b>支持哪些浏览器？</b></summary>

任意 Chromium ≥ 116 浏览器（Chrome、Edge 等）。依赖 MV3 Offscreen 与 Side Panel 能力，Firefox 暂不支持。
</details>

<details>
<summary><b>必须联网吗？</b></summary>

不必须。转写可选本地 WebGPU Whisper，整理可选本地 Ollama；内网/离线环境可全程本地完成。云端通道速度与精度更优，按需选择。
</details>

<details>
<summary><b>我的录屏会被上传吗？</b></summary>

不会自动上传。默认走「关键帧截图 + 转写文本」通道；仅当你使用支持原生视频的模型并显式开启该选项时，录屏才会发送到你配置的模型端点。导出前还有一层本地脱敏扫描。
</details>

<details>
<summary><b>桌面应用能录吗？</b></summary>

能。网页标签页录制在所有平台可用；Windows 桌面录制通过可信可见的采集窗口实现，全屏场景有专门链路。macOS 桌面模式仍在完善中。
</details>

<details>
<summary><b>为什么导出的 Markdown 截图不显示？</b></summary>

复制通道以内嵌 PNG Data URL 引用截图，能否渲染取决于接收方的 Markdown 渲染器。图片不显示时请改用交付 ZIP 或单文件 HTML。
</details>

## 🗺️ Roadmap

- [ ] 发布到 Chrome Web Store，提供一键安装
- [ ] 更多输出模板与模板社区共享
- [ ] 探针框架扩展（Svelte / Angular 评估）
- [ ] macOS 桌面录制模式完善

有想法？欢迎 [提 Issue](../../issues) 讨论。

## 🤝 参与贡献

欢迎 PR！流程与门禁详见 [CONTRIBUTING.md](CONTRIBUTING.md)：Fork → 分支 → 改动（行为变更请先写测试）→ `pnpm lint && pnpm typecheck && pnpm test` 全绿 → 提交（Conventional Commits）→ Pull Request。较大的变更建议先开 Issue 对齐方向。安全漏洞请走 [SECURITY.md](SECURITY.md) 的私密报告通道。

## 📄 License

本项目基于 [MIT License](LICENSE) 开源。

## 🙏 致谢

- [WXT](https://wxt.dev/) · [React](https://react.dev/) · [Tailwind CSS](https://tailwindcss.com/) — 扩展框架与 UI
- [pi-agent-core / pi-ai](https://github.com/earendil-works) — Agent 运行时
- [Transformers.js](https://github.com/huggingface/transformers.js/) — 本地 WebGPU Whisper
- [idb](https://github.com/jakearchibald/idb) · [zod](https://zod.dev/) · [lucide](https://lucide.dev/) · [JSZip](https://stuk.github.io/jszip/) · [DOMPurify](https://github.com/cure53/DOMPurify) · [marked](https://marked.js.org/)

交互范式灵感来自「边录屏边口述」的 Blurt 产品形态；本项目为零代码复用的独立实现。

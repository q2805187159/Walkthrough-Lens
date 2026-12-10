# 浏览器插件「录屏走查（Walkthrough Lens）」完整调研、交互设计与本地 Agent 工程实现规格书

> **文档定位**：本文档面向本地编码 Agent（如 Codex 搭配 `superpowers` 工作流：`brainstorming → writing-plans → TDD → code-review`）设计，提供从开源选型、人体工程学 UI/UX 动线、Chrome MV3 系统架构、多模态 AI 管线到分阶段验收标准的完整实现蓝图。
> **核心工程原则**：**严禁重复造轮子**——优先直接集成 MIT / Apache-2.0 许可的成熟开源库；遇到 GPL 等传染性协议项目，仅参考其架构思路与交互逻辑并自行实现；所有阶段均以数据契约、状态机与可验证验收标准驱动，不在文档中硬编码易过时的死板模板代码。

## 1. 产品定位与「口喷鸡」参考范式拆解

### 1.1 核心需求定义（通用底座 + 场景可扩展）

打造一款可安装在 Chromium 系浏览器（Chrome / Edge / Arc / Brave）中的 **Manifest V3 通用录屏多模态整理插件**：**底层不写死单一业务场景**，而是提供「录屏画面 + 麦克风口述 + 页面技术上下文采集 + 多模态 AI 自由多轮整理」的通用引擎，让用户通过**录制中口头说明**或**录制后多轮对话**，将同一份录屏整理为**任意所需形态的图文文档或结构化清单**：

1. **一键开启多模态录制**：支持录制**当前浏览器标签页**（自动附带 DOM 定位、Console/Network 与前端源码探针）或**整个屏幕 / 任意桌面软件窗口**（兼容本地软件操作录制）。

2. **边操作边口头说明**：录制中实时采集麦克风语音与画面，支持随时**暂停 / 继续**、**完成**、**取消（防误触）**，以及快捷键**手动打点 / 屏幕临时圈选标注**。

3. **插件内多模态 AI 自由多轮整理**：支持用户自定义配置任意 AI 模型的 `Base URL / API Key / Model ID`（Gemini、OpenAI/Codex、xAI Grok、智谱 GLM、DeepSeek、Ollama 等），AI 根据用户在录制中或录制后的任意自然语言要求进行多轮整理与重构。

4. **可插拔的典型产出形态（内置高频预设 + 支持用户完全自定义模板与自由排版）**：

   * **首发核心场景——录屏走查事项清单**：边操作边口头吐槽，AI 自动拆成带标注截图、复现步骤、疑似代码位置（组件栈/文件路径/行号/报错栈/API 线索）、置信度与审核状态的事项清单。

   * **示例场景——自动化测试 / 功能测试规格**：用户说明用于自动化测试时，输出含截图、定位器与预期断言的执行文档。

   * **更多通用场景（同套底座原生支持）**：产品操作手册 / SOP 图文教程、竞品走查与体验评审报告、客户问题排查复盘、需求改动说明、演示大纲，或任何用户通过多轮对话临时定义的图文结构。

### 1.2 参考项目「口喷鸡 Blurt」核心机制与浏览器端进化

经调研，用户提及的参考项目为开源项目 [**口喷鸡 Blurt**](https://github.com/AGIHunt/blurt)（MIT 协议，详情见其 [中文 README](https://github.com/AGIHunt/blurt/blob/main/README.zh-CN.md) 与 [技术拆解文章](https://cloud.baidu.com/article/9944750)）。其录屏走查范式中有 5 项高价值设计必须直接继承，同时在浏览器插件形态下实现 4 项架构级超越：

| 维度 | 口喷鸡 Blurt（桌面端参考范式） | 本浏览器插件（继承 + 超越设计） | 
| ----- | ----- | ----- | 
| **核心省 Token 策略** | **不直接把整段视频发给大模型**：本地转写语音（带时间戳）→ Agent 读文稿 → 仅按需抽取几张关键帧截图，20 分钟录屏仅消耗约 2 美元级 Token | **完全继承**：本地/云端快速语音转写（词级时间戳）+ 交互事件触发自动截帧 + 按时间戳对齐关键帧后再送入多模态 AI；仅在用户显式选择 Gemini 原生视频深度分析时才上传压缩片段 | 
| **人工审核防幻觉** | 拆出事项后提供键盘逐条审核页，含原话溯源、`confidence` 置信度与 `review_status` 审核态，避免 Agent 把模型猜测当事实改代码 | **完全继承**：在浏览器右侧 **Side Panel** 内提供键盘极速审核流（`J/K` 切换、`Enter` 确认、`X` 忽略），未确认条目默认标记为待审核 | 
| **运行载体与门槛** | macOS 原生菜单栏 App（Windows/Linux 为测试版），需下载本地运行时与 GB 级模型 | **超越**：纯浏览器 MV3 插件，Windows / macOS / Linux 零环境配置即装即用；本地 WebGPU Whisper 与云端 ASR 双轨可选 | 
| **代码位置定位精度** | 桌面端只能靠画面视觉 + 编码 Agent 事后搜仓库猜测代码位置 | **超越**：网页模式下直接注入页面探针，实时捕获点击元素的 **React 18/19 Fiber 组件栈与源码路径（Source Map 解析）**、**Vue 组件 SFC 路径**、**Console 报错堆栈**、**失败的 XHR/Fetch 接口**，定位精度提升一个数量级 | 
| **插件内多轮对话重构** | 侧重将素材交给外部终端 Agent（Claude Code / Codex）处理 | **超越**：录制完成后直接在插件 Side Panel 内与多模态 AI（Gemini / Codex / Grok）多轮对话，随时切换产出形态（Bug 清单 ↔ 自动化测试规格 ↔ 体验优化建议） | 

## 2. 开源生态调研与“缝合 / 魔改 / 参考”选型矩阵

本地 Agent 在 **Stage 0** 启动时，应先核对下表各开源项目的最新稳定版本与 License，严格遵循下述集成策略（**严禁引入 GPL-3.0 代码到闭源或 MIT 仓库中**）。

| 能力模块 | 推荐开源项目 / 官方 API | 协议 | 集成策略 | 核心价值与避坑说明 | 
| ----- | ----- | ----- | ----- | ----- | 
| **插件工程框架** | [**WXT**](https://wxt.dev/) | MIT | **直接缝合** | 下一代 MV3 扩展框架，基于 Vite，内置热更新、TypeScript 自动清单生成、[`createShadowRootUi`](https://wxt.dev/guide/essentials/content-scripts.html) 样式隔离与 Side Panel / Offscreen 入口支持 | 
| **录屏与混音架构** | [Chrome Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) + 参考 [**audio-capture-pro**](https://github.com/pabitra-senpai/audio-capture-pro) 与 [**chrome-meeting-recording-extension**](https://github.com/kstroevsky/chrome-meeting-recording-extension) | 官方 / MIT 参考 | **参考魔改** | MV3 Service Worker 无 DOM 权限，必须在 **Offscreen Document** 中通过 `chrome.tabCapture`（单标签页）或 `getDisplayMedia`（桌面软件/全屏）+ `getUserMedia`（麦克风）+ `AudioContext` 混音 + `MediaRecorder` 录制，并将分片实时写入 **IndexedDB** 防崩溃丢录屏（架构细节见 [Recall.ai MV3 指南](https://www.recall.ai/blog/how-to-build-a-chrome-recording-extension)） | 
| **录屏标注与悬浮交互参考** | [**Screenity**](https://github.com/alyssaxuu/screenity) / [**Crikket**](https://github.com/redpangilinan/crikket) | GPL-3.0 / MIT | **仅参考 UX 与架构（Screenity 禁抄代码）** | Screenity 是最成熟的 MV3 开源录屏+屏幕画笔标注插件，但为 GPL-3.0，**仅借鉴其点击波纹、画笔工具与悬浮条交互设计**；Crikket 作为开源 Jam.dev 替代品，可参考其技术上下文打包结构 | 
| **DOM 交互与选择器生成** | [**antonmedv/finder**](https://github.com/antonmedv/finder) + 参考 [**Playwright Locators**](https://playwright.dev/docs/locators) & [**playwright-generator**](https://github.com/tusharacc/playwright-generator) | MIT | **直接缝合 + 轻量魔改** | `finder` 生成最短且唯一的稳定 CSS 选择器；在其外层封装一层 Playwright 语义化定位优先级生成器（优先 `data-testid` → `getByRole` → `getByLabel` → `getByText` → `finder` CSS），直接喂给下游自动化测试 Agent | 
| **控制台与网络上下文** | 参考 [**rrweb-chrome-extension**](https://github.com/rrweb-io/rrweb-chrome-extension) 思路（轻量事件流替代全量 DOM 录像） | MIT | **魔改精简** | 全量 `rrweb` 录 DOM 体积过大，本插件已有视频+关键帧截图，只需用轻量级 Content Script + `MAIN` world 拦截器采集 `click / input / route change / console.error / fetch & XHR >= 400` 事件流，并绑定毫秒级时间戳 | 
| **疑似代码位置探针（核心亮点）** | [**aidenybai/react-grab**](https://github.com/aidenybai/react-grab)、[**bippy**](https://aidenybai.com/bippy)、[**sidorares/show-component**](https://github.com/sidorares/show-component)、[**LocatorJS**](https://github.com/infi-pc/locatorjs)、[**web-source-inspect**](https://github.com/shaojie-li/web-source-inspect)、[**vue-dom-hints**](https://github.com/privatenumber/vue-dom-hints) | MIT | **缝合 + 多框架适配** | **关键避坑**：React 19 已移除 `_debugSource`！必须采用 `show-component` 与 `react-grab` 的思路：**React 18 读 `_debugSource`，React 19 读 Fiber `_debugStack` 并结合页面 Source Map 在运行时解析原始文件路径与行号**；Vue 2/3 读取 `__vueParentComponent.type.__file` / `__vue__`；无框架或生产压缩站点降级输出组件名 + CSS 选择器 + 触发的 API 路径 + Error Stack | 
| **语音转写（ASR）** | **双轨方案**：云端 Whisper / Groq / Gemini Audio + 浏览器端本地 [**Transformers.js v3 (`@huggingface/transformers`)**](https://github.com/huggingface/transformers.js/)（[WebGPU Whisper 指南](https://huggingface.co/docs/transformers.js/guides/webgpu)） | Apache-2.0 | **双轨可切换** | 默认支持用户填入的云端 API（速度最快、中英混说准确率高、支持词级时间戳）；同时提供**纯本地离线 WebGPU Whisper** 选项（运行在 Offscreen / Worker 中），满足敏感内网或零语音上传隐私需求 | 
| **多模态 AI 统一接入** | [**Vercel AI SDK**](https://ai-sdk.dev/docs/foundations/providers-and-models)（`ai` + `@ai-sdk/google` + `@ai-sdk/openai` + `@ai-sdk/xai` + `@ai-sdk/openai-compatible`） | Apache-2.0 | **直接缝合** | 一套 TypeScript 接口原生打通 **Gemini、OpenAI/Codex、xAI Grok** 与自定义中转站，原生支持流式多轮对话、多模态图像/音频消息体与 `zod` 结构化 JSON 输出（`generateObject` / `streamObject`） | 
| **下游自动化测试 Agent 对接** | [**Playwright Test Agents**](https://playwright.dev/docs/test-agents) / [**Midscene.js**](https://github.com/web-infra-dev/midscene) / [**Stagehand**](https://www.browserbase.com/stagehand) | Apache-2.0 / MIT | **协议兼容输出** | 导出的「功能测试规格文档」同时包含人类可读的 Markdown + 内嵌标注截图 + 结构化定位器与断言块，可直接作为 Playwright Test Agents 的 Markdown Plan 输入，或一键转换为 Midscene YAML / Playwright 测试用例 | 
| **UI 组件与打包导出** | React 19 + Tailwind CSS + `lucide-react` + `zod` + `jszip` + `idb`（IndexedDB 封装） | MIT / ISC | **直接缝合** | Side Panel 与 Shadow DOM 悬浮条统一视觉语言；`jszip` 在浏览器端直接打包 `README.md + issues.json + screenshots/*.png` 交接包，无需后端服务器 | 

## 3. 人体工程学交互动线与 UI/UX 呈现设计

本插件的交互目标是：**让用户在“边点边骂/边测边讲”的高认知负荷状态下，零学习成本、零画面遮挡、零焦虑感**。

### 3.1 完整用户交互动线（5 阶段闭环）

1. **阶段 A：零阻力启动（1 次点击或 1 个快捷键）**

   * 用户点击浏览器工具栏插件图标，或直接按下全局快捷键 `Alt + Shift + R`（可在 `chrome://extensions/shortcuts` 自定义）。

   * 打开轻量级 **启动浮层（Quick Launcher）** 或直接展开右侧 **Side Panel** 的「准备录制」视图，仅呈现 3 个高频开关（其余配置折叠进设置）：

     * **录制范围**：`当前标签页（推荐 · 含 DOM 与代码定位）` / `桌面窗口或全屏（兼容本地软件）`。

     * **麦克风选择**：自动记忆上次设备，带**实时跳动的绿色音量条**（录前一眼确认麦克风有声，杜绝录完发现没声音的惨剧）。

     * **本次走查预设意图（可选，随时可改）**：`🐛 Bug 走查吐槽（默认）` / `🧪 功能测试（给自动化测试 Agent）` / `✨ 体验与交互优化` / `📝 自由录屏说明`。

   * 点击「开始录制」后，若为标签页模式，立即静默启动（无需烦人的系统弹窗）；页面中央出现 **3 - 2 - 1 极轻柔半透明倒计时**（支持设置关闭，或按 `Space` 跳过），同时 Side Panel 自动最小化或切为极简状态，把 100% 屏幕视野还给被测网页。

2. **阶段 B：录制中——符合费茨定律的悬浮胶囊（Floating Control Pill）**

   * **呈现位置与视觉隔离**：通过 WXT `createShadowRootUi` 注入独立 Shadow DOM（**全部尺寸使用 `px` 单位**，避免被宿主网站的 `html { font-size }` 破坏缩放，参见 [WXT FAQ](https://wxt.dev/guide/resources/faq)）。默认悬浮在**屏幕底部居中偏下（距底边 20px）**，处于视觉余光区，不遮挡网页顶部导航栏、左侧菜单栏与右侧滚动条。

   * **拖拽与磁吸**：支持按住左侧圆点句柄自由拖拽到任意角落，松手后自动贴边吸附；连续 3 秒无鼠标移入悬浮条时，自动降透明度至 `0.78` 进入静默陪伴态，鼠标悬停立即恢复 `1.0`。

   * **胶囊内部控件布局（从左到右，严格按操作频率与防误触距离排布）**：

     1. **录制状态灯 + 计时器**：红点呼吸灯 + 等宽字体 `02:14`（暂停时红点变琥珀黄常亮、计时静止、胶囊边框呈现柔和虚线提示“已暂停 · 麦克风已切断”）。

     2. **麦克风波形 / 静音按钮**（`Alt+V`）：内嵌迷你 4 柱声波动画，边说边跳动，给用户极强的“系统正在听我说话”的安心感。

     3. **手动打点 / 截帧按钮**（`Alt+M`）：用户吐槽到关键处可随手点一下（或按快捷键），在时间轴打上高优先级书签并立即高清截帧。

     4. **临时画笔标注开关**（`Alt+D`）：开启后直接在网页上用高对比度荧光红框/箭头圈出问题区域；支持“画完松手后 2.5 秒自动渐隐（同时在画笔最清晰瞬间自动静默截帧）”，绝不弄脏网页阻碍后续点击。

     5. **暂停 / 继续按钮**（`Alt+P`）：一键暂停画面与麦克风采集（方便中途切微信、输密码或思考）。

     6. **完成按钮（主操作，翠绿高亮，`Alt+S`）**：尺寸略大于辅助按钮（符合费茨定律，易点击）。

     7. **取消按钮（危险操作，视觉隔离在最右端，带细分割线）**：**必须采用防误触机制**——录制超过 5 秒时点击「取消」，在胶囊上方弹出紧凑的二次确认气泡（`确认放弃本次 02:14 录屏？ [继续录制] [确认放弃]`），彻底杜绝误触丢失心血。

   * **录制中增强视觉反馈**：

     * **点击波纹（Click Ripple）**：用户在网页上的每一次左键点击，注入层都会在点击坐标渲染一个 300ms 扩散的半透明高亮环，既让录屏回放清晰，也给关键帧标注提供精准锚点。

     * **实时字幕浮条（Live Caption Ticker，默认底部胶囊上方单行淡显，可一键收起）**：滚动展示最近 1 句实时语音转写结果，继承口喷鸡“说话即见字、绝不丢开头”的安全感设计。

3. **阶段 C：一键完成 → 智能整理过渡态（透明可控，拒绝黑盒等待）**

   * 用户点击「完成」后，自动呼出浏览器右侧 [**Chrome Side Panel**](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)，无需跳转新标签页，用户左侧仍停留在刚走查完的网页现场。

   * 顶部展示清晰的**四步流水线进度条**（每步带耗时与状态）：

     1. `音频转写与时间戳对齐`（实时显示已完成句数）

     2. `交互事件聚合与关键帧抽图`（自动筛选点击/报错/打点/语意切换时刻的高清帧，并自动在图上叠加热点红圈与步骤编号）

     3. `源码与技术线索关联`（合并 React/Vue 组件栈、Source Map 文件路径、Console Error、失败接口）

     4. `多模态 AI 拆解事项`（流式输出事项卡片，第一条生成出来即可开始阅读，不必干等全部结束）

   * **允许录完补一句指令**：在点击「完成」后的 3 秒快速确认栏（或勾选“录完先让我补充要求再分析”模式）中，用户可以直接打字或按住语音补充需求，例如：*“刚才录的是下单流程功能测试，按自动化测试 Agent 可执行的格式生成带截图文档，重点保留价格计算校验步骤”*。

4. **阶段 D：Side Panel 工作台——人机协同审核 + 多轮对话重构**

   * Side Panel 采用**上下分层 + 双标签页**人体工程学布局（适配 420px–560px 侧边栏宽度，单手滚动无横向溢出）：

     * **顶部固定工具栏**：会话标题、模式切换（`走查清单` / `测试规格` / `原始时间轴`）、模型选择器（Gemini / Codex-OpenAI / Grok）、隐私脱敏一键开关、导出按钮。

     * **中部核心视图（可切换）**：

       * **视图 1：结构化事项卡片列表（Walkthrough Cards）**

         * 每张卡片紧凑展示：`严重度/类型标签` + `一句话标题` + `带红框标注的关键帧缩略图（点击放大支持二次涂鸦/马赛克打码）` + `折叠式复现步骤` + `疑似代码位置徽章（支持一键复制文件路径或 vscode:// 跳转）` + `用户原话引用与时间戳（点击可定位回放该片段音视频）`。

         * **置信度与人工确认**：低置信度（`< 0.75`）条目以柔和琥珀色边框高亮，提醒人工复核；支持口喷鸡式**全键盘极速审核**：`J / K` 上下移动卡片、`Enter` 标为已确认（`confirmed`）、`X` 标为忽略/删除、`E` 行内编辑、`Space` 播放该条对应的 5 秒录屏切片。

       * **视图 2：多轮 AI 对话与指令重构区（AI Copilot Drawer / Tab）**

         * 内置流式多轮对话框，自动挂载当前录屏的**完整转写稿 + 全部事件与源码线索 + 关键帧索引**。

         * 用户可随时发出自然语言指令进行二次加工，例如：

           * *“把第 2 条和第 4 条合并，都是同一个弹窗遮挡问题”*

           * *“刚才录的是功能测试，帮我转换成给 Playwright 自动化测试 Agent 用的带截图测试文档”*

           * *“把所有接口 500 报错的事项单独抽出来，按后端排查优先级排序”*

         * AI 通过结构化 Tool Calling 直接**就地更新**事项清单或生成新文档草稿，并支持回退上一版本。

5. **阶段 E：一键交接与导出（零摩擦对接下游 Agent）**

   * **一键复制给本地 Coding Agent（`Ctrl + Shift + C`）**：复制标准 Markdown 交接指令 + 事项清单（仅包含 `confirmed` 状态的条目，避免未核验猜测污染代码库）。

   * **导出自动化测试 Agent 规范包（`.zip` 或单文件 `.md`）**：包含 `TEST_SPEC.md`（Markdown 中使用相对路径 `./screenshots/step_01.png` 引用所有标注截图）、`walkthrough.json`（机读 JSON Schema）以及 `screenshots/` 目录，方便直接丢进本地仓库让自动化测试 Agent（如 Playwright Test Agents / Midscene / Codex）读取执行。

   * **导出单文件独立 HTML 报告**：内嵌 Base64 截图，可直接发给产品/研发/测试同事在浏览器双击打开查看。

### 3.2 视觉与人体工程学规范（Design Tokens）

* **视觉基调**：克制的工程工具美学（参考 Linear / Arc / Raycast），支持跟随系统自动切换浅色/深色模式；录制中悬浮胶囊默认采用高对比深色磨砂玻璃（`rgba(18, 20, 24, 0.88)` + `backdrop-filter: blur(12px)`），确保在纯白网页与深色后台上均有极佳辨识度。

* **色彩语义**：

  * 录制活跃：`#EF4444`（柔和呼吸红）

  * 暂停挂起：`#F59E0B`（琥珀黄）

  * 完成/已确认：`#10B981`（翠绿）

  * 信息/定位高亮：`#3B82F6`（工程蓝）

* **字体与对比度**：正文不小于 `13px`，代码路径与选择器使用等宽字体（`JetBrains Mono / Consolas / monospace`），正文对比度严格满足 WCAG AA（`>= 4.5:1`）。

* **隐私与安全护栏**：

  * 采集 DOM 输入事件时，遇到 `input[type="password"]`、`autocomplete*="cc-"` 或标记 `data-sensitive` 的节点，**永远只记录 `[REDACTED]`，绝不采集明文**。

  * 上传文本给云端 AI 前，内置可开关的**本地正则脱敏器**（自动屏蔽手机号、邮箱、身份证号、Bearer Token、API Key）。

  * 所有原始音视频与截图默认仅存于本地浏览器 **IndexedDB**，提供明确的「保留天数（默认 7 天）」与「一键彻底清空」入口。

## 4. 系统架构与 Chrome MV3 进程通信设计

Chrome Manifest V3 对后台生命周期有严格限制（Service Worker 闲置约 30 秒会被休眠，且无法访问 DOM / `MediaRecorder` / `AudioContext`）。因此系统必须严格划分为 **6 个职责隔离的运行时模块**：

| 运行时层 | WXT 入口路径（建议） | 核心职责 | 关键工程约束 | 
| ----- | ----- | ----- | ----- | 
| **1. Background Service Worker** | `entrypoints/background.ts` | 全局状态机总控（`IDLE → PREPARING → RECORDING → PAUSED → PROCESSING → READY`）、协调 `tabCapture` streamId 获取、管理 Offscreen 生命周期、呼出 Side Panel、转发跨上下文消息 | **绝不把核心状态只存在内存中**！每次状态变更必须同步持久化到 `chrome.storage.session`，确保 Service Worker 被 Chrome 唤醒重建后能无损恢复录制状态 | 
| **2. Offscreen Document（核心采集与转写引擎）** | `entrypoints/offscreen/` | 承载 `MediaRecorder`（WebM/VP9+Opus）、`chrome.tabCapture` 与 `getUserMedia` 麦克风通过 `AudioContext` 混音、实时 RMS 音量电平计算、定期将录屏切片（每 5 秒）写入 IndexedDB、抽帧渲染 Canvas 标注图、以及可选的本地 WebGPU Whisper 转写 | Chrome 同一扩展仅允许存在 1 个 Offscreen Document；录制开始前通过 `chrome.runtime.getContexts` 幂等创建；录屏结束后若无转写任务需及时关闭释放内存 | 
| **3. Content Script（Isolated World）** | `entrypoints/content/` | 通过 WXT `createShadowRootUi` 渲染悬浮控制胶囊、点击波纹、临时画笔层、实时字幕条；监听用户交互事件（点击、输入、滚动、路由切换），用 `antonmedv/finder` + Playwright 定位策略生成元素选择器；通过 `window.postMessage` 与 Main World 探针通信 | 悬浮条自身 DOM 事件必须标记忽略（`data-walkthrough-ignore="true"`），**严禁把用户点暂停/打点按钮的动作误录成被测网页的操作步骤** | 
| **4. Page Probe Script（Main World）** | `entrypoints/probe.content.ts`（`world: 'MAIN'`） | 在宿主网页主执行环境运行，读取只暴露在页面 JS 堆中的运行时信息：**React 18 `_debugSource` / React 19 `_debugStack` + Source Map 解析**、**Vue `__vueParentComponent` / `__vue__`**、劫持 `console.error` / `window.onerror` / `unhandledrejection` 与失败的 `fetch` / `XMLHttpRequest` | 严格只读、零副作用；所有异常用 `try/catch` 兜底，绝不影响宿主网页正常运行；录制结束立即卸载监听器 | 
| **5. Side Panel 工作台** | `entrypoints/sidepanel/` | 录制启动器、处理进度可视化、结构化事项清单审核（含全键盘快捷键）、截图二次标注/马赛克编辑、**多模态 AI 多轮对话区**、历史会话管理与一键导出 | 使用原生 Chrome Side Panel API，保证用户切标签页或点网页时工作台不关闭 | 
| **6. 本地存储层（IndexedDB + Storage）** | `src/storage/` | `idb` 封装的 IndexedDB 存储原始音视频分片（Blobs）、高清关键帧截图、转写段落、事件流、事项清单与多轮对话历史；`chrome.storage.local` 仅存用户设置与加密/本地保存的 API Key | 必须实现配额监控与自动清理策略，防止大录屏撑爆浏览器磁盘配额 | 

### 4.1 录制与混音数据流（单标签页 vs 桌面软件双模式）

1. **单标签页模式（网页走查默认）**：

   * Service Worker 调用 `chrome.tabCapture.getMediaStreamId({ targetTabId })` 获取 `streamId` → 发送给 Offscreen Document。

   * Offscreen 使用 `navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId } }, video: { ... } })` 拿到标签页音视频流。

   * 同时在首次使用时引导用户在独立权限页（因 Offscreen 无法直接弹麦克风授权窗！）完成麦克风授权，随后在 Offscreen 调用 `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })` 获取麦克风流。

   * **关键音频管线**：将标签页音频接入 `AudioContext.destination`（确保用户录制时自己仍能听到网页声音，不静音），同时将**标签页音频 + 麦克风音频**混入 `MediaStreamAudioDestinationNode` 供 `MediaRecorder` 录制；**额外保留一路纯净的麦克风单声道音轨**专门送给 ASR 语音转写，避免网页背景音干扰语音识别准确率！

2. **桌面软件 / 全屏模式**：

   * 由 Side Panel 或专用引导页（具备用户手势激活上下文）调用 `navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: true })` 调起 Chrome 原生屏幕/窗口选择器，允许用户选择任意桌面软件窗口或整块显示器。

   * 该模式下自动关闭 DOM/源码探针，完全依靠**高密度语音时间戳 + 画面变化检测（帧差法）+ 用户手动打点/画笔**触发关键帧抽取，交由多模态视觉模型分析画面内容。

## 5. 核心数据契约与多模态 AI 处理管线

### 5.1 统一数据契约（使用 `zod` 运行时校验）

本地 Agent 应在 `src/types/schema.ts` 中严格定义以下核心实体（字段精简清晰，保证前后端、AI 结构化输出与导出协议完全一致）：

1. **`WalkthroughSession`（一次录屏会话）**

   * `id`: UUID

   * `title`: 会话标题（AI 自动生成，可编辑）

   * `mode`: `'tab' | 'screen'`

   * `intentPreset`: `'bug_bash' | 'functional_test' | 'ux_review' | 'custom'`

   * `userGoalPrompt`: 录制前或录制后用户补充的额外要求

   * `pageContext`: `{ url, title, viewport: { width, height }, userAgent, frameworkDetected: 'react19' | 'react18' | 'vue3' | 'vue2' | 'unknown' }`

   * `startedAt`, `endedAt`, `durationMs`

   * `status`: `'recording' | 'paused' | 'processing' | 'ready' | 'failed'`

2. **`TranscriptSegment`（语音转写片段）**

   * `id`, `startMs`, `endMs`, `text`, `words?: Array<{ word, startMs, endMs }>`, `provider`

3. **`CapturedEvent`（带时间戳的交互与异常事件）**

   * `id`, `timestampMs`（相对录屏起点的毫秒偏移）

   * `kind`: `'click' | 'input' | 'navigation' | 'manual_mark' | 'annotation_draw' | 'console_error' | 'network_error'`

   * `coords?`: `{ x, y, viewportW, viewportH }`

   * `target?`: `{ tag, textSnippet, cssSelector, playwrightLocator, boundingBox }`

   * `sourceHint?`: `{ framework, componentStack: string[], filePath?: string, line?: number, column?: number, resolutionMethod: 'debugSource' | 'debugStack_sourcemap' | 'vue_sfc' | 'fallback_dom' }`

   * `errorDetail?`: `{ message, stack?, requestUrl?, httpStatus? }`

   * `screenshotId?`: 关联的关键帧截图 ID

4. **`WalkthroughIssue`（AI 拆分的结构化事项）**

   * `id`, `index`（1, 2, 3...）

   * `category`: `'bug' | 'test_step' | 'ux_improvement' | 'question' | 'note'`

   * `severity`: `'blocker' | 'high' | 'medium' | 'low'`

   * `title`: 简明问题/步骤标题

   * `summary`: 详细说明（期望行为 vs 实际行为）

   * `reproSteps`: `Array<{ stepNumber, action, locator?, expectedResult?, screenshotId? }>`

   * `suspectedCodeLocations`: `Array<{ filePath?, line?, componentName?, apiEndpoint?, reason, confidence: number }>`

   * `sourceTranscript`: `{ startMs, endMs, quote }`（保留用户原话与时间点，方便一键溯源回放）

   * `keyframeIds`: `string[]`（关联 1–3 张带红框/编号标注的截图）

   * `confidence`: `0..1`（低于 `0.75` 强制 UI 提醒人工复核）

   * `reviewStatus`: `'pending' | 'confirmed' | 'rejected' | 'edited'`

### 5.2 高性价比多模态处理管线（借鉴口喷鸡 + 浏览器原生增强）

**严禁默认把几十 MB 的原始视频直接塞给大模型**！采用 4 步精准管线：

1. **Step 1：语音转写（带精确时间戳）**

   * 优先使用用户配置的云端高速转写（OpenAI Whisper / Groq Whisper / Gemini Audio），若开启“仅本地隐私模式”则调用 `@huggingface/transformers`（WebGPU Whisper）。

   * **失败兜底**：转写失败时**绝对保留 IndexedDB 中的原始音视频**，提供一键重试或切换 Provider，绝不丢失录制素材。

2. **Step 2：智能关键帧抽取与自动视觉标注（纯浏览器端 Canvas 完成）**

   * 根据以下触发点从录屏中自动筛选候选时间戳（并做 1.5 秒去重合并，默认每分钟控制在 4–8 帧以内以控成本）：

     * 用户主动点击「打点」或使用「画笔标注」的瞬间（最高优先级）；

     * 语音转写中出现停顿/转折词或密集吐槽区间内的核心 `click` / `console_error` / `network_error` 时刻；

     * 桌面软件无 DOM 模式下，通过离屏 Canvas 采样计算相邻帧像素差异（Scene Change Detection）结合语音段落中点抽帧。

   * 在抽取出的高清关键帧上，利用 Offscreen Canvas 自动叠加**半透明点击坐标高亮圈、目标元素高亮框（来自 `boundingBox`）与右上角时间戳徽章（如 `01:24`）**，压缩为合理分辨率（长边 ≤ 1280px，WebP/JPEG 82% 质量）用于发给多模态模型，同时本地保留原图供导出。

3. **Step 3：多模态 AI 结构化拆解（Vercel AI SDK 统一调度）**

   * 通过 **Vercel AI SDK**（`@ai-sdk/google`、`@ai-sdk/openai`、`@ai-sdk/xai`、`@ai-sdk/openai-compatible`）将以下上下文一次性（或按 5 分钟滑动窗口分片）发给模型：

     * **System Prompt**：根据用户选择的 `intentPreset`（Bug 走查 / 功能测试规格 / 体验优化）与用户追加的 `userGoalPrompt` 动态组装，强制要求输出符合 `zod` Schema 的结构化事项，严禁编造不存在的文件路径或报错。

     * **时间对齐事件剧本（Timeline Script）**：按时间轴交错排列的 `[00:12] 语音: "..."`、`[00:13] 点击: button "提交订单" (locator: getByRole('button', { name: '提交订单' }), component: CheckoutFooter -> src/components/CheckoutFooter.tsx:84)`、`[00:14] 网络错误: POST /api/order -> 500`。

     * **对应编号的标注关键帧图片列表**（`[IMG_01 @ 00:13]`, `[IMG_02 @ 00:29]`...）。

4. **Step 4：Side Panel 多轮对话与增量更新**

   * 初始拆解完成后，用户在 Side Panel 内继续多轮对话（例如：“把这份录屏改成给自动化测试 Agent 用的功能测试文档，加上每个步骤的前置条件和断言”）。

   * 对话 Agent 持有工具集（Tools）：`update_issue`、`merge_issues`、`delete_issue`、`request_extra_frame(timestampMs)`（**高阶能力：如果 AI 觉得某个时间点看不清，可主动调工具让 Offscreen 从本地视频里补抽该秒的高清帧再看一眼！**）、`generate_automation_test_doc`。

### 5.3 自定义模型配置中心（BYOK）与四级异构模态自适应路由引擎

为支持用户自由配置任意云端或本地模型（例如智谱 GLM-4.6V/5V-Turbo、Google Gemini、OpenAI/Codex、xAI Grok、DeepSeek、本地 Ollama 或自定义中转站），并彻底解决「不同模型对视频、多图、单轮图片上限与纯文本的能力差异」，系统必须内置以下两层架构：

#### 1. 自定义模型配置中心（Model Profile Registry）
* **自由配置字段**：支持新增/编辑/切换多个 `ModelProfile`，包含 `profileName`、`protocol`（`openai_compatible` / `google_gemini` / `openai_native` / `xai_grok`）、`baseUrl`、`apiKey`（本地安全保存，Ollama 可留空）、`modelId`（支持手填或点击「拉取 `/models` 列表」）、`customHeaders` 与 `extraBody`（如智谱的 `{"thinking": {"type": "enabled"}}`）。
* **一键预设模板**：内置智谱 GLM（`https://open.bigmodel.cn/api/paas/v4`，[GLM-4.6V 文档](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-4.6v)）、Google Gemini（[视频理解文档](https://ai.google.dev/gemini-api/docs/generate-content/video-understanding)）、OpenAI/Codex、xAI Grok（[REST API 文档](https://docs.x.ai/developers/rest-api-reference/inference)）、DeepSeek 与本地 Ollama，一键填充 Base URL 与默认能力标签。
* **能力探测与手动覆写（`ModelCapabilityProfile`）**：提供「连通性测试」并记录 `supportsNativeVideo`（`none` / `gemini_files_api` / `openai_video_url`）、`supportsMixedVideoAndImage`、`supportsMultiImage`、`maxImagesPerTurn`、`supportsNativeAudio`、`supportsStructuredOutput`（`json_schema` / `json_object` / `prompt_fallback`）与 `supportsToolCalling`。
* **MV3 跨域与最小权限方案**：所有对自定义 `baseUrl` 的请求统一由 Background Service Worker 代理转发（避免 Content Script 遇 CORS 拦截），并在用户保存新 `baseUrl` 时通过 `chrome.permissions.request` 仅申请该 Origin 的最小域名权限。

#### 2. 四级异构模态自适应路由方案（4-Tier Modality Router）

| 路由层级 | 适用模型与触发条件 | 核心处理机制与工程细节 |
| ----- | ----- | ----- |
| **Tier 1：原生视频直传** | Gemini（Inline `<100MB` 或 Files API `2GB/20GB`）或智谱 GLM-4.5V/4.6V/5V-Turbo 等支持 `video_url` 的模型，且用户开启「原生视频精细优先」 | **Gemini 路径**：短视频直传 Inline，长视频先调 Files API 换取 `fileUri` 供多轮对话复用。**GLM / OpenAI-Compatible 路径**：遵守智谱 [GLM-4.5V 文档](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-4.5v)「不支持同时理解文件、视频和图像」的互斥约束——请求体严禁混发 `image_url`，卡片截图由本地按返回时间戳反查截取；当录屏超过 `3 分钟` 或 `20 MB`（无公网 URL 时防 413/超时）则自动无缝降级至 Tier 2 并提示原因 |
| **Tier 2：关键帧图集 + 语音剧本（默认黄金方案）** | OpenAI/Codex、xAI Grok、长录屏下的 GLM/Gemini 及所有多图视觉模型（`maxImagesPerTurn > 4`） | 继承口喷鸡极致省 Token 范式：抽取带点击红圈、元素边框与时间戳角标的高清关键帧，配合时间对齐语音转写 + Playwright Locator + React/Vue 源码线索剧本分批送入；支持 `request_extra_frame(timestampMs)` 工具按需补抽帧 |
| **Tier 3：故事板拼图压缩（Contact Sheet）** | 单轮图片数受限（`1 <= maxImagesPerTurn <= 4`）的 VLM 或本地 Ollama Vision 模型 | Offscreen Canvas 自动将每 4–6 张关键帧按 `2×2` / `3×2` 网格拼接为带编号与时间戳标题栏的故事板大图，大幅减少请求图数同时保留完整时序；本地卡片与导出仍绑定单张高清原图 |
| **Tier 4：纯文本兜底（Text-Only Fallback）** | DeepSeek-R1、纯代码模型或无视觉能力的本地模型（`supportsMultiImage = false`） | 自动切换为纯文本高信息密度剧本（语音转写 + DOM 语义树/文案 + Console/Network 报错栈 + 源码路径），再由插件本地按时间戳自动将高清标注截图挂载回每条事项卡片，确保纯文本模型也能产出带图清单 |

## 6. 通用交付物引擎与可扩展模板协议

底层工作台提供**双视图渲染**（① **结构化清单视图**：适合逐条审核与跟进；② **自由图文文档视图**：适合 SOP、教程、评审报告、测试规格等连续文档），并支持用户自定义 Prompt 模板（Output Preset）或在多轮对话中任意重构结构。以下列出两个典型内置模板作为参考实现：

### 6.1 内置模板示例 A：面向 Coding Agent 的「录屏走查事项清单」

导出为 `WALKTHROUGH_ISSUES.md` + `screenshots/`（或一键复制到剪贴板），每条事项包含：

* 事项编号、标题、严重度、审核状态（默认仅导出 `confirmed` / `edited` 条目）

* **复现步骤**（带精确 URL、操作动作与元素定位器）

* **关键帧标注截图**（相对路径引用）

* **疑似代码位置**（明确区分「运行时探针实测路径」与「AI 推理猜测路径」，并附带 `console.error` 与失败接口详情）

* **用户原话溯源**（`> [01:15 - 01:28] "这个按钮点了没反应..."`）

### 6.2 内置模板示例 B：功能测试 / SOP / 竞品评审等通用图文文档（支持自定义）

当用户说明“此为功能测试，用于后续自动化测试 Agent 执行”时，生成 `AUTOMATION_TEST_SPEC.md` + `screenshots/` + `test-spec.json`，结构直接兼容 [**Playwright Test Agents**](https://playwright.dev/docs/test-agents) 的 Markdown Test Plan 规范及 [**Midscene.js**](https://github.com/web-infra-dev/midscene) / [**Stagehand**](https://www.browserbase.com/stagehand)：

* **测试元数据**：目标起始 URL、视口尺寸、测试账号/前置条件、环境变量占位符（绝不包含真实密码）。

* **分步骤可执行指令表**：每步同时提供：

  1. **自然语言动作描述**（供视觉 Agent 如 Midscene / Stagehand 理解）；

  2. **首选定位器与备选定位器**（如 `page.getByRole('button', { name: '确认下单' })` + CSS 兜底）；

  3. **操作前/后参考截图**（`./screenshots/step_03_before.png`、`./screenshots/step_03_after.png`）；

  4. **可验证的预期结果 / 断言（Assertion）**（如页面文案出现、URL 跳转、接口返回 200）。

## 7. 本地 Agent 分阶段实施路线图（Stage 0 – Stage 6）

> **给本地 Agent（Codex + `superpowers`）的执行纪律**：
>
> 1. 建议**每个 Stage 开启一个全新会话**执行，并将本规格书与仓库根目录 `AGENTS.md` 作为核心上下文锚点，防止长会话上下文退化。
>
> 2. 每个 Stage 遵循 `brainstorming（如需细化）→ writing-plans → TDD 实现 → 自动化验收与 code-review` 闭环。
>
> 3. 进入下一 Stage 前，必须通过当前 Stage 的**全部可验证验收标准**。

### Stage 0：开源版本核验、仓库 `AGENTS.md` 与架构 RFC

* **目标**：在线核验第 2 节所有开源库（WXT、Vercel AI SDK `@ai-sdk/google` / `@ai-sdk/openai` / `@ai-sdk/xai`、`antonmedv/finder`、`bippy` / `show-component` 源码定位机制、`@huggingface/transformers`、`idb`、`jszip`、`zod`）的最新稳定版本与兼容性，产出仓库根目录 `AGENTS.md` 与 `docs/architecture-rfc.md`。

* **关键决策核验**：

  * 确认 Chrome MV3 下 `chrome.tabCapture` + Offscreen + 麦克风权限引导页的完整授权闭环。

  * 确认所有拟引入依赖均为 MIT / Apache-2.0 / ISC，**零 GPL 依赖**。

* **验收标准**：`AGENTS.md`（明确目录约定、测试命令、代码规范、MV3 禁区）与 `docs/architecture-rfc.md` 落盘并通过人工评审。

### Stage 1：WXT 工程脚手架、核心 Schema 与质量门禁

* **目标**：初始化 WXT + React + TypeScript + Tailwind CSS 工程，配置 ESLint、Prettier、Vitest 单元测试与 Playwright 扩展加载烟雾测试；创建 `src/types/schema.ts`（完整 `zod` 数据契约）与 `src/storage/db.ts`（IndexedDB 封装 + 配额管理）。

* **验收标准**：

  * `pnpm dev` / `pnpm build` 生成合法 MV3 扩展包并可在 Chrome `chrome://extensions` 无报错加载。

  * `pnpm typecheck`、`pnpm lint`、`pnpm test` 全部通过；IndexedDB 读写与分片持久化单元测试覆盖率达标。

### Stage 2：MV3 录屏核心引擎（Offscreen + 双模式采集 + 防崩溃落盘）

* **目标**：实现 Service Worker 全局状态机 + Offscreen Document 录制引擎，打通：

  * 当前标签页录屏（`tabCapture`）+ 独立麦克风权限引导页 + `AudioContext` 混音（网页回放不静音 + 独立纯净人声轨）；

  * 桌面软件 / 全屏录屏（`getDisplayMedia`）；

  * 暂停 / 继续 / 完成 / 取消完整状态流转，每 5 秒切片写入 IndexedDB；

  * 模拟 Service Worker 休眠后从 `chrome.storage.session` 恢复状态。

* **验收标准**：

  * 可完整录制 1 分钟以上带麦克风人声与网页声音的视频，支持中途暂停/继续，结束后可在 Side Panel 回放完整音视频且音画同步。

  * 录制中强制重载 Service Worker 或刷新被测网页，已录制分片不丢失且状态机可优雅收尾。

### Stage 3：人体工程学悬浮 UI、屏幕标注与网页深度探针

* **目标**：

  * 使用 WXT `createShadowRootUi`（纯 `px` 单位）实现底部悬浮控制胶囊（呼吸灯、实时麦克风波形、打点、临时画笔、暂停、完成、带二次确认的取消、拖拽磁吸、静默半透明态、点击波纹、实时字幕占位条）。

  * 实现 Isolated World 事件采集器（`finder` + Playwright 语义定位器 + 密码框强制脱敏 + 忽略插件自身 UI 点击）。

  * 实现 Main World 源码与异常探针（支持 React 18 `_debugSource`、React 19 `_debugStack` + Source Map 解析、Vue 组件路径、`console.error` 与失败 `fetch/XHR` 拦截）。

* **验收标准**：

  * 在任意主流复杂网页（含自定义根字体大小网站与深色模式网站）注入悬浮胶囊，样式零错乱、零宿主 CSS 污染。

  * 在本地 React 19 / Vue 3 测试页点击组件并触发一个模拟控制台报错与 500 接口，探针能准确记录 `timestampMs`、`playwrightLocator`、组件名、原始文件路径与行号、报错信息。

### Stage 4：语音转写双轨引擎与关键帧自动抽图标注

* **目标**：

  * 实现统一 ASR 适配层：支持云端 Whisper / Groq / Gemini Audio（带时间戳）+ 可选的浏览器端本地 `@huggingface/transformers` WebGPU Whisper 离线转写；录制中接入轻量实时字幕预览，录制后完成高精度对齐转写。

  * 实现浏览器端 Offscreen Canvas 关键帧抽取器与视觉标注器（按事件/打点/帧差法抽帧，自动叠加点击高亮环、元素边框与时间戳角标，同时保留原图与压缩图）。

  * 实现录制前/上传前本地正则隐私脱敏模块（手机号、邮箱、Token、银行卡）。

* **验收标准**：

  * 给定一段 2 分钟中英混说录屏，能在合理时间内产出带精确时间轴的转写段落与去重后的标注关键帧。

  * 断网或 API 报错时，原始音视频完整保留在 IndexedDB，UI 提供明确错误提示与重试按钮。

### Stage 5：多模态 AI 引擎（Gemini / Codex-OpenAI / Grok）与 Side Panel 多轮对话工作台

* **目标**：

  * 集成 Vercel AI SDK（`@ai-sdk/google`、`@ai-sdk/openai`、`@ai-sdk/xai`、`@ai-sdk/openai-compatible`），在设置页提供多 Provider API Key 配置与连通性测试。

  * 实现「时间对齐事件剧本 + 标注关键帧 → 结构化 `WalkthroughIssue[]`」流式拆解管线。

  * 构建 Side Panel 完整工作台：处理进度条、事项卡片列表、低置信度高亮、**全键盘极速审核流（`J/K/Enter/X/E/Space`）**、截图二次涂鸦/马赛克打码弹窗，以及支持 Tool Calling（含 `request_extra_frame` 补抽帧与就地修改事项）的**多轮多模态对话区**。

* **验收标准**：

  * 分别使用 Gemini / OpenAI / Grok（或兼容端点）完成一次真实录屏走查的拆解；低置信度条目正确标黄。

  * 在多轮对话中输入“这是功能测试，生成给自动化测试 Agent 用的带截图文档”，AI 能准确转换为测试步骤、定位器、参考截图与预期断言结构。

### Stage 6：下游交接导出协议、端到端实测与打包发布

* **目标**：

  * 实现 4 种导出形态：① 一键复制给本地 Coding Agent 的 Markdown 指令；② 含 `AUTOMATION_TEST_SPEC.md` + `test-spec.json` + `screenshots/` 的 `.zip` 自动化测试 Agent 交接包；③ 含 `WALKTHROUGH_ISSUES.md` + `screenshots/` 的 Bug 走查包；④ 单文件内嵌 Base64 截图的独立 HTML 报告。

  * 完成端到端真实走查回归测试（至少覆盖：常规网页 Bug 吐槽、React/Vue 本地开发项目源码定位、桌面软件窗口录屏、功能测试转自动化测试文档 4 个完整场景）。

* **验收标准**：

  * 导出的 `.zip` 解压后，Markdown 内所有截图路径 100% 有效，且仅包含人工审核通过（或明确标注状态）的事项。

  * 将导出的 `AUTOMATION_TEST_SPEC.md` 直接喂给本地自动化测试 Agent（如 Playwright / Codex），能够无需人工二次解释即理解测试流程与定位目标。

## 8. 关键工程深坑与 MV3 避坑清单（本地 Agent 必读）

1. **React 19 源码定位失效坑**：切勿只写 `fiber._debugSource`，React 19 已将其移除；必须参照 [`sidorares/show-component`](https://github.com/sidorares/show-component) 解析 `fiber._debugStack` 并通过页面 Source Map 还原真实文件与行号，无法解析时优雅降级为组件名 + DOM 定位器。

2. **Offscreen 无法直接弹麦克风授权窗**：Chrome 禁止在隐藏的 Offscreen Document 中触发 `getUserMedia` 权限弹窗。必须在用户首次开启麦克风时，于可见的 Side Panel 或独立扩展引导页完成授权，获得 `granted` 权限后，Offscreen 才能静默调用麦克风。

3. **Shadow DOM 中的 `rem` 陷阱**：Tailwind CSS 默认使用 `rem`，而 `rem` 依赖宿主网页的 `<html>` 字体大小。如果目标网页设置了 `html { font-size: 62.5% }`，悬浮胶囊会瞬间缩小变形。解决方案：对悬浮胶囊的样式打包使用 PostCSS `rem-to-px` 插件（或纯 `px` 自定义变量）彻底锁死物理视觉尺寸。

4. **跨域 `iframe` 与受保护页面**：Chrome 禁止向 `chrome://`、`chrome-extension://` 及 Chrome Web Store 页面注入 Content Script；遇到这些页面时，应自动平滑提示用户切换至「桌面窗口/全屏录屏模式」继续录制，而不是静默报错崩溃。

5. **长录屏内存溢出（OOM）**：严禁把所有 `MediaRecorder` 产出的 `Blob` 全堆在 JS 内存数组中直到结束！必须设置 `timeslice = 5000`（每 5 秒触发 `ondataavailable`），立即异步写入 IndexedDB 并释放内存引用。

6. **模型防幻觉底线**：在所有多模态 System Prompt 中强约束——**若探针未捕获到源码路径，必须将 `filePath` 置空并在 `reason` 中标明“基于画面/接口推测”**，绝不允许模型凭空捏造一个看似合理的 `src/pages/Order.tsx:42` 误导后续 Coding Agent。
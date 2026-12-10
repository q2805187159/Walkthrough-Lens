# Walkthrough Lens 正式产品升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**　用户完成录制后即可用选定模型和模板一次完成转写、抽帧、证据关联和流式整理，随后审核、编辑、对话或安全导出。

**架构**　沿用 Background 状态机与 BYOK 代理、独立媒体文档、IndexedDB 和现有模态路由。用可取消的工作台请求、统一截图读取契约和持久化完成回执串起 Popup、胶囊、设置与侧栏。

**技术栈**　WXT 0.21.5、Chromium MV3 ≥116、React 19、TypeScript、Tailwind v4、Zod、idb、Vitest、Playwright。Batch 1 拟引入 `lucide-react`、`marked`、`dompurify`。

**规格**　以 2026-12-01 用户提供的「精确工程规格」§0–§4 为本轮验收依据，并执行 [AGENTS.md](../../../AGENTS.md)、[架构 RFC](../../architecture-rfc.md) 和 [上游产品规格](../../walkthrough_extension_agent_spec.md) 中适用的契约。

## 当前仓库核对

| 区域 | 当前证据 | 计划覆盖 |
| --- | --- | --- |
| AI 整理 | [workbench.ts](../../../src/background/workbench.ts#L143) 在构建媒体窗口前生成提示词。工具后续轮沿用原媒体。 | 1.3–1.5 |
| 协议及错误 | [workbenchTransport.ts](../../../src/background/workbenchTransport.ts#L157) 将工具与假的输出 Schema 混发。[modelProxy.ts](../../../src/background/modelProxy.ts#L47) 使用 25 秒超时。 | 1.2、1.4–1.5 |
| 截图及导出 | [Workbench.tsx](../../../entrypoints/sidepanel/Workbench.tsx#L183) 保存另一个截图记录并在渲染中创建 Blob URL。[images.ts](../../../src/export/images.ts#L48) 已兼容部分旧标注副本。[ExportControls.tsx](../../../entrypoints/sidepanel/ExportControls.tsx#L123) 默认复制内嵌图。 | 2.1–2.4 |
| 录制 | [Popup](../../../entrypoints/popup/App.tsx#L57) 在用户手势下获取 tab stream ID。[胶囊](../../../src/probe/capsule-ui.ts#L150) 有静态字幕。[内容入口](../../../entrypoints/capsule.content.ts#L238) 已有导航恢复。历史实测涵盖全屏，Windows 具体应用窗口验收仍缺证据。 | 1.6、3.1–3.4、5.1、6.2 |
| 设置 | [设置页](../../../entrypoints/options/App.tsx#L128) 将编辑、授权、保存和模型探测放在同一组件。能力和请求定制依赖 JSON。[AnalysisPanel](../../../entrypoints/sidepanel/AnalysisPanel.tsx#L81) 的 Gemini ASR 预设缺当前账号与请求协议的实测。 | 1.6、4.1–4.4 |
| 工作台 | [App.tsx](../../../entrypoints/sidepanel/App.tsx#L108) 分别挂载处理与工作台。[sessionProcessor.ts](../../../src/media/sessionProcessor.ts#L36) 已提供转写、抽帧和产物替换基础。[Workbench.tsx](../../../entrypoints/sidepanel/Workbench.tsx#L59) 硬编码模型，事项、对话及文档共用大组件。 | 5.1–5.5 |
| 交付 | [现有 E2E](../../../e2e) 覆盖录制、处理、模型、工作台和导出。两处直接按 v2 打开数据库，旧导出验收期望另存标注副本，现有对比截图也有隐藏控件生成的基线。 | 2.1、2.4、6.1–6.3 |

核对基于分支 `codex/stage3-capsule-probe`、HEAD `2af4412` 和当前未提交的 Stage 4–6 文件。实跑基线得到 46 个测试文件、520 个单测通过，通过类型检查和 lint，178 个运行时依赖通过现有许可证门禁。旧截图与 E2E 报告属于历史证据。实施首批前，对当前工作区建立本地可复现快照和界面截图基线，记录已跟踪及未跟踪文件、依赖、浏览器版本和快照 SHA。实施分支从该基线派生，保留原工作区改动。快照排除密钥、录屏数据和本地运行产物。

## 全局约束（Global Constraints）

- 按 Batch 1–6 顺序集成，每批一个独立提交。子任务按 RED → GREEN → 重构 → review 执行。每批集成者修复审查问题后运行全部门禁。记录失败断言、成功命令、SHA、用例及剩余实测项，使用 [进度台账](2026-12-01-product-hardening.progress.md)。
- 各子任务先按其 RED 断言写测试，运行该任务末尾列出的针对性命令，记录旧代码的行为失败。最小实现后再用同一命令验证退出 0。下文的验收点和测试命令按同一顺序使用。
- 维持 AGENTS §5–§7 的装配和许可门禁。所有跨上下文消息先验证 Zod、来源及 session 所有权。Background 入口只绑定真实 Chrome API。路由和装配可用 fake-browser 驱动。密钥只从受信上下文读取，媒体 Blob 只入 IndexedDB。所有输出继续执行现有导出前隐私检查。
- 新增运行时依赖选择 MIT、Apache-2.0 或 ISC 许可分支，锁版本前核对 registry、上游 tag LICENSE、传递依赖及公告。每批保留既有单测及行为覆盖。规格明确修改的行为同步更新既有断言。单组件目标 ≤250 行。UI 迭代运行 `visual-verdict`，覆盖亮色、暗色、系统主题、WCAG AA 4.5:1、键盘访问和窄侧栏。
- 脱敏默认开启。原生视频沿用 RFC 的用户显式选择、目标和体积确认、同 Profile 降级。GLM 仅用用户提供的受支持公网视频 URL，独占视频请求。分离云 ASR 与模型职责，采用用户保存的连接和原点权限。
- 所有批次从干净的上批集成 SHA 执行下列顺序，命令均需退出 0。E2E 在 build 之后运行并保留失败证据。提交只 stage 本批明确归属的文件，按 Lore 模板写意图、上下文及 `Tested` / `Not-tested` 等适用 trailers。修复审查反馈后重跑相关测试和批次门禁。

```powershell
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm license:check
pnpm test:e2e
```

## 优先审查点（Review Focus）

1. 上游 30 秒无响应头、SSE 中断、用户停止时均可恢复，且无晚到写入。见 1.5、5.2、6.1。
2. 同一截图先打码再重抽、补帧或导出，所有用户可见输出继续选中合成图。见 2.1–2.4。
3. 在取消倒计时、拒绝系统选窗、切页或拔掉指定麦克风时，媒体资源和录制状态能正确收尾。见 3.1–3.4。
4. 结束、侧栏先挂载、SW 冷启动、切换会话和恢复并发时，回执只消费一次，自动流程始终使用正确会话。见 5.1–5.2。
5. 恶意或错误的模型输出、Markdown、相对路径和出网配置均保留用户可见的结果与可定位错误，数据写入和权限保持在对应会话与原点。见 1.2–1.5、2.3、4.1、5.3–5.5。

## Batch 1 · 协议修复、流式底座、设置及清单

### 1.1 核验并引入图标与 Markdown 依赖

**文件**　`package.json`、`pnpm-lock.yaml`、`docs/architecture-rfc.md` §3.1/附录 B、`src/shared/licenseCheck.ts`、`tests/license-check.test.ts`。

- [ ] 核对 npm 的 latest、候选 tag、license、传递依赖与上游许可证文件。现有依赖清单缺 `lucide-react`，按 RFC 基线复核后锁定。[Marked 许可证](https://github.com/markedjs/marked/blob/master/LICENSE) / [DOMPurify 包声明](https://github.com/cure53/DOMPurify/blob/main/package.json)。
- [ ] **RED**　核验审计器的现有 OR 判定，用许可证单测覆盖 DOMPurify 声明的 `(MPL-2.0 OR Apache-2.0)` 选用 Apache-2.0 分支，维持既有 jszip 与构建工具例外。单独核查新增运行时依赖的清单，确保没有依赖 MPL 运行时豁免的包。运行 `pnpm test tests/license-check.test.ts`。
- [ ] **GREEN**　同步 RFC 矩阵与依据，安装上述依赖的经核验版本，复跑单测与 `pnpm license:check`。Markdown 渲染入口在 2.3 落地。

### 1.2 超时、可取消请求与真实上游错误

**文件**　`src/types/schema.ts`、`src/background/modelProxy.ts`、`src/background/geminiVideo.ts`、`src/privacy/redactor.ts`、`tests/model-proxy.test.ts`、`tests/gemini-video.test.ts`。

**接口**　`ModelProfile.timeoutMs?: number`。默认常量 `180_000`，整数范围 `15_000..300_000`。模型列表/探测各用 `20_000`。请求选项携带 `signal?: AbortSignal`，供完成、流式及 Gemini 视频准备共享取消。

- [ ] **RED**　旧 Profile 解析成功且请求取 180s。表驱动覆盖 14,999、15,000、300,000、300,001，以及列表/探测 20s。上游 JSON、纯文本、空响应和截断体均有可读错误。错误样本同时包含当前 API Key、自定义认证头、URL token，断言它们不出现在可见反馈。
- [ ] **GREEN**　读取有界错误体，提取 `error.message`、`message`、`detail` 后先脱敏再传递。401 提示核对密钥，404 提示模型 ID 或 endpoint，413 提示切关键帧，429 提示限流/余额。保留状态供既有路由判断。区分主动取消、超时、权限和传输错误。保持目标 origin 绑定，阻止携带凭据的跨 origin 重定向。探测用真实耗时。
- [ ] 复跑 `pnpm test tests/model-proxy.test.ts tests/gemini-video.test.ts`。确认取消贯穿等待响应头、读取响应体和文件上传/查询阶段。

### 1.3 每个请求窗口的关键帧索引（Bug 1）

**文件**　`src/background/workbench.ts`、`src/background/workbenchTransport.ts`、`src/media/contactSheet.ts`、`tests/workbench-service.test.ts`、`tests/workbench-transport.test.ts`。

**接口**　`WorkbenchAttachment` 持有实际发送 Blob 与一个或多个 `FrameReference`（`id, timestampMs, source`，拼图附 cell）。`buildPrompt` 消费当前窗口已确定的附件，分别产生 system 和 user 文本。

- [ ] **RED**　每个窗口解析真实请求体，核对图一/图二与 `[IMG_01] id=… time=MM:SS (…ms) source=click|mark|annotation|scene` 逐图对应。Tier 3 每张实际拼图只有一个附件序号，附各格原帧索引。无图轮次只提供可用文本证据，截图交给本地时间关联。
- [ ] **GREEN**　附件顺序确定后再建索引。System 指示清单从当轮真实 ID 选 1–3 张（可用时），文档就地写 `![简短说明](screenshot:<frame.id>)`，证据路径与报错只能来自输入。校验产物中的模型引用，再由本地关联补足缺图结果。OpenAI-Compatible 使用 system 消息，Gemini 使用 `systemInstruction`。
- [ ] 复跑 `pnpm test tests/workbench-service.test.ts tests/workbench-transport.test.ts tests/modality-router.test.ts`。覆盖窗口重排、单图、拼图、零图和 session 外 ID。

### 1.4 真实工具回合与补帧（Bug 2–3）

**文件**　`src/background/workbench.ts`、`src/background/workbenchTransport.ts`、`src/ai/workbenchTools.ts`、`src/ai/structuredOutput.ts`、`tests/workbench-service.test.ts`、`tests/workbench-transport.test.ts`。

**接口**　`completeWorkbenchToolTurn` 返回 provider 原始 assistant/model 消息及标准化调用。后续请求消费原消息、按调用 ID 关联的工具回执以及符合容量的当前附件。

- [ ] **RED**　工具请求只有对应协议的工具配置和消息体，无伪 `response_format` 或 Gemini 伪 JSON 配置。断言真实 `role: 'tool'` / `tool_call_id`，或 Gemini `functionResponse` 与原 model parts（包括原有签名）。补帧断言后续请求新增可解码的正确图片字节和 `[IMG_EXTRA] id=… time=MM:SS`，且遵守 0、1、N 图限制。
- [ ] **GREEN**　OpenAI-Compatible 工具轮用 `tool_choice: 'auto'`。Gemini 用 `tools.function_declarations`。从 IndexedDB 读取回执 ID 对应的本会话压缩图，去重并为新图留容量，按实际发出的媒体重建索引。GLM 后续图像回合剥离所重放消息中的视频部分。没有图像能力时给工具结果附不可传图的说明。校验参数、限制调用及轮数，所有宣布的调用都返回匹配 ID 的成功或错误结果。
- [ ] **GREEN**　仅带结构化目标的无工具调用使用相应 Schema 配置。兼容裸 JSON、围栏 JSON 和自然语言。先解包旧 `{result}`，再要求 `ModelOutputSchema` 至少含一个有效字段，防止全可选 Schema 误吞正文。对新事项分配后台 ID，探针实测来源必须由本地证据印证。过滤 `extraBody` 中由 transport 管理的保留字段，防止恢复工具/Schema 冲突。
- [ ] 复跑 `pnpm test tests/workbench-service.test.ts tests/workbench-transport.test.ts tests/workbench.test.ts`。覆盖同名多工具、坏参数、旧包裹、图像上限与 GLM 视频互斥。[OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat/create) / [Gemini 函数调用](https://ai.google.dev/gemini-api/docs/function-calling)。

### 1.5 SSE、Port、停止与重连（Bug 4）

**文件**　新增 `src/shared/workbenchStreamProtocol.ts`、`src/background/workbenchStream.ts`、`src/background/workbenchSse.ts`、`entrypoints/sidepanel/hooks/useWorkbenchStream.ts`、`tests/workbench-stream.test.ts`、`tests/workbench-sse.test.ts`。修改 `entrypoints/background.ts`、`src/background/wiring.ts`、`modelProxy.ts`、`workbenchTransport.ts`、`workbench.ts`、`e2e/70-stage5-workbench.spec.ts`。

**接口**　`wl/workbench-stream` 接收带 `requestId` 的 start、abort 和活动心跳。输出 `status | reasoning_delta | text_delta | tool_start | tool_done | done | error`，每条附 `requestId` 和 `sessionId`，每次调用只发一个终态。

- [ ] **RED**　模拟 UTF-8 跨块、CRLF、SSE 多行、`[DONE]`、Gemini candidate parts、OpenAI `delta.content` / `reasoning_content`、分段工具参数、供应商错误和半包断线。Playwright transport fixture 先静默至少 35s，再分批返回文字。
- [ ] **GREEN**　OpenAI-Compatible 用 `stream: true`，Gemini 用 `streamGenerateContent?alt=sse`。聚合完成后按 1.4 解析，区分结构化进度和可展示正文。仅在识别为不支持 SSE、且尚无工具或业务副作用时允许同 endpoint 非流式重试。
- [ ] **RED**　在 `tests/workbench-stream.test.ts` 加 `does not commit item or document changes after stop or final-turn error`。分别在工具执行后 abort、最终轮报错及期间人工编辑三种情况下，比较前后的事项/文档存储快照与 revision。
- [ ] **GREEN**　用真实 `runtime.onConnect` 装配 Port，校验扩展页来源和请求归属。请求存活时由打开的可信客户端发送心跳，断开时释放 reader 和 controller。停止按钮发送 abort，取消可取消工序。事项与文档工具先在该请求的会话快照暂存，完整轮成功且 revision 匹配时经一个事务提交。取消、断线和失败丢弃暂存操作。独立补帧可以作为图库素材保留，其归属与副作用记录在回执中。断线 UI 恢复可重试状态，以请求 ID 拒绝重放。
- [ ] 真机验证无 DevTools 的 35s 及长静默请求。Chrome 会统计 Port **消息**，并列出 fetch 响应头超过 30 秒的独立终止条件。若实测该条件仍打断请求，先更新 RFC §8.3/R15，再以受信、隔离的扩展文档承载长 HTTP 请求，Background 继续管理密钥读取、目标授权、请求生命周期和结果写入。覆盖延迟、取消及关闭文档清理，凭据仅随一次受控请求进入传输层。[Chrome SW 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)。
- [ ] 复跑 `pnpm test tests/workbench-stream.test.ts tests/workbench-sse.test.ts tests/wiring.test.ts` 及该 E2E。现有工作台先从此 Hook 接通整理和多轮，Batch 5 复用。

### 1.6 偏好存储、清单及命令

**文件**　新增 `src/storage/settings.ts`、`tests/settings.test.ts`。修改 `src/storage/modelProfiles.ts`、`src/shared/protocol.ts`、`src/background/router.ts`、`src/background/wiring.ts`、`entrypoints/background.ts`、`entrypoints/options/index.html`、`wxt.config.ts`、`scripts/verify-build.mjs`、`entrypoints/sidepanel/AnalysisPanel.tsx`。

- [ ] **RED**　空存储、旧脱敏布尔值 false、旧模型资料、首个可用自定义模型设默认、删除默认模型及并发写入各有用例。对构建产物断言 `options_ui` 和三个快捷键。装配测试验证开始/完成、暂停/继续、打点进入当前会话，错误状态不起新录制。
- [ ] **GREEN**　实现 `getSettings(storage?)`、`updateSettings(patch, storage?)`，复用 `KeyValueStorage`。保存 `defaultModelProfileId?`、`defaultOutputTemplateId = builtin:walkthrough-review`、`preferredMicDeviceId?`、`countdownEnabled = true`、`liveCaptionEnabled = true`、`autoOpenSidePanelOnFinish = true`、`autoProcessOnFinish = prompt_first`（另支持 `auto`）、`privacyRedactionEnabled = true`、`retentionDays = 7`、`theme = system`、`localRepoRootPath?`。ASR 存 `mode, preset, baseUrl, modelId, apiKey?, profileId?`，mode 支持 `cloud/reuse_profile/local_whisper`，preset 支持 `openai/groq/zhipu/gemini/custom`。Workbench 优先选可用默认连接，缺连接时给设置入口。
- [ ] **GREEN**　共享 ASR 预设使用 `whisper-1`、`whisper-large-v3-turbo`、`glm-asr` 和支持音频的 `gemini-3.5-flash-lite`，分别按其协议请求，保留用户已保存的模型 ID。Google 官方已列出 `gemini-3.5-transcribe`，且自 2026-12-01 起将 2.5 Flash API 请求重路由到 3.5 Flash-Lite。共享默认值直接采用后者，Batch 4 与 6 用实际音频调用验证。[Gemini 模型迁移](https://aistudio.google.com/docs/deprecations) / [Gemini 3.5 Transcribe](https://aistudio.google.com/docs/models/gemini-3.5-transcribe) / [Gemini 3.5 Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) / [智谱 GLM-ASR](https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-asr) / [Groq ASR](https://console.groq.com/docs/speech-to-text)。
- [ ] **GREEN**　WXT options 元数据和 `wxt.config.ts` 组合产出 `{ page: 'options.html', open_in_tab: true }`。注册 `toggle-recording=Alt+Shift+R`、`toggle-pause=Alt+Shift+P`、`mark-moment=Alt+Shift+M`。Background 绑定 `onCommand` 后复用路由、状态机和持久化打点路径。Chrome 对系统全局的默认键另有限制，这三组键作为浏览器默认，设置中引导用户手动绑定系统全局键。[Chrome Commands scope](https://developer.chrome.com/docs/extensions/reference/api/commands#scope)。
- [ ] 复跑 `pnpm test tests/settings.test.ts tests/presets.test.ts tests/wiring.test.ts tests/analysis-protocol.test.ts`，执行本批门禁并提交 `fix: repair multimodal workbench protocol and streaming`。

## Batch 2 · 截图编辑、数据库 v3 与导出

### 2.1 同 ID 持久化与旧数据兼容

**文件**　`src/storage/db.ts`、`src/types/schema.ts`、`src/media/keyframeExtractor.ts`、`src/export/images.ts`、现有数据库和处理测试。新增 `tests/screenshot-annotations-storage.test.ts`。

**接口**　`ScreenshotRecord.annotated?: Blob` 和 `annotationOps?: AnnotationOp[]`。操作由 `rect | arrow | pen | mosaic` 区分，点位采用原图自然像素。 `saveScreenshotAnnotation(storage, sessionId, screenshotId, edit)` 在同一行提交合成图与操作，`edit = null` 清除这两个字段。

- [ ] **RED**　真实 v2 fixture 升级 v3，比较旧主键、音视频分片、事项、文档及截图原始字节。相同 ID 连续保存后只有一行，跨会话、缺失和已删除记录拒写。旧 `annotationOf` 链在预览/导出中继续选到旧合成图。
- [ ] **RED**　在 `tests/screenshot-annotations-storage.test.ts` 加 `clears migrated annotation aliases without restoring them on reprocessing`。覆盖 v2 副本 → v3 同 ID 编辑 → 还原 → 重抽 → 导出，断言旧别名与旧/新帧引用解析一致。
- [ ] **GREEN**　v2→v3 保持现有 stores 和索引。在会话与截图的同一事务更新。首次写入兼容历史别名，记录已采用主记录的读取语义，主记录清空后仍解析至该记录的原图展示版本。旧合成图可作为平面编辑底稿，已有像素无法逆推为笔划。重抽关键帧和同源补帧以稳定源身份去重，保留已标注或仍被引用的帧。编辑器撤销和还原走同一更新入口。当前 DB 的 E2E 读取去掉硬编码版本，v2 迁移夹具保留版本号。
- [ ] 复跑 `pnpm test tests/screenshot-annotations-storage.test.ts tests/session-processor.test.ts tests/export-images.test.ts`。

### 2.2 双层 Canvas 编辑器（Bug 5）

**文件**　新增 `src/media/screenshotAnnotations.ts`、`entrypoints/sidepanel/components/ScreenshotEditorModal.tsx`、`tests/screenshot-annotations.test.ts`。接入 `entrypoints/sidepanel/Workbench.tsx` 和 `e2e/80-stage6-export.spec.ts`。

- [ ] **RED**　用已知 RGBA 像素断言 10×10 分块均值、边缘块、反向拖选、图外裁剪、重叠操作顺序和区域外像素。E2E 用鼠标连续画框、箭头、画笔和马赛克，撤销一笔后保存，重开可编辑，清空回原图。
- [ ] **GREEN**　底层绘制原图及已提交的操作，顶层绘制当前指针预览。按显示尺寸映射至自然像素，使用 Pointer Capture。按顺序重放红框、红箭头、荧光红画笔、真实均值马赛克，每块读底层已合成像素。保存导出自然分辨率 PNG/WebP，通过 2.1 写当前记录。清除固定黑框及旧副本保存逻辑。弹窗提供原图还原、撤销、键盘焦点管理和保存失败提示。
- [ ] 复跑 `pnpm test tests/screenshot-annotations.test.ts tests/screenshot-annotations-storage.test.ts`。build 后运行 `pnpm test:e2e e2e/80-stage6-export.spec.ts`。

### 2.3 统一截图、Markdown 渲染和离线报告

**文件**　新增 `src/shared/screenshotPresentation.ts`、`src/shared/reportMarkdown.ts`、`entrypoints/sidepanel/hooks/useBlobUrl.ts`。修改 `Workbench.tsx`、`AnalysisPanel.tsx`、`src/background/workbench.ts`、`src/media/contactSheet.ts`、`src/export/images.ts`、`src/export/htmlReport.ts`、`tests/export-{images,html,security,archive}.test.ts`。

- [ ] **RED**　将同图的原始、压缩、合成 Blob 设为不同字节，验证卡片、预览、故事板、模型关键帧、HTML 和 ZIP 均取 `annotated ?? compressed ?? original`，旧别名兼容，无同源敏感原图入包。对 Markdown 标题、表格、列表、引用、代码块、截图 ID 和 XSS 输入分别断言。
- [ ] **GREEN**　`getPresentationBlob(frame)` 定义优先顺序，列表、导出和预览共用旧别名解析。Blob URL 在 Effect 或持有明确生命周期的缓存中创建，替换/卸载时 revoke。原图保留给编辑器和本地素材检查。Markdown 用 1.1 依赖编译及净化，经安全的 `screenshot:` 引用解析插图。HTML 复用已准备图像，完善报告布局，添加可键盘关闭的离线灯箱，CSP 继续阻断远程请求。标注覆盖输出截图相应像素，原录屏仍由本地管理。
- [ ] 复跑 `pnpm test tests/export-images.test.ts tests/export-html.test.ts tests/export-security.test.ts tests/export-archive.test.ts`。

### 2.4 两种复制模式（Bug 6）

**文件**　`entrypoints/sidepanel/ExportControls.tsx`、`src/export/markdown.ts`、`src/export/images.ts`、`src/export/archive.ts`、`tests/export-markdown.test.ts`、`e2e/80-stage6-export.spec.ts`。

- [ ] **RED**　默认动作和 `Ctrl+Shift+C` 得到 `[截图 IMG_01 · 00:13](./screenshots/IMG_01.png)`，名称与 ZIP 一致，包含步骤、预期结果、定位器和路径，剪贴板值无 `data:image`，默认路径无图像转码。显式「复制含内嵌 Base64 图片的 Markdown」使用合成图。验证外来 Markdown 的内嵌图片不能绕过默认模式。
- [ ] **GREEN**　从轻量元数据分配稳定文件名，ZIP 与相对链接复用命名，默认复制直接使用 `files` 模式，显式操作才准备数据 URL。保留缺帧可读反馈和隐私检查。更新旧文件名及「标注副本」E2E 为当前 ID 和真实像素断言。
- [ ] 复跑 `pnpm test tests/export-markdown.test.ts tests/export-archive.test.ts tests/export-security.test.ts`，执行本批门禁并提交 `fix: persist screenshot edits and protect exported images`。

## Batch 3 · Popup、录制胶囊与桌面窗口兜底

### 3.1 设备选择、测音与音轨资源

**文件**　`src/shared/protocol.ts` 的 `StartSessionSchema` 和引擎消息、`src/background/router.ts`、`src/media/audioPipeline.ts`、`src/media/recordingEngine.ts`、`src/media/offscreenWiring.ts`、`entrypoints/offscreen/main.ts`、`entrypoints/permissions/App.tsx`。新增 `entrypoints/popup/hooks/useMicrophoneMonitor.ts`。

- [ ] **RED**　指定设备透传至 `getUserMedia`，约束含 `deviceId: { exact }`、`echoCancellation: true`、`noiseSuppression: true`。模拟指定设备拔出后回退一次并提示，权限拒绝返回授权引导，取到部分流后失败均释放轨道。
- [ ] **GREEN**　新增 `micDeviceId?: string`，复用授权页，注入 `devicechange` 与 RMS 监听。授权已存在时 Popup 可测音并显示 12 格动态绿条，支持静音/测音切换。卸载、切设备或正式录制前释放测音设备。只有设备不存在或 exact 设备约束失败时尝试默认。以引擎事件反馈回退成功。
- [ ] 复跑 `pnpm test tests/protocol.test.ts tests/media.test.ts tests/recording-engine.test.ts tests/offscreen-wiring.test.ts tests/wiring.test.ts`。

### 3.2 360px Popup 与可取消倒计时

**文件**　`entrypoints/popup/App.tsx`、新增 `entrypoints/popup/components/{RecordingSetup,RecordingControls}.tsx` 和 `src/probe/recordingCountdown.ts`，修改 `entrypoints/capsule.content.ts`、`src/background/router.ts`、`src/media/recordingEngine.ts`、`src/style.css`，复用 `src/ai/outputTemplates.ts`。测试 `tests/popup-controls.test.ts`、`e2e/10-recording-flow.spec.ts`、`e2e/30-popup-controls.spec.ts`。

- [ ] **RED**　真实工具栏点击后完成 3–2–1 启动、Space 跳过、Esc 取消、停在数到二时切页、受保护页优先桌面。断言取消后无录制时钟、分片或 probe。测试模板与录前说明进入本次会话且模板偏好可恢复。
- [ ] **GREEN**　品牌状态、工作台、设置、两种模式、设备、模板和说明一屏完成。正在录制时显示等宽计时、模式、暂停/继续、翠绿「完成并整理」与内联取消确认。复用 Batch 1 选项、命令和默认值。
- [ ] **GREEN**　Chrome 的标签页 stream ID 在用户手势下取得，立即兑换成准备态流。确认后创建 recorder、累计媒体时间并启用采集。Esc/导航关闭准备态，清理流、倒计时和准备记录。优先在可注入标签页显示倒计时。受保护页和桌面模式在可见启动页承载。成功开录后关闭 Popup。[Chrome tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture#method-getMediaStreamId)。
- [ ] 复跑 `pnpm test tests/popup-controls.test.ts tests/recording-engine.test.ts tests/wiring.test.ts`。build 后运行上述 E2E，并用真实工具栏与快捷键复核用户手势。

### 3.3 胶囊、真字幕与跨页续挂

**文件**　`src/probe/capsule-ui.ts`、`entrypoints/capsule.content.ts`、新增 `src/media/liveCaption.ts`，修改 `src/media/offscreenWiring.ts`、`src/shared/protocol.ts`。测试 `tests/capsule-controller.test.ts`、`tests/wiring.test.ts`、`e2e/40-stage3-capsule-probe.spec.ts`。

- [ ] **RED**　测试顺序与键盘、打点持久化回执、暂停计时、拖动吸附、3 秒渐隐和悬停复原。模拟支持并返回字句、不可用、断权、暂停/静音、MPA/BFCache 下始终只有一个胶囊/识别实例。
- [ ] **GREEN**　Shadow DOM 固定 px，底部居中 20px，空闲透明度 0.78/悬停 1.0。换内联 SVG，按拖拽、红点 #EF4444/暂停 #F59E0B 与虚线、等宽计时、4 柱和静音、打点、临时标注、暂停、翠绿完成、取消排列。对应 `Alt+V/M/D/Shift+D/P/S`。打点回执显示 1 秒时间 Toast，临时标注松手截帧并 2.5 秒渐隐，取消录制超过 5 秒需内联确认。扩展覆盖层都标记 `data-walkthrough-ignore="true"`。
- [ ] **GREEN**　在受信媒体文档使用 `SpeechRecognition` 或前缀版本，按实际能力在已授权音轨上启用可验证的本地识别，最新一句通过受验证消息送给胶囊，可折叠。不可用、未出结果或出错时隐藏。停录、暂停、静音或切 session 时停止，复用 `requestStatus` 的 MPA 恢复和累计时钟。Web Speech 默认处理可能发送音频到外部服务，默认字幕采用本地模式以符合 BYOK 边界。[Web Speech API](https://webaudio.github.io/web-speech-api/)。
- [ ] 复跑 `pnpm test tests/capsule-controller.test.ts tests/wiring.test.ts tests/offscreen-wiring.test.ts`。build 后运行 `pnpm test:e2e e2e/40-stage3-capsule-probe.spec.ts`。

### 3.4 桌面窗口取流与可见采集页

**文件**　新增 `entrypoints/capture-picker/{index.html,main.tsx,App.tsx}`、`src/media/capturePickerWiring.ts`。修改 `src/background/{router,wiring,offscreenManager}.ts`、`src/media/{recordingEngine,offscreenWiring}.ts`、`scripts/verify-build.mjs`、RFC §5.8/R16。测试 `tests/wiring.test.ts`、`tests/recording-engine.test.ts`、`e2e/10-recording-flow.spec.ts`、`e2e/80-stage6-export.spec.ts`。

- [ ] **RED**　主链路保留当前全屏录制。模拟 Offscreen 无有效激活、用户取消/拒绝、麦克风拒绝和轨道意外结束，分别断言受限时打开可见页、用户取消时终止、已获取流释放，且不会出现两个 recorder。
- [ ] **GREEN**　保留能兑现系统选择器的 Offscreen 路径。失败归因为上下文限制时，选窗页在真实按钮手势下取流，同文档复用引擎录制、分片入库。初始化、所有权和恢复走现有状态机。选窗页可暂停/完成，关闭或系统停止共享会回收轨道并按既有规则保全可恢复分片。更新构建断言，受保护页提示桌面模式。选窗页完成同时接入 Batch 5 的手势交接契约。[屏幕捕获规格](https://w3c.github.io/mediacapture-screen-share/#dom-mediadevices-getdisplaymedia)。
- [ ] Windows 和 macOS Chromium 各亲自选择指定应用窗口和全屏，验证画面、播放、时长和同素材抽帧。另测权限拒绝、改选、关闭及跨应用焦点。测试记录系统、浏览器、OS 授权、选窗模式与结果。执行本批门禁并提交 `feat: improve recording setup and desktop capture`。

## Batch 4 · 独立设置中心

### 4.1 AI 模型连接与保存前验证

**文件**　拆分 `entrypoints/options/App.tsx`，新增 `components/SettingsNav.tsx`、`components/ModelConnectionsTab.tsx`、`components/ModelProfileForm.tsx`、`components/CapabilityFields.tsx`、`components/RequestOverrides.tsx`、`components/RoleBindings.tsx` 和 `hooks/useModelProfiles.ts`。修改 `src/storage/modelProfiles.ts`、`src/shared/analysisProtocol.ts`、`src/background/{wiring,modelProxy}.ts`、`src/style.css`。

**接口**　列表/探测消息从仅支持已存 ID 扩展为已存 ID 或已校验的稿件。列表接受空 Model ID，探测要求有效 ID。读取接口返回已去密的 `ProfileSummary`，角色按主模型、ASR、视觉拆解、推理整理绑定。

- [ ] **RED**　未保存草稿可用草稿 URL 拉取模型，可用其 Model ID 探测。覆盖空 ID 拉列表、权限拒绝、取消、同 origin 编辑留空沿用、换域名或端口后保留旧密钥及认证头的企图、编辑后晚到探测、超时边界、默认及删除修复。断言返回体无明文 Key 或认证头。表单 round-trip 保留旧能力及未触及的高级字段。
- [ ] **GREEN**　用四个左导航 Tab 承载设置。BYOK 提供 GLM-4.6V、GLM-5V-Turbo、Gemini 2.5 Pro、OpenAI GPT/Codex、xAI Grok、DeepSeek、Ollama、自定义兼容协议快捷预设。Gemini 2.5 Pro 标为旧版，给出当前替代与可编辑 ID，并根据 `/models`/官方支持表核验其他预设及真实协议。[Gemini 弃用时间表](https://aistudio.google.com/docs/deprecations)。
- [ ] **GREEN**　渲染连接名称、协议、Model ID 和默认星标。表单设置名称、协议、URL、带显示/隐藏的 Key、Model ID 及邻近的拉取按钮。能力卡完整支持视频 3 档、多图、混合视频图像、原生音频、工具、0–24 滑块、结构化输出 3 档、15–300 秒超时。保留旧已保存大于 24 的值，用户编辑该字段后按新范围保存。GLM 视频始终执行 Batch 1 互斥契约。
- [ ] **GREEN**　折叠区用 Headers KV 行、智谱 thinking 开关和带即时校验的可选 Extra Body JSON，关联项编辑同步，保留其它字段。已保存凭据掩码显示，密钥明文切换针对用户新输入。沿用凭据需精确匹配 origin。保存前探测显示实际耗时、已测能力和 1.2 错误，结果仅回填对应草稿 revision。权限由可见页面真实手势申请，Background 校验可信设置页、消息和 origin，声明能力与探测证据分别存取。
- [ ] 复跑 `pnpm test tests/model-proxy.test.ts tests/presets.test.ts tests/settings.test.ts tests/analysis-protocol.test.ts tests/wiring.test.ts`，build 后跑 `pnpm test:e2e e2e/60-model-profile-options.spec.ts`。

### 4.2 ASR 默认配置与离线缓存

**文件**　新增 `entrypoints/options/components/AsrSettingsTab.tsx`，修改 `src/background/analysisCloud.ts`、`src/shared/analysisProtocol.ts`、`src/asr/{cloud,localWhisper}.ts`、`src/storage/settings.ts`、`entrypoints/sidepanel/AnalysisPanel.tsx`。

- [ ] **RED**　保存后重开能复用三种模式。全新安装默认本地 Whisper，已有设置继续生效。重新处理走已保存默认值，单次高级覆盖只影响本次。复用模型时已删除/无权限/无对应能力有明确状态。用中性短语音夹具对预设 adapter 执行实际转写测试，断言模型名、协议、结果和脱敏错误。缓存部分下载不得显示「已缓存」。
- [ ] **GREEN**　三卡支持云端独立、复用主模型、纯本地 WebGPU Whisper。云端表单使用 1.6 真实预设及独立凭据，Background 按单次覆盖、已保存 mode 和 profile 绑定选源。复用时依次解析明确选定 profile、ASR 角色、默认主模型。管理缓存状态与清除，运行中避免破坏正在用的模型。沿用 WASM/现有回退契约。
- [ ] 复跑 `pnpm test tests/cloud-asr.test.ts tests/local-whisper.test.ts tests/analysis-protocol.test.ts tests/settings.test.ts`，在设置 E2E 验证刷新后重用。

### 4.3 录制、快捷键、隐私和清理

**文件**　新增 `entrypoints/options/components/RecordingPrivacyTab.tsx`、`src/background/storageMaintenance.ts`、`tests/storage-maintenance.test.ts`。修改 `src/storage/{db,settings}.ts`、`src/background/wiring.ts`、`entrypoints/background.ts`、`src/style.css`。

- [ ] **RED**　7 天截至边界、活动录制/处理保护、同时写入与删除、清空二次确认、清理后计数刷新、配额不可得均有用例。表驱动验证 `system/light/dark`，存储变化同步到三个入口。
- [ ] **GREEN**　提供倒计时、字幕、侧栏开关、自动或补一句的策略、主题、项目根路径与可读快捷键。显示 `commands.getAll()` 实际绑定，提供到扩展快捷键页面的入口或可复制地址。启用默认脱敏。读取 IDB 用量明细（若可用），否则显示带标签的扩展 origin 估算及配额。启动和手动入口共用按天级联清理。
- [ ] **GREEN**　设置清空确认明确列出录制、转写、截图、结果、偏好、连接、模板和 Whisper 缓存。只清除扩展拥有的键与 stores，活动任务结束后再清，避免孤儿和并发写回。可恢复原始失败的清理信息。历史单条删除在 5.1 复用存储维护。
- [ ] 复跑 `pnpm test tests/storage-maintenance.test.ts tests/db.test.ts tests/settings.test.ts tests/wiring.test.ts`。

### 4.4 通用模板库

**文件**　新增 `entrypoints/options/components/TemplateLibraryTab.tsx` 和 `TemplateForm.tsx`。修改 `src/ai/outputTemplates.ts`、`src/export/templates.ts`、`src/storage/settings.ts`、`tests/presets.test.ts`、`tests/export-templates.test.ts` 与设置 E2E。

- [ ] **RED**　5 个现有内置场景和自由自定义可选。复制内置获得新 ID，坏 JSON 拒绝，合法导入遇 ID 冲突时保存为新副本。删除自定义模板后修复默认值，带录制时快照的会话仍可按原模板重新整理，旧版无快照会话的既有生成内容可读。
- [ ] **GREEN**　复用现有模板 registry 和验证，新建、复制、编辑、删除、导入/导出常规表单化。不可修改的内置可复制后改写，也可导出供用户导入为自定义。选择器只显示名称。录制时保存一次模板快照供后续整理，旧会话缺快照与模板时回退到默认预设。
- [ ] 复跑 `pnpm test tests/presets.test.ts tests/export-templates.test.ts tests/settings.test.ts`。执行本批门禁并提交 `feat: build visual settings and template library`。

## Batch 5 · 会话历史与一键流式工作台

### 5.1 录制结束交接及历史会话

**文件**　`entrypoints/sidepanel/App.tsx`、新增 `entrypoints/sidepanel/components/SessionHistory.tsx`、`SessionHeader.tsx`、`hooks/useSessions.ts`，修改 `src/background/{router,wiring,storageMaintenance}.ts`、`src/storage/db.ts`、`src/shared/protocol.ts`、Popup、胶囊和选窗页。

**接口**　`PendingWorkbenchHandoff` 随当前 `sessionId, windowId` 持久化到扩展可信存储。成功收尾后才可领取，领取幂等，已有历史会话选择作用域保留。

- [ ] **RED**　完成手势请求打开正确窗口的侧栏，测试侧栏先加载、收到消息前 SW 重启、其他窗口、副本侧栏、自动打开关闭、Chrome 拒绝、取消与重复完成。断言分片已齐和 DB ready 后才启用处理，且同一次不重复进入。历史重命名和筛选能刷新，删除级联清理当前会话及全部子记录并保护活动会话。
- [ ] **GREEN**　Popup、内容胶囊、命令和选窗页在完成手势内用已有窗口上下文调用或路由 `sidePanel.open`，记录打开失败后的可点击入口。引擎完成与 DB finalize 后发布会话，侧栏挂载与通知两路消费持久化回执。Chrome 要求调用源为用户手势。[Chrome Side Panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel#method-open)。
- [ ] **GREEN**　固定历史顶栏提供品牌、搜索、设置、新建指引。卡片包含可编辑标题、来源、模式、时长、事项数和处理徽章。删除用内联确认及 4.3 同一事务。工作台顶栏收纳返回、行内标题、模型名、模板、导出四动作与设置，缩窄时使用可访问的收拢控件。
- [ ] 复跑 `pnpm test tests/wiring.test.ts tests/db.test.ts tests/storage-maintenance.test.ts`，build 后通过录制完成及历史 E2E。

### 5.2 一键四步流水线与会话级取消

**文件**　新增 `src/background/workbenchPipeline.ts`、`tests/workbench-pipeline.test.ts`、`entrypoints/sidepanel/components/PipelineBanner.tsx`、`hooks/useWorkbenchPipeline.ts`。修改 `src/background/{wiring,workbench}.ts`、`src/media/{sessionProcessor,offscreenWiring}.ts`、`src/shared/{analysisProtocol,workbenchStreamProtocol}.ts`，将 `AnalysisPanel.tsx` 的处理设置拆进高级区。

**接口**　`runPipeline({ sessionId, requestId, profileId, templateId, instruction, overrides }, signal)` 通过 1.5 status 发真实阶段 `transcribe → keyframes → evidence → organize` 及路由层和原因。每会话一次运行，所有事件带请求 ID。

- [ ] **RED**　一个点击触发四步且顺序正确。ASR 或抽帧失败保留原始分片和上次产物，重试可重用有效阶段。STOP 在任一阶段生效并阻止后续阶段和晚到写入。双击/切换会话/断线不重复启动。覆盖暂停区间与墙钟到媒体时间的证据关联，Tier 1 需显式上传确认。
- [ ] **GREEN**　复用 ASR defaults、现有 `processSession`、抽帧、探针关联和 Tier 路由，阶段状态由执行层发出。语音和证据按现有媒体时间映射。等待 ASR、抽帧、补帧的 Offscreen 工作由同一请求归属。能中断的操作接收 signal，无法中断的晚到结果被丢弃。原始媒体与上一次已成功的产物保留。
- [ ] **GREEN**　新完成会话默认为 `prompt_first`，立即显示可编辑补充指令并允许直接开始。3 秒仅用于可跳过提示，用户仍可继续编辑。显式选择 `auto` 后，仅在所需模型、ASR 和权限就绪时启动。缺配置直接给可完成的操作。展示模型、模板、进度、Tier/原因、停止和高级 ASR/重抽/原生视频设置。
- [ ] 复跑 `pnpm test tests/workbench-pipeline.test.ts tests/session-processor.test.ts tests/offscreen-wiring.test.ts tests/workbench-stream.test.ts tests/workbench-service.test.ts`。

### 5.3 事项清单、源码定位和五秒原话

**文件**　新增 `entrypoints/sidepanel/components/{ChecklistView,ItemCard,CodeLocations}.tsx`、`hooks/useItemReview.ts`、`src/shared/codeLocationLinks.ts`、`tests/code-location-links.test.ts`。修改 `src/types/schema.ts`、`src/ai/workbenchTools.ts`、`src/background/workbench.ts`、`entrypoints/sidepanel/Workbench.tsx`。

- [ ] **RED**　鼠标选中、J/K 滚到可视区、Enter 确认、X 忽略、E 编辑、Space 五秒播放在筛选后仍指向同一事项 ID。输入框/对话框拥有键盘时快捷键不触发。多个代码位置都显示正确来源、路径行号、组件栈、API、原因。校验 Windows/macOS 根路径、URL 编码、绝对外部路径和 `../`。
- [ ] **GREEN**　显示已确认/总数和审核筛选。事项渲染序号、类型/严重度、可改标题、确认/忽略/编辑/删除、摘要、步骤及可选 locator/预期。新增可选逐位置来源与组件栈兼容老记录，以本地证据区分「探针实测」「AI 推理」，渲染复制路径与受根目录限制的 VS Code 操作。接入五秒回放、Batch 2 稳定缩略图/编辑器、审核态及低于 75% 的置信度提示。
- [ ] 复跑 `pnpm test tests/code-location-links.test.ts tests/workbench.test.ts tests/workbench-service.test.ts`，E2E 检查键鼠一致与实际 seek。

### 5.4 图文文档与多轮 Copilot

**文件**　新增 `entrypoints/sidepanel/components/{DocumentView,CopilotView}.tsx`、`hooks/useDocumentHistory.ts`、`hooks/useCopilot.ts`。修改 `src/background/workbench.ts`、`src/ai/workbenchTools.ts`、`src/storage/db.ts`、`tests/workbench-service.test.ts`、`e2e/70-stage5-workbench.spec.ts`。

- [ ] **RED**　预览/编辑/历史切换、光标插截图、保存新版本、历史回开及版本冲突。对话 E2E 断言快捷意图实际写入输入，SSE 文本多次更新，思考折叠，工具有开始和结束，停止后不再提交操作。撤销只影响当前会话上一项已完成模型改动并保留随后人工编辑。
- [ ] **GREEN**　文档接入 2.3 完整 Markdown、截图灯箱和标注、版本列表、草稿和保存。Copilot 提供走查/SOP/测试 Agent/合并/按严重度重排五种快捷意图和自由输入，按 1.5 显示流式正文、可选思考、真实工具状态与停止按钮。模型改动按 `requestId` 提交，事务级检查会话 revision。会话级撤销记录足够的前后值，冲突时明确提示。
- [ ] 复跑 `pnpm test tests/workbench-service.test.ts tests/workbench.test.ts tests/workbench-stream.test.ts`，build 后跑工作台 E2E。

### 5.5 原始时间轴与工作台装配

**文件**　新增 `entrypoints/sidepanel/components/{TimelineView,SessionVideo,FrameGallery}.tsx`、`hooks/useSessionArtifacts.ts`，收敛 `entrypoints/sidepanel/{App,AnalysisPanel,Workbench}.tsx`，复用 `src/background/wiring.ts` 已有补帧与状态消息。

- [ ] **RED**　只有打开播放器才加载当前会话分片，用户 seek、逐句 transcript 跳播、暂停区间映射和「截取当前帧」时间一致。切会话后晚到 Blob/事件不进入新会话。真实点击/定位器/源码、Console Error、失败请求、关键帧、故事板均可访问。
- [ ] **GREEN**　工作台装配事项、图文、多轮、原始时间轴四主 Tab。时间轴复用原始数据和稳定 Blob URL，按真实 `currentTime` 调补帧后显示同 session 的持久化图。事件与转写保留原始证据，支持展开与跳转。连同榜单、流水线和导出做窄侧栏键盘与视觉检查，按职责收敛三个原大型组件。
- [ ] 复跑 `pnpm test tests/keyframes.test.ts tests/workbench-service.test.ts tests/session-processor.test.ts`，通过本批门禁并提交 `feat: connect recording to a four-step multimodal workbench`。

## Batch 6 · 回归、实测对比与发布包

### 6.1 自动验收矩阵

**文件**　`e2e/{10-recording-flow,30-popup-controls,40-stage3-capsule-probe,50-stage4-processing,60-model-profile-options,70-stage5-workbench,80-stage6-export}.spec.ts`、`e2e/helpers.ts`、`vitest.config.ts`、`docs/e2e-verification-report.md`。

- [ ] 检查前五批新增或更新的用例覆盖冷启动、设备与倒计时、ASR defaults、四步、证据/代码位置、版本与多轮、主动停止、轻量/内嵌复制、清理及 IDB v2 升级。保留录制 5 秒分片、React/Vue 探针、路由、字幕退化和原有单测保障。
- [ ] Playwright 扩展使用隔离测试 profile/构建副本。fixture HTTP 精确检查 HTTP 错误、Gemini/OpenAI 工具协议、SSE 延迟和多帧。断言一步一事件以及文本至少两次增量，复用截图 E2E 解码 PNG 像素并检查 ZIP/HTML 无同源原图副本或引用，剪贴板无 Base64 且 ZIP 路径可解析。
- [ ] 运行本批全门禁与 `pnpm test:coverage`。保持 `src/shared/`、`src/ai/`、`src/state/` 各 ≥85% 行覆盖，记录通过数、跳过数及原因。现存 fixture 缺失条件（含 `WL_STAGE4_SPEECH_WAV`、`WL_VERIFY_NATIVE_WINDOW`）走实测矩阵，保留证据和标准套件的独立结果。

### 6.2 原生浏览器、真实账号和界面截图

**产物**　`docs/e2e-verification-report.md` 与该报告链接的前后截图、实测记录。使用相同公开或合成素材、相同会话场景与尺寸，脱敏后保存。

- [ ] Windows/macOS Chromium 无 SW DevTools 复测真实工具栏/命令、授权、选窗与全屏、胶囊例外、自动开侧栏、长请求和断线恢复。桌面同时验证特定应用窗口可选、记录及可抽帧。记录平台最低支持环境与当前稳定版实际版本。
- [ ] 用已配置且授权的 BYOK 端点执行至少一个 OpenAI-Compatible、Gemini 和智谱的代表性真实请求。验证 ASR 音频、关键帧编号、工具补帧、流式正文及上游错误，而后用有效连接测试不同输出模板。真实账号与本地夹具分别记录凭据可用性、请求结果和耗时，密钥脱离日志与截图。
- [ ] 使用实施前冻结基线采集真旧版界面，依同一 fixture 采集 Popup 360px、胶囊、宽屏设置、320/400px 侧栏及报告。亮暗主题、键盘焦点、窄宽容和可访问性按 `visual-verdict` 审查。对缺设备或账号的项记录阻塞与复现方式，完成对应证据后关闭验收项。

### 6.3 发布 ZIP 与验收报告

**文件**　`scripts/verify-build.mjs`、`docs/e2e-verification-report.md`，必要时更新使用说明。**产物**　扩展 ZIP、SHA-256、HTML/Markdown/会话 ZIP 样本和配套截图。

- [ ] 通过 `pnpm zip` 执行 WXT ZIP，校验刚生成的 manifest、options、commands、side panel、offscreen、选窗页、CSP、资源与许可证。解压后重新加载复测主要入口，扫描示例配置、会话数据、凭据、本地路径及 E2E 专用的主机权限是否混入。
- [ ] 发布报告逐条映射用户规格 §0–§4 到实际测试、截图、提交和包校验。逐项列明真实环境、返回值、平台证据、剩余阻塞和产物链接。全量 code review 检查隐私、P0/P1 任务、兼容性、许可和回归。执行本批门禁，提交 `test: verify and package the upgraded extension`。

## 审核与交接

当前交付为实施计划。用户审核通过后，从 Batch 1 的依赖许可、冻结基线和第一个 RED 开始。按仓库约定使用 Codex 子代理并行处理互不冲突的子任务，装配层和数据契约由当前批次负责人串行集成。

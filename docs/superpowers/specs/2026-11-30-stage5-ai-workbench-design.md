# Stage 5 多模态引擎与 Side Panel 工作台设计

## 意图

Stage 5 将已完成的录制、转写、关键帧和故事板产物连接到用户可配置的模型端点。用户在设置页维护多个 Model Profile，在 Side Panel 选择单模型或按角色分工的模型，完成可解释的四级模态路由、结构化事项输出、文档重构和多轮工具操作。

## 目标

- 保存多个 BYOK Model Profile，包括协议、端点、密钥、模型 ID、自定义 Headers、Extra Body 和可覆写能力标签。
- 用最小 origin 权限保存端点，并让所有模型 HTTP 请求只在 Background Service Worker 发起。
- 以纯函数实现 Tier 1–4 决策、GLM 视频/图片互斥、超体积和格式降级、5 分钟窗口切分、Contact Sheet 路由和结构化输出降级。
- 在 Side Panel 提供处理过渡态、事项/文档双视图、键盘审核、多轮对话和可撤销工具调用。
- 保持当前 Stage 4 录制与分析入口兼容。生成的事项、文档和聊天消息复用现有 IndexedDB stores。

## 非目标

- 不自动把录屏转存到第三方以满足 GLM 公网 URL 要求。
- 不在 Content Script、MAIN world 或 Side Panel 读取 API Key 或直接发起模型请求。
- 不引入新的运行时依赖。当前仓库未安装 `ai` 与 provider 包，因此本阶段使用原生 fetch。结构化请求协议封装在 Background 代理中，后续可替换为 AI SDK 而不改变路由和 UI 契约。
- 不声称已用真实凭据完成外部模型验收。自动化测试使用本地 HTTP fixture，真实 GLM/Gemini/OpenAI 需要用户端点权限和密钥。

## 约束

- 遵守 RFC §8–§10 与 AGENTS.md 的密钥隔离、消息 zod 校验、单 Profile 单向降级、GLM 互斥隔离和无跨 Provider 降级。
- 原生视频默认关闭，只有用户显式选择时才进入 Tier 1。
- GLM `public_video_url` 仅在用户提供公网 URL、格式为 MP4/MKV/MOV 且不超过 200MB 时可进入 Tier 1b。
- Gemini 以 inline 或 Files API URI 表示视频，上传与生成请求均经 Background。
- 纯文本模型仍可生成带时间戳的事项，截图由本地时间戳匹配回挂。

## 方案与取舍

方案 A 使用 Vercel AI SDK provider。它能直接复用 `generateObject`/`streamObject`，但需要新增多套包和更大的 MV3 bundle，当前工作树没有这些依赖。

方案 B 让 UI 直接调用端点。它会暴露密钥并受到页面 CORS 限制，不符合架构 RFC。

方案 C 由 Background 统一代理，纯函数路由器生成请求计划，原生 fetch 发起端点请求，使用能力标签决定 `json_schema`、`json_object` 或 Prompt JSON。采用方案 C，因为它符合当前依赖和 MV3 边界，同时保留 AI SDK 替换点。

## 设计

### Model Registry

`src/storage/modelProfiles.ts` 保留内置预设和自定义 CRUD，补充角色分工设置、Profile 能力编辑、远端 `/models` 列表与连通性探测所需的可序列化契约。`entrypoints/options/App.tsx` 展示预设、连接列表、完整 Profile 字段、能力覆写、模型拉取、探测状态和角色分工。

### Background 代理

`src/background/modelProxy.ts` 只接收 zod 校验后的 profile/请求标识，读取 Profile 密钥，在用户已授权的 origin 上调用 `fetch`。它支持模型列表、探测和分析请求，返回脱敏错误。Background 入口只挂一个 listener，并对未知消息同步返回 `undefined`。

### 路由器

`src/ai/modalityRouter.ts` 接收 `ModelProfile`、视频元数据、关键帧元数据、转写/DOM/错误文本和用户偏好，返回 `RoutePlan`。计划包含 tier、原因、需要的媒体、窗口列表、GLM 互斥标记和结构化输出模式。执行错误通过 `nextFallback` 沿同一 Profile 单向降级。

### 工作台

`entrypoints/sidepanel/` 在现有录制与 Stage 4 处理入口上增加四步过渡态和分析工作台。结果画布包含 Checklist、Document、Chat 三个可切换区域。事项支持截图、置信度、探针/推理来源、原话时间轴和审核快捷键。文档保存版本。聊天工具调用先做 zod 校验，执行前保存逆操作，提供一步撤销。

## 验收

- `tests/modality-router.test.ts` 覆盖 Tier 1a/1b、GLM 互斥、超体积/格式/无 URL 降级、Tier 2/3/4、5 分钟窗口、结构化降级和同 Profile fallback。
- `tests/model-proxy.test.ts` 覆盖 API Key 不进入返回值、模型列表、探测、请求头合并、Gemini key 头和权限边界。
- `tests/workbench.test.tsx` 覆盖进度、视图切换、键盘审核、低置信度提示、撤销和工具参数校验。
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm license:check` 全绿。`pnpm test:e2e` 在可用 Chromium 环境中验证设置页、录制处理和工作台交互。真实云模型调用记录为未验证，除非用户提供已授权的测试端点。

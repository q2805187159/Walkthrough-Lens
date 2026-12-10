# Pi Agent 工作台：多轮 Agent Loop + 增量工具写入 + 实时工具调用对话流 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**　用 `@earendil-works/pi-agent-core` 的 `Agent` 类替换「强迫模型一次性吐 `ModelOutputSchema` JSON」的脆弱编排；支持工具调用的模型全部走「多轮 Agent + 原子工具增量写入 + 实时工具调用流」，彻底消灭「模型返回的 JSON 没有可用内容」。

**架构**　Background SW 内 `createWorkbenchAgent()` 构造 `Agent`，其必填 `streamFn` 槽位由本项目既有 `modelProxy`（`requestCompletion` / `streamCompletion`）经 `src/ai/piModelAdapter.ts` 适配——**所有 HTTP 仍只在 SW 发起，密钥不进 UI**。工具集（`src/ai/workbenchTools.ts`）改为 `AgentTool[]`，每个工具直接操作请求级 `records` 暂存并在完成后 emit `records_changed`，最终仍由 `commitWorkbenchRecords` 单事务落库。Side Panel 把 `CopilotView` 升级为按时间序渲染「用户消息 → 可折叠思考 → 工具执行卡片 → 流式回复」的对话流，`PipelineBanner` 删除「补充整理要求」输入框精简为素材就绪状态条。

**技术栈**　TypeScript ≥5.4、zod v4、`@earendil-works/pi-agent-core@1.7.0`（MIT）、`@earendil-works/pi-ai@1.7.0`（MIT）、Vitest、React 19 + Tailwind v4、Playwright。

**规格**　用户 2026-12-03 任务说明 §1–§3（痛点与目标、模块 1–4 技术规格、验收标准）。上游锚点：[AGENTS.md](../../../AGENTS.md)、[架构 RFC](../../architecture-rfc.md)。

## 当前仓库核对（2026-12-03，分支 `main`，HEAD `159096b`）

| 区域 | 当前证据 | 计划覆盖 |
| --- | --- | --- |
| 依赖 | `package.json` 实际**未安装** `ai` / `@ai-sdk/*`（RFC §3.1 矩阵与实际不符，transport 是手写 fetch）。本计划已 `pnpm add` 两包（lockfile +757 行，待提交） | 任务 1 |
| 许可证门禁 | `pnpm license:check` 现报红：`tslib (0BSD)`、`fast-sha256 (Unlicense)`，均为 `pi-ai` 懒加载 provider SDK 的传递依赖，不进 bundle；二者 LICENSE 已核验为公有领域/BSD 系 | 任务 1 |
| 崩溃链 | [workbench.ts:865-874](../../../src/background/workbench.ts#L865-L874) 最终轮仍 `parseWorkbenchOutput`；[workbench.ts:716](../../../src/background/workbench.ts#L716) 清单非工具路径强制 `completeWorkbench(..., ModelOutputSchema)` | 任务 3、5 |
| Agent Loop | [workbench.ts:756-851](../../../src/background/workbench.ts#L756-L851) 手写循环，8 轮上限，无 steer/abort 粒度 | 任务 4 |
| 工具集 | [workbenchTools.ts:44-67](../../../src/ai/workbenchTools.ts#L44-L67) 8 个工具但无 `get_session_telemetry`，`request_extra_frame` 只返回 id 不返回图像 | 任务 2 |
| 流协议 | [workbenchStreamProtocol.ts:52-60](../../../src/shared/workbenchStreamProtocol.ts#L52-L60) 无 `records_changed` / `agent_end`，无 `steer` 命令 | 任务 3 |
| 持久化 | [workbench.ts:891](../../../src/background/workbench.ts#L891) 只存 `{before, after}` 撤销快照，不存 `AgentMessage[]` 历史 | 任务 6 |
| 侧栏 | [PipelineBanner.tsx:51-54](../../../entrypoints/sidepanel/components/PipelineBanner.tsx#L51-L54) 始终渲染「补充整理要求」textarea；[CopilotView.tsx:36-41](../../../entrypoints/sidepanel/components/CopilotView.tsx#L36-L41) 只渲染纯文本 `ChatMessage` | 任务 7、8 |

**pi SDK 核验结论（2026-12-03，第一手）**：`agent-core` 运行时只从 `pi-ai` 导入抽象 helper（`EventStream`、`toToolDeclaration`、`validateToolArguments`…）；`openai` / `@google/genai` / `@aws-sdk` / `proxy-agent` 全在 `*.lazy.js` 的动态 `import()` 之后，Vite 会代码分割且**从不被我们调用**。实测仅含 `Agent` 的浏览器 bundle：**156 KB（gzip 38 KB）**，bundle 内 `node:` 导入 0 处、`eval`/`new Function` 0 处、重型 SDK 字符串 0 处。`pi-ai/dist/utils/provider-env.js` 的 `require("node:fs")` 位于 `typeof process === "undefined" || !process.versions?.bun` 守卫之后，SW 中永不执行。`validateToolArguments` 接受**任意 JSON Schema 对象**，因此现有 zod schema 经 `z.toJSONSchema()` 即可作为 `Tool.parameters`，无需引入 TypeBox。

## 全局约束

- 每个任务 RED → GREEN → 重构，测试与实现同 commit；提交前 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全绿（AGENTS.md §4–§5）。
- 所有模型 HTTP 请求只在 Background SW 发起；API Key 只在 `modelProxy.ts` 转成请求头；Side Panel 只持 `profileId`。`chrome.permissions` 域名校验沿用 `modelProxy.ensurePermission`。
- 工具写入只改请求级 `records`，最终只经 `commitWorkbenchRecords` 单事务落库；abort / 最终轮报错 / 断线一律不落库（现有契约保持）。
- 禁止 `eval` / `new Function` / 远程代码（MV3 CSP）；禁止 SW 跨生命周期可变全局态；跨上下文消息先 zod 校验。
- 覆盖率阈值：`src/ai/`、`src/shared/`、`src/state/` ≥85% 行覆盖。
- 新增 Schema 字段对旧数据兼容：缺省即默认值。所有用户可见文案为简体中文。
- `ModelCapabilityProfile` / `ModelProfile` / `modelThinking.ts` 规则 / `modalityRouter.ts` 四级模态策略**不改动语义**，只在 adapter 中映射。

## 优先审查点（Review Focus）

1. 支持工具调用的模型最终轮回复**纯自然语言**（无任何 JSON）→ 必须成功且不报「JSON 没有可用内容」，事项/文档来自工具写入（任务 5 测试）。
2. 模型输出被截断在**工具参数中途**（`toolcall_delta` 后流中断）→ 不得执行半截工具，不得落库，返回可读错误（任务 4 测试）。
3. 用户在 Agent 运行中点「停止」后，`request_extra_frame` 晚到的 Blob 仍已写入图库（独立副作用允许保留），但 `create_item` **不得**落库（任务 4 测试）。
4. 旧会话（无 `agentTranscript` 字段）重新打开 → 对话流从 `chatMessages` 回退渲染，不崩溃（任务 6 测试）。
5. 模型 `supportsToolCalling === true` 但端点实际 400 拒绝 `tools` 字段 → 自动降级为非工具路径一次，不无限重试（任务 5 测试）。

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `src/ai/piModelAdapter.ts`（新） | `ModelProfile` → pi `Model`；`createWorkbenchStreamFn(proxy)` 返回 pi `StreamFn`；思考参数 / `maxOutputTokens` / GLM 互斥映射 |
| `src/ai/workbenchTools.ts` | 工具参数 zod schema（不变）+ 新增 `get_session_telemetry`；`toAgentTools(scope, records, emit)` 产出 `AgentTool[]` |
| `src/ai/agentTools.ts`（新） | 从 `workbenchTools.ts` 拆出的 `AgentTool` 装配层（`execute` / `label` / JSON Schema 参数），保持单文件 ≤250 行 |
| `src/shared/workbenchStreamProtocol.ts` | 新增 `records_changed`、`agent_end` 事件与 `steer` 命令 |
| `src/background/workbench.ts` | 编排改为 `runAgentTurn()`；非工具降级分支保留 |
| `src/background/workbenchAgent.ts`（新） | `createWorkbenchAgent(deps)`：构造 `Agent`、订阅事件 → emit、abort/steer、transcript 持久化 |
| `src/structuredOutput.ts` | 非工具清单降级用的平衡括号提取器（已存在，仅复用；修正「没有可用内容」误报） |
| `src/storage/db.ts` | `chatMessages` store 旁新增 `agentTranscripts` store（DB v4 迁移） |
| `entrypoints/sidepanel/components/PipelineBanner.tsx` | 删除「补充整理要求」textarea，精简为素材就绪状态条 |
| `entrypoints/sidepanel/components/CopilotView.tsx` + `AgentTranscript.tsx`（新） | 专业 Agent 对话流：思考折叠、工具卡片、流式回复、steer 输入、撤销 |
| `entrypoints/sidepanel/hooks/useWorkbenchStream.ts` | 处理 `records_changed` / `agent_end` / `steer` |
| `tests/pi-model-adapter.test.ts`、`tests/workbench-agent.test.ts`、`tests/agent-transcript.test.tsx`（新） | 任务 1、4、6、7 测试 |
| `tests/workbench.test.ts`、`tests/workbench-service.test.ts`、`tests/workbench-stream.test.ts` | 任务 2、3、5 增量测试 |
| `e2e/70-stage5-workbench.spec.ts`、`e2e/92-live-agent-organize.spec.ts`（新） | 任务 9 E2E 与真机验证 |

---

### Task 1: 引入 pi 依赖、过许可证门禁并更新 RFC

**Files:**
- Modify: `package.json`、`pnpm-lock.yaml`（已 add，待提交）
- Modify: `src/shared/licenseCheck.ts`、`tests/license-check.test.ts`
- Modify: `docs/architecture-rfc.md` §3.1 矩阵、§3.2 GPL 政策、附录 B；`AGENTS.md` §7

**Interfaces:**
- Produces: `isAllowedProductionLicense` 放行 `0BSD` 与 `Unlicense`（精确匹配，加入 `EXACT_ALLOWED`）。

- [ ] **Step 1: 写失败测试**（`tests/license-check.test.ts`）

```ts
it('allows the public-domain licenses reached only through lazy pi provider SDKs', () => {
  expect(isAllowedProductionLicense('tslib', '0BSD')).toBe(true);
  expect(isAllowedProductionLicense('fast-sha256', 'Unlicense')).toBe(true);
  expect(isAllowedProductionLicense('anything', 'GPL-3.0')).toBe(false);
  expect(isAllowedProductionLicense('anything', 'LGPL-2.1')).toBe(false);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/license-check.test.ts`　Expected: FAIL——`0BSD` / `Unlicense` 不在 `EXACT_ALLOWED`。
- [ ] **Step 3: 实现**　在 `licenseCheck.ts` 的 `EXACT_ALLOWED` 增加两个常量，并在文件头注释补一行裁定依据（二者 LICENSE 原文已核验：tslib 为 Microsoft 0BSD，fast-sha256 为 Unlicense 公有领域；仅由 `pi-ai` 懒加载 SDK 传递，不进扩展 bundle）。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/license-check.test.ts && pnpm license:check`　Expected: PASS，门禁输出 `✅ license:check 通过`。
- [ ] **Step 5: 更新 RFC 与 AGENTS.md**　§3.1 矩阵增两行（`@earendil-works/pi-agent-core` 1.7.0 MIT、`@earendil-works/pi-ai` 1.7.0 MIT，用途「Agent Loop 引擎 / StreamFn 抽象」），并修正矩阵：`ai` / `@ai-sdk/*` 行标注「**未实际引入**，Stage 5 以手写 transport 实现」。§3.2 GPL 政策第 3 条白名单补 `0BSD` / `Unlicense`。附录 B 增一行裁定。AGENTS.md §7 白名单同步。
- [ ] **Step 6: 提交**　`git add package.json pnpm-lock.yaml src/shared/licenseCheck.ts tests/license-check.test.ts docs/architecture-rfc.md AGENTS.md && git commit -m "build: add pi-agent-core and pi-ai under an MIT-only dependency tree"`

---

### Task 2: `get_session_telemetry` 工具与 `request_extra_frame` 图像回传

**Files:**
- Modify: `src/ai/workbenchTools.ts`
- Test: `tests/workbench.test.ts`

**Interfaces:**
- Consumes: 现有 `WorkbenchToolCallSchema`、`stageWorkbenchTool`、`WorkbenchToolScope`。
- Produces（加入 `WorkbenchToolCallSchema` discriminated union）:
  - `{ tool: 'get_session_telemetry', args: { fromMs: z.number().int().nonnegative(), toMs: z.number().int().nonnegative(), kinds: z.array(z.enum(['transcript','locator','error','source'])).optional(), limit: z.number().int().min(1).max(200).default(60) } }` → 结果 `data: { segments: Array<{startMs,endMs,text}>; events: Array<{timestampMs,kind,summary}>; nextFromMs?: number; truncated: boolean }`
  - `WorkbenchToolScope` 增 `telemetry?: (range: { fromMs; toMs; kinds?; limit }) => Promise<SessionTelemetryPage>`；`requestExtraFrame` 的返回值 `data` 增可选 `image?: { data: string; mimeType: string }`（base64，供上层塞进 `ImageContent`）。

- [ ] **Step 1: 写失败测试**

```ts
it('pages session telemetry by time range without dumping the whole recording', async () => {
  const telemetry = vi.fn(async ({ fromMs, toMs }) => ({ segments: [{ startMs: fromMs, endMs: toMs, text: 'a' }], events: [], truncated: false }));
  const result = await stageWorkbenchTool({ sessionId, telemetry }, { items: [], documents: [] },
    { tool: 'get_session_telemetry', args: { fromMs: 0, toMs: 5000 } });
  expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ fromMs: 0, toMs: 5000, limit: 60 }));
  expect(result.data).toMatchObject({ segments: [{ text: 'a' }], truncated: false });
});
it('returns the extracted frame bytes alongside the id for request_extra_frame', async () => {
  const requestExtraFrame = vi.fn(async () => ({ screenshotId: extraFrameId, image: { data: 'AAAA', mimeType: 'image/webp' } }));
  const result = await stageWorkbenchTool({ sessionId, requestExtraFrame }, { items: [], documents: [] },
    { tool: 'request_extra_frame', args: { timestampMs: 9000 } });
  expect(result.data).toEqual({ screenshotId: extraFrameId, image: { data: 'AAAA', mimeType: 'image/webp' } });
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench.test.ts`　Expected: FAIL——`get_session_telemetry` 不在 union；`telemetry` 不在 scope 类型。
- [ ] **Step 3: 实现**　union 增 literal；`applyTool` 末尾增分支：`if (!context.telemetry) throw new Error('当前会话不支持读取遥测')`，`data = await context.telemetry({ fromMs, toMs, kinds, limit: args.limit ?? 60 })`。`request_extra_frame` 分支改为直接透传 `data`（含 `image`）。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: page session telemetry by time range and return extracted frame bytes"`

---

### Task 3: 流协议扩展 `records_changed` / `agent_end` / `steer`

**Files:**
- Modify: `src/shared/workbenchStreamProtocol.ts`、`src/background/workbenchStream.ts`、`entrypoints/sidepanel/hooks/useWorkbenchStream.ts`
- Test: `tests/workbench-stream.test.ts`

**Interfaces:**
- Produces（`WorkbenchStreamUpdate` union 增）:
  - `{ type: 'records_changed'; items: number; documents: number; sectionCount?: number }`
  - `{ type: 'agent_end'; stopReason: 'stop' | 'aborted' | 'error' }`
  - 既有 `tool` 公共形状增 `args: z.record(z.string(), z.unknown()).optional()`（供 `tool_start` 携带入参摘要）与 `image: z.object({ data: z.string(); mimeType: z.string() }).optional()`（供 `tool_done` 携带补帧缩略图）
- Produces（`WorkbenchStreamCommandSchema` 增）: `z.object({ type: z.literal('steer'), ...request, message: z.string().trim().min(1).max(20_000) })`
- `WorkbenchStreamService` 增 `steer?: (requestId: string, message: string) => void`。
- `useWorkbenchStream` 增 `steer(message: string): boolean`；`ToolProgress` 增 `args?: Record<string, unknown>` 与 `image?: { data: string; mimeType: string }`；`progress` 增 `counts: { items: number; documents: number }`。

- [ ] **Step 1: 写失败测试**

```ts
it('relays a steer command to the running service and never starts a second request', async () => {
  const steer = vi.fn();
  const handler = createWorkbenchStreamHandler('ext', { organize: never, chat: never, steer });
  // ...port fixture…
  port.onMessage.emit({ type: 'start', mode: 'chat', requestId, payload });
  port.onMessage.emit({ type: 'steer', requestId, message: '只保留阻断问题' });
  expect(steer).toHaveBeenCalledWith(requestId, '只保留阻断问题');
  expect(serviceCalls).toBe(1);
});
it('validates records_changed and agent_end events through the schema', () => {
  expect(WorkbenchStreamEventSchema.safeParse({ type: 'records_changed', items: 2, documents: 0, requestId, sessionId }).success).toBe(true);
  expect(WorkbenchStreamEventSchema.safeParse({ type: 'agent_end', stopReason: 'aborted', requestId, sessionId }).success).toBe(true);
  expect(WorkbenchStreamEventSchema.safeParse({ type: 'agent_end', stopReason: 'bogus', requestId, sessionId }).success).toBe(false);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench-stream.test.ts`　Expected: FAIL——schema 不识别新事件 / `steer`。
- [ ] **Step 3: 实现**　协议增 schema；handler 在 `started && !ended && command.requestId === activeRequestId` 时调 `service.steer?.(requestId, message)`（不重置 started，不开新请求）；hook 增 `steer` 与 `counts` 累积。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench-stream.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: stream record counts, agent end and steering over the workbench port"`

---

### Task 4: `piModelAdapter.ts` 与自定义 `StreamFn`

**Files:**
- Create: `src/ai/piModelAdapter.ts`
- Test: `tests/pi-model-adapter.test.ts`

**Interfaces:**
- Consumes: `ModelProfile`、`WorkbenchModelProxy`（`src/background/workbench.ts` 导出类型）、`modelThinkingParameters`、`consumeWorkbenchSse`（`src/background/workbenchSse.ts`）。
- Produces:
  - `export function toPiModel(profile: ModelProfile): Model<Api>`（`id=profile.modelId`，`api='walkthrough-' + protocol`，`provider='walkthrough'`，`baseUrl`，`input=['text', ...(maxImagesPerTurn>0 ? ['image'] : [])]`，`cost` 全 0）
  - `export function toThinkingLevel(depth: ModelThinkingDepth | undefined): ThinkingLevel`（`off→'off'`、`low→'low'`、`medium→'medium'`、`high→'high'`、`default|undefined→'medium'`）
  - `export function createWorkbenchStreamFn(deps: { request(profile, body, signal?): Promise<unknown>; stream?(profile, body, signal?): Promise<Response> }): StreamFn`
  - StreamFn 把 `TranscriptContext.messages`（pi `Message[]`）转为 OpenAI / Gemini 请求体：user `ImageContent` → data URL；`toolResult` → `role:'tool'`+`tool_call_id` 或 `functionResponse`；system message 的 `toolsAdded` → `tools` 声明；`glmVideoImageExclusive`（`capabilities.supportsNativeVideo==='public_video_url'` 且本轮有 video）时剥离所有 image。

- [ ] **Step 1: 写失败测试**

```ts
it('maps a profile to a pi model with image input only when the profile allows it', () => {
  const pi = toPiModel({ ...profile, capabilities: { ...profile.capabilities, maxImagesPerTurn: 0 } });
  expect(pi).toMatchObject({ id: 'fixture-model', provider: 'walkthrough', input: ['text'] });
  expect(toPiModel(profile).input).toEqual(['text', 'image']);
});
it.each([['off','off'],['low','low'],['medium','medium'],['high','high'],['default','medium'],[undefined,'medium']] as const)(
  'maps thinking depth %s to pi level %s', (depth, level) => expect(toThinkingLevel(depth)).toBe(level));
it('streamFn forwards text deltas and terminates with a done event carrying stopReason length', async () => {
  const sse = new Response('data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{"content":"lo"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  const streamFn = createWorkbenchStreamFn({ request: vi.fn(), stream: async () => sse });
  const events = [];
  const stream = await streamFn(toPiModel(profile), { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, {});
  for await (const e of stream) events.push(e.type === 'text_delta' ? e.delta : e.type);
  expect(events).toEqual(['start', 'Hel', 'lo', 'done']);
  expect((await stream.result()).stopReason).toBe('length');
});
it('streamFn encodes a rejected request as an error event instead of throwing', async () => {
  const streamFn = createWorkbenchStreamFn({ request: vi.fn().mockRejectedValue(new Error('HTTP 401')), stream: undefined });
  const stream = await streamFn(toPiModel(profile), { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, {});
  const types = []; for await (const e of stream) types.push(e.type);
  expect(types).toEqual(['error']);
  expect((await stream.result()).errorMessage).toContain('HTTP 401');
});
it('strips image parts for GLM video-exclusive turns and emits tool results with matching ids', async () => {
  const glm = { ...profile, capabilities: { ...profile.capabilities, supportsNativeVideo: 'public_video_url' as const } };
  const request = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
  const streamFn = createWorkbenchStreamFn({ request });
  const ctx = { messages: [
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], timestamp: 0 },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'create_item', arguments: { title: 'x' } }], api: 'walkthrough-openai_compatible', provider: 'walkthrough', model: 'm', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', timestamp: 1 },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'create_item', content: [{ type: 'text', text: 'created' }], isError: false, timestamp: 2 },
  ] };
  await collect(streamFn(toPiModel(glm), ctx, {}));
  const body = request.mock.calls[0]![1] as { messages: unknown[] };
  expect(JSON.stringify(body)).not.toContain('image/png');
  expect(body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool', tool_call_id: 'c1' })]));
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/pi-model-adapter.test.ts`　Expected: FAIL——模块不存在。
- [ ] **Step 3: 实现**　按 Interfaces。`StreamFn` 实现：`createAssistantMessageEventStream()`；异步 IIFE 内 `await deps.request(...)` 或 `consumeWorkbenchSse(response, protocol, emit)`；`text_delta`/`reasoning_delta` → pi `text_delta`/`thinking_delta` 事件（需维护 `partial: AssistantMessage` 并递增 content）；聚合完 `done` 事件 `reason` 映射 `finish_reason`：`tool_calls→'toolUse'`、`length|max_tokens→'length'`、其它→`'stop'`；任何 `throw` 捕获后 push `{type:'error', reason:'error', error}` 并 `end(errorMsg)`。**`signal` 贯穿** `deps.request`/`stream`。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/pi-model-adapter.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git add src/ai/piModelAdapter.ts tests/pi-model-adapter.test.ts && git commit -m "feat: adapt model profiles and the background proxy into a pi stream function"`

---

### Task 5: `toAgentTools` 装配层

**Files:**
- Create: `src/ai/agentTools.ts`
- Test: `tests/workbench.test.ts`（追加 describe）

**Interfaces:**
- Consumes: `WorkbenchToolCallSchema.options`（每项 `shape.tool.value` + `shape.args`）、`stageWorkbenchTool`、`WorkbenchToolScope`。
- Produces:
  - `export function toAgentTools(scope: WorkbenchToolScope, records: WorkbenchToolRecords, hooks: { onRecordsChanged?: (tool) => void; sanitize?: (call: WorkbenchToolCall) => WorkbenchToolCall }): AgentTool[]`
  - 每个 `AgentTool`：`name=tool literal`、`label=中文标签`、`description`、`parameters=z.toJSONSchema(shape.args)`（`$schema` 键剔除）、`execute(toolCallId, params, signal)` → `stageWorkbenchTool(scope, records, sanitize?.(call) ?? call, signal)`；返回 `{ content: [{type:'text', text: JSON.stringify(result.data ?? result.message)}], details: result.data, isError: false }`；**`request_extra_frame` 且 `data.image` 存在时追加 `{type:'image', data, mimeType}` 到 `content`**（模型下一轮真正看见新帧）；`catch` → `{ content:[{type:'text', text: message}], details:{error}, isError: true }`；写类工具成功后调 `hooks.onRecordsChanged?.(call.tool)`。
  - `export const AGENT_TOOL_LABELS: Record<WorkbenchToolCall['tool'], string>`（`get_session_telemetry→'读取会话遥测'`、`create_item→'新增事项'`、`update_item→'更新事项'`、`merge_items→'合并事项'`、`delete_item→'删除事项'`、`create_document→'创建文档'`、`append_document_section→'追加章节'`、`update_document→'更新文档'`、`request_extra_frame→'补抽高清帧'`）。

- [ ] **Step 1: 写失败测试**

```ts
it('turns every workbench tool into an AgentTool with a plain JSON Schema and a Chinese label', () => {
  const tools = toAgentTools({ sessionId }, { items: [], documents: [] }, {});
  expect(tools.map((t) => t.name).sort()).toEqual([...AGENT_TOOL_LABELS.keys()].sort());
  const create = tools.find((t) => t.name === 'create_item')!;
  expect(create.label).toBe('新增事项');
  expect(create.parameters).not.toHaveProperty('$schema');
  expect((create.parameters as { required: string[] }).required).toContain('title');
});
it('returns the extracted frame as an image content block so the next turn can see it', async () => {
  const requestExtraFrame = vi.fn(async () => ({ screenshotId: extraFrameId, image: { data: 'AAAA', mimeType: 'image/webp' } }));
  const tool = toAgentTools({ sessionId, requestExtraFrame }, { items: [], documents: [] }, {}).find((t) => t.name === 'request_extra_frame')!;
  const result = await tool.execute('tc1', { timestampMs: 9000 });
  expect(result.content).toEqual(expect.arrayContaining([{ type: 'image', data: 'AAAA', mimeType: 'image/webp' }]));
  expect(result.isError).toBe(false);
});
it('reports a failed write as isError without throwing and signals record changes only on success', async () => {
  const onRecordsChanged = vi.fn();
  const tools = toAgentTools({ sessionId }, { items: [], documents: [] }, { onRecordsChanged });
  const bad = await tools.find((t) => t.name === 'append_document_section')!.execute('tc2', { documentId: crypto.randomUUID(), sectionMarkdown: 'x' });
  expect(bad.isError).toBe(true);
  expect(onRecordsChanged).not.toHaveBeenCalled();
  await tools.find((t) => t.name === 'create_item')!.execute('tc3', { title: 'A', confidence: 0.9 });
  expect(onRecordsChanged).toHaveBeenCalledWith('create_item');
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench.test.ts`　Expected: FAIL——`toAgentTools` 未定义。
- [ ] **Step 3: 实现**　按 Interfaces。写类工具集合：`new Set(['create_item','update_item','merge_items','delete_item','create_document','append_document_section','update_document'])`。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git add src/ai/agentTools.ts tests/workbench.test.ts && git commit -m "feat: expose workbench tools as pi agent tools with image results and change signals"`

---

### Task 6: `workbenchAgent.ts`：`Agent` 生命周期、abort、steer、transcript 持久化

**Files:**
- Create: `src/background/workbenchAgent.ts`
- Modify: `src/storage/db.ts`（DB v4：新增 `agentTranscripts` store，key `sessionId`）、`src/background/workbench.ts`（undo 路径复用）
- Test: `tests/workbench-agent.test.ts`

**Interfaces:**
- Consumes: Task 4 `createWorkbenchStreamFn`、`toPiModel`、`toThinkingLevel`；Task 5 `toAgentTools`；Task 3 emit 类型。
- Produces:
  - `export interface WorkbenchAgentDeps { profile; proxy: WorkbenchModelProxy; scope: WorkbenchToolScope; records: WorkbenchToolRecords; emit: (u: WorkbenchStreamUpdate) => void; sanitize: (call) => WorkbenchToolCall; systemPrompt: string; thinkingLevel?: ThinkingLevel; maxTurns?: number }`
  - `export const MAX_AGENT_TURNS = 24`
  - `export async function runWorkbenchAgent(deps, input: string | { images: ImageContent[]; text: string }, signal: AbortSignal): Promise<{ stopReason: StopReason; finalText: string; turns: number; errorMessage?: string }>`
  - `export function serializeAgentMessages(messages: AgentMessage[]): AgentTranscriptRecord`（`{ sessionId; messages: AgentMessage[]; updatedAt }`）与 `export async function saveAgentTranscript(storage, record)` / `listAgentTranscript(storage, sessionId)`（db.ts）
  - 行为：构造 `Agent({ streamFn, tools, thinkingLevel, initialState: { systemPrompt, model } })`；`subscribe` 映射：`message_update`+`assistantMessageEvent.type==='thinking_delta'` → `emit({type:'reasoning_delta'})`；`'text_delta'` → `emit({type:'text_delta'})`；`tool_execution_start` → `emit({type:'tool_start', tool, toolCallId, args})`；`tool_execution_end` → `emit({type:'tool_done', tool, toolCallId, error?, image?})`（`image` 取自 `result.content` 中首个 `type==='image'` 块）；写类工具成功后 `emit({type:'records_changed', items: records.items.length, documents: records.documents.length})`；`turn_end` 后 `turns >= maxTurns` 时 `agent.abort()` 并返回 `errorMessage='模型连续 N 轮请求工具调用，已停止本次整理'`；`signal` 的 `abort` 事件 → `agent.abort()`；`steer(message)` → `agent.steer({ role:'user', content: message, timestamp: Date.now() })`。
  - `finalText` = 最后一条 assistant message 中所有 `TextContent` 拼接；`stopReason` 取最后一条 assistant 的 `stopReason`。

- [ ] **Step 1: 写失败测试**

```ts
it('runs a multi-round agent that creates items, sees an extra frame image, appends a section, then reports in prose', async () => {
  const replies = [
    toolCalls([['create_item', { title: '提交按钮无响应', confidence: 0.9 }], ['request_extra_frame', { timestampMs: 18_000 }]]),
    toolCalls([['append_document_section', { documentId: docId, sectionMarkdown: '## 步骤' }]]),
    plain('已整理完成，共 1 条事项。'),
  ];
  const { result, events } = await runFixture(replies);
  expect(result).toMatchObject({ stopReason: 'stop', turns: 3, finalText: '已整理完成，共 1 条事项。' });
  expect(result.errorMessage).toBeUndefined();
  expect(events.filter((e) => e.type === 'tool_start').map((e) => e.tool)).toEqual(['create_item', 'request_extra_frame', 'append_document_section']);
  expect(events.filter((e) => e.type === 'records_changed')).toHaveLength(2);
  expect(records.items).toHaveLength(1);
});
it('never throws the legacy JSON error whether the final turn is prose or a tool call', async () => {
  const prose = await runFixture([plain('随便说点什么')]);
  const tool = await runFixture([toolCalls([['create_item', { title: 'x', confidence: 1 }]]), plain('好')]);
  for (const r of [prose, tool]) expect(r.result.errorMessage ?? '').not.toMatch(/JSON/);
});
it('aborts without committing staged items and ignores a late tool result', async () => {
  const controller = new AbortController();
  const extra = vi.fn(async () => { controller.abort(); return { screenshotId: extraFrameId }; });
  const { result, records } = await runFixture([toolCalls([['request_extra_frame', { timestampMs: 1 }], ['create_item', { title: 'late', confidence: 1 }]])], { signal: controller.signal, extra });
  expect(result.stopReason).toBe('aborted');
  expect(records.items).toHaveLength(0);
});
it('injects a steering message that the next request carries as a user turn', async () => {
  const { requests, steer } = await runFixture([toolCalls([['create_item', { title: 'a', confidence: 1 }]]), plain('ok')], { steerAfterFirstTurn: '只保留阻断问题' });
  expect(JSON.stringify(requests[1])).toContain('只保留阻断问题');
});
it('stops after MAX_AGENT_TURNS tool rounds instead of looping forever', async () => {
  const { result } = await runFixture(Array.from({ length: MAX_AGENT_TURNS + 2 }, () => toolCalls([['create_item', { title: 'x', confidence: 1 }]])));
  expect(result.turns).toBe(MAX_AGENT_TURNS);
  expect(result.errorMessage).toMatch(/连续 24 轮/);
});
it('round-trips the agent transcript through IndexedDB', async () => {
  const { messages } = await runFixture([plain('hi')]);
  await saveAgentTranscript(storage, serializeAgentMessages(sessionId, messages));
  expect((await listAgentTranscript(storage, sessionId))?.messages).toHaveLength(2);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench-agent.test.ts`　Expected: FAIL——模块与 store 不存在。
- [ ] **Step 3: 实现**　`db.ts` 升 DB 版本至 4，`upgrade` 中 `oldVersion < 4` 时 `createObjectStore('agentTranscripts', { keyPath: 'sessionId' })`（v3→v4 不删旧 store，保留全部数据）。`runWorkbenchAgent` 按 Interfaces；`turn_end` 计数；`agent_end` 时 `emit({type:'agent_end', stopReason})`。测试 fixture `runFixture` 用真实 `Agent` + Task 4 的 `createWorkbenchStreamFn({ request: 按序返回 replies })`，**不 mock Agent**。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench-agent.test.ts tests/db.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git add src/background/workbenchAgent.ts src/storage/db.ts tests/workbench-agent.test.ts && git commit -m "feat: drive the workbench through a pi agent with abort, steering and persisted transcripts"`

---

### Task 7: `workbench.ts` 切换到 Agent 编排，移除强制 JSON 崩溃链

**Files:**
- Modify: `src/background/workbench.ts`
- Test: `tests/workbench-service.test.ts`

**Interfaces:**
- Consumes: Task 6 `runWorkbenchAgent`；Task 5 `toAgentTools`；Task 2 telemetry。
- Produces:
  - `useModelTools` 为真时：**删除** 756–874 行的手写循环与最终轮 `parseWorkbenchOutput`，改为 `const outcome = await runWorkbenchAgent({...})`；`records` 已由工具直接写入；`outcome.errorMessage` 非空且 `stopReason==='error'` → `throw new Error(outcome.errorMessage)`（不落库）；`stopReason==='aborted'` → 抛 `AbortError`；最终 `view` 按 `records` 变化判定（复用 `applyOutput` 的「wroteDocument / wroteItems」分支），**不再调用 `parseWorkbenchOutput`**。
  - `useModelTools` 为假：`expectedView==='document'` → 现有 `completeWorkbenchMarkdown` 续写路径（不变）；`expectedView` 为清单 → 仍走 `completeWorkbench(..., ModelOutputSchema)`，但 `parseText` 包一层：`ModelOutputSchema` 失败且文本非 JSON 时返回 `{ action:'replace_items', items: extractItemsBalanced(text) }`；`extractItemsBalanced` 用 `extractJsonObject` 逐个提取 `[{...},{...}]` 内对象，**0 条时返回 `{action:'message', content: text}`，绝不抛「没有可用内容」**。
  - 工具被端点拒绝：捕获 `ModelEndpointError` 且 `status∈{400,422}` 且消息匹配 `/\btools?\b|function_call|tool_choice/i` → 置 `useModelTools=false` 重跑本窗口**一次**（`toolsRejectedOnce` 标志）。
  - `telemetry` 注入：`(range) => buildTelemetryPage(transcripts, events, range)`（纯函数，按 `fromMs/toMs` 过滤，`kinds` 过滤，`limit` 截断并给 `nextFromMs`）。
  - 新导出 `export function buildTelemetryPage(transcripts, events, range): SessionTelemetryPage`。

- [ ] **Step 1: 写失败测试**

```ts
it('organizes through the agent loop with tool writes and never parses the final JSON', async () => {
  const toolProfile = { ...profile, capabilities: { ...profile.capabilities, supportsToolCalling: true } };
  const requestCompletion = vi.fn()
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call('c1', 'create_item', { title: 'First', confidence: 0.9 })] } }] })
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: '整理完成，共 1 条事项。' } }] });
  const events: unknown[] = [];
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [toolProfile], modelProxy: { requestCompletion } });
  await expect(service.organize({ ...base, instruction: '整理' }, { emit: (e) => events.push(e) })).resolves.toMatchObject({ ok: true, view: 'checklist' });
  expect(requestCompletion).toHaveBeenCalledTimes(2);
  expect((await listItemsBySession(storage, sessionId)).map(({ title }) => title)).toEqual(['First']);
  expect(events.some((e) => (e as { type: string }).type === 'records_changed')).toBe(true);
  expect(JSON.stringify(requestCompletion.mock.calls[1]?.[1])).toContain('"role":"tool"');
});
it('does not commit staged items when the agent final turn errors', async () => {
  const toolProfile = { ...profile, capabilities: { ...profile.capabilities, supportsToolCalling: true } };
  const requestCompletion = vi.fn()
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call('c1', 'create_item', { title: 'Doomed', confidence: 0.9 })] } }] })
    .mockRejectedValueOnce(new Error('upstream failed'));
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [toolProfile], modelProxy: { requestCompletion } });
  await expect(service.organize({ ...base, instruction: 'x' })).resolves.toMatchObject({ ok: false });
  expect(await listItemsBySession(storage, sessionId)).toEqual([]);
});
it('falls back to the non-tool path once when the endpoint rejects tools', async () => {
  const toolProfile = { ...profile, capabilities: { ...profile.capabilities, supportsToolCalling: true } };
  const requestCompletion = vi.fn()
    .mockRejectedValueOnce(new ModelEndpointError(400, 'tools is not supported'))
    .mockResolvedValueOnce(completion({ action: 'replace_items', items: [{ title: 'Fallback', confidence: 0.8 }] }));
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [toolProfile], modelProxy: { requestCompletion } });
  await expect(service.organize({ ...base, instruction: 'x' })).resolves.toMatchObject({ ok: true });
  expect(requestCompletion).toHaveBeenCalledTimes(2);
  expect(requestCompletion.mock.calls[1]?.[1]).not.toHaveProperty('tools');
});
it('never surfaces the legacy JSON error for a non-tool checklist model answering in prose', async () => {
  const requestCompletion = vi.fn().mockResolvedValue(completion('我觉得这次录屏没有明显问题。'));
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [profile], modelProxy: { requestCompletion } });
  const result = await service.organize({ ...base, instruction: 'x' });
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/没有可用内容|JSON 无效/);
  expect((await listItemsBySession(storage, sessionId))).toEqual([]);
});
it('pages telemetry by time range and kind', () => {
  const page = buildTelemetryPage([{ id: 's1', sessionId, startMs: 0, endMs: 2000, text: 'a', provider: 'p' }, { id: 's2', sessionId, startMs: 6000, endMs: 8000, text: 'b', provider: 'p' }], [], { fromMs: 5000, toMs: 9000, limit: 10 });
  expect(page.segments.map((s) => s.text)).toEqual(['b']);
  expect(page.truncated).toBe(false);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench-service.test.ts`　Expected: FAIL——新测试红；既有「runs a multi-round agent loop」测试也需按新事件序列调整。
- [ ] **Step 3: 实现**　按 Interfaces。**同步删掉** `workbench.ts` 中已无调用的 `MAX_AGENT_ROUNDS` / `MAX_TOOL_CALLS_PER_ROUND` 与 `mergeOutputs` 对 `items` 的去重逻辑（工具路径不再产出 `items` 输出）。`buildAgentSystemPrompt` 保留：现为活路径（Agent 提示词构建）。`extractItemsBalanced` 放在 `src/ai/structuredOutput.ts`，导出 `export function parseChecklistFallback(text: string): ModelOutput`。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench-service.test.ts tests/workbench.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "refactor: organize through the pi agent loop and retire the forced JSON output contract"`

---

### Task 8: Side Panel——素材就绪状态条 + Agent 对话流 + 实时联动

**Files:**
- Modify: `entrypoints/sidepanel/components/PipelineBanner.tsx`、`entrypoints/sidepanel/components/CopilotView.tsx`、`entrypoints/sidepanel/Workbench.tsx`、`entrypoints/sidepanel/hooks/useWorkbenchModel.ts`、`entrypoints/sidepanel/hooks/useWorkbenchSession.ts`
- Create: `entrypoints/sidepanel/components/AgentTranscript.tsx`、`entrypoints/sidepanel/components/ToolCallCard.tsx`
- Test: `tests/agent-transcript.test.tsx`（新建，React 测试写法与 `tests/workbench-review-navigation.test.ts` 一致）

**Interfaces:**
- `PipelineBanner` 删除 props `instruction` / `onInstructionChange` / `instructionHidden` / `promptAction`；新增 `materialSummary: string`（如 `✓ 语音转写 · 关键帧 6 张 · 探针线索 4 条`）。紧凑态渲染：`<p role="status">{materialSummary}</p>` + 模型/模板摘要 + `<button>一键整理会话</button>`；运行中显示「停止生成」。
- `Workbench.tsx`：`onStart()` 调 `model.startPipeline('', ...)`（instruction 恒为空）；点击后 `setTab('chat')`。
- `useWorkbenchModel`：`request('chat' | 'pipeline')` 不变；新增 `steer(message)` → `stream.steer(message)`；`progress.counts` 透出；`data.refresh()` 在收到 `records_changed` 时调用（通过 `onRecordsChanged` 回调）。
- `AgentTranscript` props `{ messages: AgentMessage[]; live?: AssistantMessage; tools: ToolProgress[]; }`，按时间序渲染：user 气泡 → `<details>` 思考（有 thinking 才渲染） → `ToolCallCard[]`（`✓ 已添加事项：提交按钮无响应` / `✓ 已补抽 00:18 高清帧`，补帧卡片含缩略图 `<img src=data:...>`） → 流式助手回复。
- `ToolCallCard` props `{ name; args; result?; error? }`；`aria-label` = `AGENT_TOOL_LABELS[name]`；运行中加 `animate-pulse`。
- 旧会话无 transcript：`useWorkbenchSession` 新增 `agentTranscript?: AgentMessage[]`（经 `listAgentTranscript` 读取；缺省时由 `messages: ChatMessage[]` 映射为 `{role:'user'|'assistant', content}` 的 pi 消息形状）。

- [ ] **Step 1: 写失败测试**

```tsx
it('renders a transcript in time order: user, collapsible thinking, tool cards, then the streamed reply', () => {
  render(<AgentTranscript messages={[
    { role: 'user', content: '整理成带截图的测试文档', timestamp: 0 },
    assistantWith([{ type: 'thinking', thinking: '先看转写…' }, { type: 'toolCall', id: 'c1', name: 'create_item', arguments: { title: '提交按钮无响应' } }]),
    { role: 'toolResult', toolCallId: 'c1', toolName: 'create_item', content: [{ type: 'text', text: '{}' }], isError: false, timestamp: 2 },
    assistantWith([{ type: 'text', text: '已整理完成。' }]),
  ]} tools={[{ id: 'c1', name: 'create_item', args: { title: '提交按钮无响应' }, done: true }]} />);
  const order = screen.getAllByTestId(/^transcript-/).map((el) => el.dataset.testid);
  expect(order).toEqual(['transcript-user', 'transcript-thinking', 'transcript-tool', 'transcript-assistant']);
  expect(screen.getByText('思考过程')).toBeInTheDocument();
  expect(screen.getByLabelText('新增事项')).toHaveTextContent('已添加事项：提交按钮无响应');
  expect(screen.getByText('已整理完成。')).toBeInTheDocument();
});
it('shows an extra-frame thumbnail and a running pulse on the frame card', () => {
  render(<AgentTranscript messages={[]} tools={[{ id: 'f1', name: 'request_extra_frame', args: { timestampMs: 18_000 }, done: true, image: { data: 'AAAA', mimeType: 'image/webp' } }]} live={undefined} />);
  const card = screen.getByLabelText('补抽高清帧');
  expect(card).toHaveTextContent('已补抽 00:18 高清帧');
  expect(card.querySelector('img')).toHaveAttribute('src', 'data:image/webp;base64,AAAA');
});
it('drops the instruction textarea and shows the material summary and one-click button', () => {
  render(<PipelineBanner materialSummary="✓ 语音转写 · 关键帧 6 张 · 探针线索 4 条" onStart={() => {}} onStop={() => {}} busy={false} ready message="" />);
  expect(screen.queryByLabelText('补充整理要求')).toBeNull();
  expect(screen.getByText(/关键帧 6 张/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '一键整理会话' })).toBeEnabled();
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/agent-transcript.test.tsx`　Expected: FAIL——组件不存在 / `PipelineBanner` 仍要求 `instruction`。
- [ ] **Step 3: 实现**　按 Interfaces。`CopilotView` 内部改为 `<AgentTranscript …/>`；输入框运行中**可输入并回车 = steer**（placeholder「输入补充要求，运行中发送即插话纠偏」），旁边保留「停止生成」与「撤销本轮修改」。`Workbench.tsx` 删除 `instruction` state、`instructionHidden`、`showPromptAction`、`promptAction`；`materialSummary` 由 `pipelineMaterialSummary({ transcripts, frames, events })` 生成（放在 `components/pipelineCollapse.ts` 旁并单测）。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/agent-transcript.test.tsx tests/workbench-review-navigation.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: replace the instruction box with a material status bar and a live agent transcript"`

---

### Task 9: E2E、真机验证、全量门禁与发布包

**Files:**
- Modify: `e2e/70-stage5-workbench.spec.ts`（L202–232 断言改为新 UI：无「补充整理要求」、有素材状态条、对话流出现工具卡片与 `records_changed` 后的事项计数）
- Create: `e2e/92-live-agent-organize.spec.ts`（复用 `91-live-organize.spec.ts` 的 `WL_LIVE_BYOK_*` 凭据注入；断言 ≥2 次请求、≥1 次 `create_item`、最终轮 `content` 为自然语言且不含 `{`、UI 无「JSON」错误）
- Modify: `scripts/verify-build.mjs`（断言 background bundle 内**不含** `@aws-sdk` / `BedrockRuntimeClient` / `GoogleGenAI` 字符串、不含 `node:` 导入）
- Create: `docs/superpowers/plans/2026-12-03-pi-agent-workbench.progress.md`

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm test:coverage && pnpm build && pnpm license:check`（全部退出 0；覆盖率 `src/ai` / `src/shared` / `src/state` ≥85%）
- [ ] `pnpm test:e2e`（退出 0）
- [ ] 真机：用 `glm-5.4`（`WL_LIVE_BYOK_*`）对一段真实短录屏执行 `92-live-agent-organize`，记录模型、Tier、请求轮次、工具调用数、耗时与「无 JSON 报错」证据到进度台账
- [ ] `pnpm zip`；更新 `.output/` 发布包 SHA-256 与进度台账；`git commit -m "test: verify and package the pi agent workbench"`

## 审核与交接

当前交付为实施计划。用户已要求「输出详细重构计划后直接按 TDD 推进实现与全量验收」，故计划保存后按 Task 1 → 9 以 Native 方式执行（本会话内实现，每个 Task 结束跑该 Task 的针对性测试，Task 9 跑全量门禁）。

# 工作台增量整理与截断续写实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**　真实浏览器短录屏「一键整理」不再报「模型返回的 JSON 不完整」；清单与文档改为多轮增量写入；长输出自动续写。

**架构**　保留 Background 状态机、`wl/workbench-stream` Port、会话级快照提交与单步撤销。`parseWorkbenchOutput` 改为「直接解析 → 最外围栏剥离 → 括号平衡扫描 → 截断识别」分级容错；工具集增加 `create_item` / `create_document` / `append_document_section`；`workbench.ts` 改为最多 8 轮、单轮最多 10 个工具调用的 Agent Loop；非工具模型在文档目标下直接流式输出 Markdown；`modelProxy.ts` 注入 `maxOutputTokens`（默认 16384），超限 400 自动降级重试一次；SSE/transport 向上返回 `finishReason`，遇 `length`/`max_tokens` 自动续写最多 3 轮。

**技术栈**　TypeScript ≥5.4、zod v4、Vitest、React 19 + Tailwind v4、Playwright。

**规格**　用户 2026-12-02 任务说明 §1–§3（真实故障现象、3 个耦合根因、任务 A–D 规格与验收标准）。

## 当前仓库核对（2026-12-02，分支 `main`，HEAD `606688a`）

| 区域 | 当前证据 | 计划覆盖 |
| --- | --- | --- |
| JSON 提取 | [structuredOutput.ts:20](../../../src/ai/structuredOutput.ts#L20) 非贪婪围栏正则在字段内首个 ```` ``` ```` 处截断；L25 把「开头像 JSON 且解析失败」一律判为不完整 | 任务 1 |
| 工具集 | [workbenchTools.ts:32-46](../../../src/ai/workbenchTools.ts#L32-L46) 只有 `update_item` / `merge_items` / `delete_item` / `update_document` / `request_extra_frame` | 任务 2 |
| Agent Loop | [workbench.ts:574-692](../../../src/background/workbench.ts#L574-L692) 仅 1 轮工具 + 1 轮 follow-up；L588 单轮最多 5 次工具调用 | 任务 3 |
| 文档降级 | [workbench.ts:570-572](../../../src/background/workbench.ts#L570-L572) 非工具模型一律 `completeWorkbench(..., ModelOutputSchema)`，强迫整篇 Markdown 进 JSON | 任务 3 |
| 输出 Token | [modelProxy.ts:266-328](../../../src/background/modelProxy.ts#L266-L328) 不注入 `max_tokens`；[schema.ts:245-259](../../../src/types/schema.ts#L245-L259) 无 `maxOutputTokens` | 任务 4 |
| finishReason | [workbenchSse.ts:121,155](../../../src/background/workbenchSse.ts#L121) 读到 `finish_reason` 只用于判定 finished，聚合结果不带 | 任务 5 |
| 设置页 | [CapabilityFields.tsx](../../../entrypoints/options/components/CapabilityFields.tsx) 无输出 Token 上限输入 | 任务 4 |
| 侧栏 | [PipelineBanner.tsx](../../../entrypoints/sidepanel/components/PipelineBanner.tsx) 始终展开 textarea + 四步进度 | 任务 6 |

## 全局约束

- 每个任务 RED → GREEN → 重构，测试与实现同 commit；提交前 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全绿（AGENTS.md §4–§5）。
- 不新增依赖；密钥仍只在 Background 出现；IndexedDB 写入仍只经 `commitWorkbenchRecords` 单事务；取消或最终轮报错不落库。
- 覆盖率阈值：`src/ai/`、`src/shared/`、`src/state/` ≥85% 行覆盖。
- 新增 Schema 字段对旧已保存配置兼容：缺省即默认值，不报错。
- 所有用户可见文案为简体中文；错误区分「语法提取失败」与「上游达到 Token 上限截断」。

## 优先审查点（Review Focus）

1. 模型在 `markdown` 字段里输出含 ```` ```ts ```` / ```` ```json ```` 代码块的长文档 → 必须完整解析（任务 1 测试）。
2. 上游先输出自然语言再输出 JSON，或 JSON 之后带尾注 → 平衡扫描提取首个完整顶层对象（任务 1 测试）。
3. 真实截断且续写轮次耗尽 → 返回可读提示，且暂存的 `create_item` 不落库（任务 5 测试）。
4. `create_item` 引用不存在或外会话的关键帧 ID → 过滤该引用，事项仍创建（任务 2 测试）。
5. 用户 Extra Body 显式设置 `max_tokens` → 以用户为准（任务 4 测试）。
6. 侧栏已有产物且非运行中 → 顶部面板默认折叠为紧凑单行条（任务 6 测试）。

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `src/ai/structuredOutput.ts` | JSON 提取分级容错 + 截断识别 |
| `src/ai/workbenchTools.ts` | 工具 Schema 与暂存/执行（含 3 个增量工具） |
| `src/background/workbench.ts` | 编排：Agent Loop、续写、降级、提示词 |
| `src/background/workbenchTransport.ts` | 协议体构建与解析；多轮会话续接；返回 `finishReason` |
| `src/background/workbenchSse.ts` | SSE 聚合，保留 `finish_reason` / `finishReason` |
| `src/background/modelProxy.ts` | `maxOutputTokens` 注入、400 超限降级重试 |
| `src/types/schema.ts` | `maxOutputTokens` 能力字段 |
| `entrypoints/options/components/CapabilityFields.tsx` | 设置页数字输入 |
| `entrypoints/sidepanel/components/PipelineBanner.tsx`、`Workbench.tsx` | 折叠态 |
| `tests/workbench.test.ts` | 任务 1、2 单测 |
| `tests/workbench-service.test.ts` | 任务 3、5 单测 |
| `tests/workbench-transport.test.ts` | 任务 3、5 单测 |
| `tests/workbench-sse.test.ts` | 任务 5 单测 |
| `tests/model-proxy.test.ts` | 任务 4 单测 |

---

### Task 1: JSON 提取分级容错与截断识别

**Files:**
- Modify: `src/ai/structuredOutput.ts`
- Test: `tests/workbench.test.ts`

**Interfaces:**
- Produces: `parseWorkbenchOutput(text: string): ModelOutput`（签名不变）；导出 `class WorkbenchOutputError extends Error { readonly truncated: boolean }`；导出 `extractJsonObject(text: string): string | undefined`（返回首个括号平衡的顶层 `{…}` 文本）。

- [ ] **Step 1: 写失败测试**

```ts
it('parses a fenced response whose markdown field contains ts and json code blocks', () => {
  const markdown = ['# Title', '', '```ts', 'const a = 1;', '```', '', '```json', '{"a":1}', '```'].join('\n');
  const expected = { action: 'convert_to_document' as const, title: 'T', markdown };
  expect(parseWorkbenchOutput('```json\n' + JSON.stringify(expected) + '\n```')).toEqual(expected);
});
it('extracts the first balanced object from prose-wrapped or trailing JSON', () => {
  const body = JSON.stringify({ action: 'message', content: 'Done' });
  expect(parseWorkbenchOutput('Here is the result:\n' + body + '\n\nThat is all.')).toEqual({ action: 'message', content: 'Done' });
  expect(extractJsonObject('x {"a":{"b":"} ] \\" "}} y')).toBe('{"a":{"b":"} ] \\" "}}');
});
it('distinguishes upstream truncation from a syntax failure', () => {
  expect(() => parseWorkbenchOutput('{"action":"message","content":"unclosed')).toThrow(WorkbenchOutputError);
  expect(() => parseWorkbenchOutput('{"action":"message","content":"unclosed')).toThrow(/Token 上限/);
  expect(() => parseWorkbenchOutput('{"action":"message","content":1,}')).toThrow(/没有可用内容|无效/);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench.test.ts`　Expected: FAIL——第一个用例返回 `{ action: 'message', content: … }` 而非文档；`extractJsonObject` / `WorkbenchOutputError` 未定义。
- [ ] **Step 3: 实现**　`stripOuterFence` 仅剥 `^```(?:json)?\r?\n` 与 `\r?\n```$`；直接 `JSON.parse`；失败则 `extractJsonObject`（从首个 `{` 起扫描，`{`/`[` 深度 +1、`}`/`]` −1，字符串态内 `\\` 跳过下一字符、`"` 退出，深度归零即返回）；仍失败且文本以 ```` ``` ```` 或 `{` 开头 → `throw new WorkbenchOutputError('模型返回的 JSON 不完整（上游可能达到输出 Token 上限），请重试或在设置中提高「最大输出 Token 上限」', true)`；其它情况保持现有 `{ action: 'message', content }` 自然语言分支与「没有可用内容」错误。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git add src/ai/structuredOutput.ts tests/workbench.test.ts && git commit -m "fix: extract workbench JSON with bracket balancing and name upstream truncation"`

---

### Task 2: 增量写入工具 `create_item` / `create_document` / `append_document_section`

**Files:**
- Modify: `src/ai/workbenchTools.ts`
- Test: `tests/workbench.test.ts`

**Interfaces:**
- Produces（加入 `WorkbenchToolCallSchema` discriminated union）:
  - `{ tool: 'create_item', args: { title: string(min1,max200); summary?: string; kind?: string(min1); severity?: enum; steps?: ReproStep[]; suspectedCodeLocations?; sourceQuote?; screenshotIds?: uuid[]; confidence: number(0..1) } }` → 结果 `data: { itemId, index, totalCreated }`
  - `{ tool: 'create_document', args: { title: string(min1); markdown?: string } }` → 结果 `data: { documentId }`
  - `{ tool: 'append_document_section', args: { documentId: uuid; sectionMarkdown: string(min1) } }` → 结果 `data: { documentId, currentVersion }`
- `applyTool` 的 `repository` 增 `putDocument` 已有；`create_*` 在 `stageWorkbenchTool` 下只改 `records`。
- `undo` 闭包：`create_item` → 删除该 id；`create_document` → 删除该 id；`append_document_section` → 恢复 previous。

- [ ] **Step 1: 写失败测试**

```ts
it('stages create_item with a server-assigned id and filters unknown frame ids in the workbench layer', async () => {
  const records = { items: [item()], documents: [doc()] };
  const result = await stageWorkbenchTool({ sessionId }, records, { tool: 'create_item', args: { title: 'New', confidence: 0.8 } });
  expect(result.data).toMatchObject({ index: 2, totalCreated: 2 });
  expect(records.items.at(-1)).toMatchObject({ sessionId, index: 2, title: 'New', reviewStatus: 'pending' });
  expect(await listItemsBySession(storage, sessionId)).toHaveLength(2); // 未落库
  await result.undo?.();
  expect(records.items).toHaveLength(1);
});
it('stages create_document and append_document_section with versions, and undoes both', async () => {
  const records = { items: [], documents: [] };
  const created = await stageWorkbenchTool({ sessionId }, records, { tool: 'create_document', args: { title: 'SOP', markdown: '# SOP' } });
  const documentId = (created.data as { documentId: string }).documentId;
  const appended = await stageWorkbenchTool({ sessionId }, records, { tool: 'append_document_section', args: { documentId, sectionMarkdown: '## Step 1' } });
  expect(appended.data).toEqual({ documentId, currentVersion: 2 });
  expect(records.documents[0]?.markdown).toBe('# SOP\n\n## Step 1');
  await appended.undo?.();
  expect(records.documents[0]?.markdown).toBe('# SOP');
  await created.undo?.();
  expect(records.documents).toHaveLength(0);
});
it('rejects append_document_section for a document outside the session', async () => {
  await expect(stageWorkbenchTool({ sessionId }, { items: [], documents: [] },
    { tool: 'append_document_section', args: { documentId, sectionMarkdown: 'x' } })).rejects.toThrow('不属于当前会话');
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench.test.ts`　Expected: FAIL——`WorkbenchToolCallSchema` 不识别 `create_item`。
- [ ] **Step 3: 实现**　在 `WorkbenchToolCallSchema` 增加 3 个 literal；`applyTool` 增加 3 个分支：`create_item` 以 `id()` 风格 `crypto.randomUUID()` 生成 id，`index = records.items.length + 1`，`StructuredItemSchema.parse({...args, id, sessionId, index, kind: args.kind ?? 'note', reviewStatus: 'pending'})`；`create_document` 生成 id，`GeneratedDocumentSchema.parse({ id, sessionId, title, markdown: args.markdown ?? '', currentVersion: 1, versions: [], updatedAt: Date.now() })`；`append_document_section` 查 previous、`markdown = previous.markdown + '\n\n' + sectionMarkdown`、`currentVersion + 1`、追加 `versions` 条目，与现有 `update_document` 版本语义一致。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: add incremental create_item, create_document and append_document_section tools"`

---

### Task 3: transport 多轮会话续接、`finishReason` 透传与 Markdown 直出

**Files:**
- Modify: `src/background/workbenchSse.ts`、`src/background/workbenchTransport.ts`
- Test: `tests/workbench-sse.test.ts`、`tests/workbench-transport.test.ts`

**Interfaces:**
- Produces（`workbenchSse.ts`）: 聚合结果保留 `choices[0].finish_reason` 与 `candidates[0].finishReason`。
- Produces（`workbenchTransport.ts`）:
  - `export type WorkbenchFinishReason = 'stop' | 'length' | 'max_tokens' | 'tool_calls' | 'content_filter' | 'other'`
  - `export function normalizeFinishReason(raw: unknown, protocol): WorkbenchFinishReason | undefined`（OpenAI `finish_reason` 原样小写映射；Gemini `STOP→stop`、`MAX_TOKENS→max_tokens`、`MALFORMED_FUNCTION_CALL/UNEXPECTED_TOOL_CALL→other`）
  - `WorkbenchToolTurn` 增 `finishReason?: WorkbenchFinishReason`
  - `export interface WorkbenchConversationEntry { turn: WorkbenchToolTurn; results: ReadonlyArray<{ call: WorkbenchToolInvocation; result: JsonRecord }> }`
  - `export async function continueWorkbenchConversation(profile, initial: { prompt; media; systemPrompt }, history: WorkbenchConversationEntry[], tail: { kind: 'tool_results'; results } | { kind: 'continue' }, request, options): Promise<WorkbenchToolTurn>`——按协议重放 `system + 初始 user + [assistant(tool_calls) + tool 结果]* + tail`；`tail.kind === 'continue'` 追加 user 指令「输出因达到模型 Token 上限而中断。请从中断处紧接继续，勿重复已写入事项或章节。」
  - `export async function completeWorkbenchMarkdown(profile, prompt, media, request, options): Promise<{ markdown: string; finishReason?: WorkbenchFinishReason }>`——不注入任何 `response_format` / Gemini JSON 配置。
  - `completeWorkbenchToolFollowUp` 保留，内部改为调用 `continueWorkbenchConversation`，行为不变。

- [ ] **Step 1: 写失败测试**

```ts
// tests/workbench-sse.test.ts
it('keeps the upstream finish reason in the aggregated response', async () => {
  const response = streamResponse('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n');
  await expect(consumeWorkbenchSse(response, 'openai_compatible', vi.fn())).resolves.toMatchObject({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] });
  const gemini = streamResponse('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason: 'MAX_TOKENS' }] }) + '\n\n');
  await expect(consumeWorkbenchSse(gemini, 'google_gemini', vi.fn())).resolves.toMatchObject({ candidates: [{ finishReason: 'MAX_TOKENS' }] });
});
// tests/workbench-transport.test.ts
it('normalizes finish reasons and continues a truncated conversation without repeating tool history', async () => {
  expect(normalizeFinishReason({ choices: [{ finish_reason: 'length' }] }, 'openai_compatible')).toBe('length');
  expect(normalizeFinishReason({ candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'google_gemini')).toBe('max_tokens');
  const first = await completeWorkbenchToolTurn(toolProfile, 'first', { images: [] }, vi.fn().mockResolvedValue({ choices: [{ finish_reason: 'length', message: { content: '{"action":"convert_to_document","title":"T","markdown":"# Part 1' } }] } }));
  expect(first.finishReason).toBe('length');
  const request = vi.fn().mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: '{"action":"message","content":"done"}' } }] });
  await continueWorkbenchConversation(toolProfile, { prompt: 'first', media: { images: [] } }, [{ turn: first, results: [] }], { kind: 'continue' }, request);
  const messages = request.mock.calls[0]?.[1].messages as Array<Record<string, unknown>>;
  expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  expect(messages[2]?.content).toEqual([{ type: 'text', text: expect.stringContaining('从中断处紧接继续') }]);
});
it('streams native markdown without any response_format for the document path', async () => {
  const stream = vi.fn().mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"# Title\\n"},"finish_reason":"stop"}]}\\n\\ndata: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } }));
  const request = vi.fn();
  const result = await completeWorkbenchMarkdown(profile, 'write', { images: [] }, request, { stream });
  expect(result).toEqual({ markdown: '# Title\n', finishReason: 'stop' });
  expect(request).not.toHaveBeenCalled();
  expect(JSON.stringify(stream.mock.calls[0]?.[1])).not.toContain('response_format');
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench-sse.test.ts tests/workbench-transport.test.ts`　Expected: FAIL——聚合结果无 `finish_reason`；`normalizeFinishReason` / `continueWorkbenchConversation` / `completeWorkbenchMarkdown` 未定义。
- [ ] **Step 3: 实现**　`collectOpenAi` 记录最后一个非空 `finish_reason` 写入 `choices[0]`；`collectGemini` 同理写 `candidates[0].finishReason`。`extractToolTurn` 调 `normalizeFinishReason` 填 `finishReason`。`continueWorkbenchConversation` 复用现有 `conversationBody` + `addToolDeclarations(profile, body, enabled)`：历史 assistant 轮有 toolCalls 时 `tool_choice: 'none'` 仅对最终轮生效；tail `continue` 时允许 `tool_choice: 'auto'`（续写仍可调工具）。`completeWorkbenchMarkdown` 走 `requestTurn` 并 `extractText`。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench-sse.test.ts tests/workbench-transport.test.ts`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: surface finish reasons, continue conversations and stream native markdown"`

---

### Task 4: `maxOutputTokens` Schema、设置页与 `modelProxy` 注入/降级

**Files:**
- Modify: `src/types/schema.ts`、`entrypoints/options/components/CapabilityFields.tsx`、`src/background/modelProxy.ts`
- Test: `tests/schema.test.ts`、`tests/model-proxy.test.ts`

**Interfaces:**
- Produces: `ModelCapabilityProfileSchema.maxOutputTokens: z.number().int().min(1024).max(65536).optional()`；`export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384`（schema.ts）。
- `modelProxy.completionBody`：OpenAI 系 `request.max_tokens ??= maxOutputTokens`；`modelId` 匹配 `/^(?:o[134]|gpt-5)/i` 或 `protocol === 'openai_native'` 时写 `max_completion_tokens`；Gemini `generationConfig.maxOutputTokens`。用户 `extraBody` 或调用方 body 已含对应键时不覆盖。
- 400 且错误文本匹配 `/max_(?:completion_)?tokens|maxOutputTokens/i` 且含 `exceed|greater|less than|maximum|too large|超过|上限|不能大于/i` → 降级到 `8192`（若原值 ≤ 8192 则 `4096`）重试一次。

- [ ] **Step 1: 写失败测试**

```ts
// tests/schema.test.ts
it('accepts an optional bounded maxOutputTokens and keeps old profiles valid', () => {
  expect(ModelProfileSchema.parse(profileWithoutField).capabilities.maxOutputTokens).toBeUndefined();
  for (const bad of [1023, 65537, 1500.5]) expect(ModelProfileSchema.safeParse({ ...profile, capabilities: { ...caps, maxOutputTokens: bad } }).success).toBe(false);
  expect(ModelProfileSchema.parse({ ...profile, capabilities: { ...caps, maxOutputTokens: 32768 } }).capabilities.maxOutputTokens).toBe(32768);
});
// tests/model-proxy.test.ts
it('injects the default 16384 output tokens and maps reasoning models to max_completion_tokens', async () => {
  const fetchImpl = vi.fn().mockResolvedValue(response({}));
  const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
  await proxy.requestCompletion(profile, { messages: [] });
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(16384);
  const reasoning = ModelProfileSchema.parse({ ...profile, protocol: 'openai_native', modelId: 'gpt-5.4', baseUrl: 'https://api.openai.com/v1', extraBody: {} });
  await proxy.requestCompletion(reasoning, { messages: [] });
  const body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
  expect(body.max_completion_tokens).toBe(16384); expect(body).not.toHaveProperty('max_tokens');
});
it('lets explicit extra body and Gemini generation config override the default', async () => {
  const fetchImpl = vi.fn().mockResolvedValue(response({}));
  const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
  await proxy.requestCompletion({ ...profile, extraBody: { max_tokens: 4096 } }, { messages: [] });
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(4096);
  await proxy.requestCompletion(ModelProfileSchema.parse({ ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', extraBody: {} }), { contents: [] });
  expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).generationConfig.maxOutputTokens).toBe(16384);
});
it('retries once with 8192 when the endpoint rejects the requested token limit', async () => {
  const fetchImpl = vi.fn()
    .mockResolvedValueOnce(response({ error: { message: 'max_tokens must be less than or equal to 8192' } }, { status: 400 }))
    .mockResolvedValueOnce(response({ choices: [{ message: { content: 'ok' } }] }));
  const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
  await expect(proxy.requestCompletion(profile, { messages: [] })).resolves.toMatchObject({ choices: expect.any(Array) });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).max_tokens).toBe(8192);
  const unrelated = createModelProxy({ hasPermission: async () => true, fetchImpl: vi.fn().mockResolvedValueOnce(response({ error: { message: 'invalid model' } }, { status: 400 })) });
  await expect(unrelated.requestCompletion(profile, { messages: [] })).rejects.toThrow(/HTTP 400/);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/schema.test.ts tests/model-proxy.test.ts`　Expected: FAIL。
- [ ] **Step 3: 实现**　按 Interfaces。`fetchCompletion` 内部对 400 超限做一次重试（同一 `signal`）。`CapabilityFields.tsx` 在「最大请求体（MB）」旁增加 `<label>最大输出 Token 上限（1024–65536）<input type="number" …/></label>` 与说明 `<p>思考模型会占用部分输出额度，建议 ≥ 16384。</p>`。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/schema.test.ts tests/model-proxy.test.ts`　Expected: PASS（既有 `toEqual({...})` 全量断言按规格补上 `max_tokens: 16384`）。
- [ ] **Step 5: 提交**　`git commit -m "feat: pass maxOutputTokens to providers and degrade once on token-limit errors"`

---

### Task 5: `workbench.ts` Agent Loop、文档直出降级与截断自动续写

**Files:**
- Modify: `src/background/workbench.ts`
- Test: `tests/workbench-service.test.ts`

**Interfaces:**
- Consumes: Task 2 工具；Task 3 `continueWorkbenchConversation` / `completeWorkbenchMarkdown` / `WorkbenchFinishReason`。
- Produces: `export const MAX_AGENT_ROUNDS = 8`、`export const MAX_TOOL_CALLS_PER_ROUND = 10`、`export const MAX_CONTINUATIONS = 3`；`buildAgentSystemPrompt(expectedView)` 固定文案含关键词 `create_item`、`append_document_section`。
- 每轮工具结果 `tool_start` / `tool_done` 实时 `emit`；`records` 仍只在最终 `commitWorkbenchRecords` 落库。
- 降级：`!useModelTools && template.expectedView === 'document'` → `completeWorkbenchMarkdown`，结果经 `sanitizeScreenshotReferences` 后 `applyOutput`（`action: 'convert_to_document'`）。
- 续写：最终轮 `finishReason ∈ {'length','max_tokens'}` → 最多 `MAX_CONTINUATIONS` 次 `continueWorkbenchConversation(..., { kind: 'continue' })`，拼接 `content`（Markdown 直接拼接；JSON 则按任务 1 提取器解析，截断时用 `extractJsonObject` 抢救已完整闭合的前序 `items`）；耗尽仍截断 → 返回 `{ ok: false, error: '模型输出连续 N 次达到 Token 上限…' }` 且不落库。

- [ ] **Step 1: 写失败测试**

```ts
it('runs a multi-round agent loop that creates items incrementally and commits once', async () => {
  const toolProfile = { ...profile, capabilities: { ...profile.capabilities, supportsToolCalling: true } };
  const call = (id: string, args: unknown) => ({ id, type: 'function', function: { name: 'create_item', arguments: JSON.stringify(args) } });
  const requestCompletion = vi.fn()
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call('c1', { title: 'First', confidence: 0.9 }), call('c2', { title: 'Second', confidence: 0.8 })] } }] })
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call('c3', { title: 'Third', confidence: 0.7, screenshotIds: [extraFrameId] })] } }] })
    .mockResolvedValueOnce(completion({ action: 'message', content: 'Created three items.' }));
  const events: unknown[] = [];
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [toolProfile], modelProxy: { requestCompletion } });
  await expect(service.organize(base, { emit: (e) => events.push(e) })).resolves.toMatchObject({ ok: true, view: 'checklist' });
  expect(requestCompletion).toHaveBeenCalledTimes(3);
  expect(events.filter((e) => (e as { type: string }).type === 'tool_start')).toHaveLength(3);
  expect(events.filter((e) => (e as { type: string }).type === 'tool_done')).toHaveLength(3);
  const items = await listItemsBySession(storage, sessionId);
  expect(items.map(({ title }) => title)).toEqual(['First', 'Second', 'Third']);
  expect(items[2]?.screenshotIds).toEqual([extraFrameId]);
  const systemPrompt = JSON.stringify(requestCompletion.mock.calls[0]?.[1]).match(/create_item/)?.[0];
  expect(systemPrompt).toBe('create_item');
});
it('does not commit staged create_item calls when a later round fails', async () => {
  const requestCompletion = vi.fn()
    .mockResolvedValueOnce({ choices: [{ message: { tool_calls: [call('c1', { title: 'Doomed', confidence: 0.9 })] } }] })
    .mockRejectedValueOnce(new Error('upstream failed'));
  await expect(service.chat({ ...base, instruction: 'create' })).resolves.toMatchObject({ ok: false });
  expect(await listItemsBySession(storage, sessionId)).toEqual([]);
});
it('continues a length-truncated markdown response and merges it', async () => {
  const documentTemplate = BUILT_IN_OUTPUT_TEMPLATES.find((t) => t.id === 'builtin:sop-tutorial')!;
  const requestCompletion = vi.fn()
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'length', message: { content: '# SOP\n\n1. Open' } }] })
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: ' checkout.\n2. Submit.' } }] });
  const service = createWorkbenchService({ ...baseDeps, profiles: async () => [profile], templates: async () => [documentTemplate] });
  await expect(service.organize({ ...base, templateId: documentTemplate.id })).resolves.toMatchObject({ ok: true, view: 'document' });
  expect(requestCompletion).toHaveBeenCalledTimes(2);
  expect((await listDocumentsBySession(storage, sessionId))[0]?.markdown).toBe('# SOP\n\n1. Open checkout.\n2. Submit.');
  expect(JSON.stringify(requestCompletion.mock.calls[1]?.[1])).toContain('从中断处紧接继续');
});
it('reports a readable error after the continuation budget is exhausted without committing', async () => {
  const requestCompletion = vi.fn().mockResolvedValue({ choices: [{ finish_reason: 'length', message: { content: '# never ends' } }] });
  const result = await service.organize({ ...base, templateId: 'builtin:sop-tutorial' });
  expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Token 上限/) });
  expect(requestCompletion).toHaveBeenCalledTimes(1 + 3);
  expect(await listDocumentsBySession(storage, sessionId)).toEqual([]);
});
```

- [ ] **Step 2: 运行确认失败**　Run: `pnpm test tests/workbench-service.test.ts`　Expected: FAIL。
- [ ] **Step 3: 实现**　把现有「单轮工具 + follow-up」块重写为 `for round in 0..MAX_AGENT_ROUNDS`：每轮调 `continueWorkbenchConversation`（第 0 轮用 `completeWorkbenchToolTurn`），执行至多 `MAX_TOOL_CALLS_PER_ROUND` 个工具并推事件，`toolCalls.length === 0` 即最终轮；最终轮按 `finishReason` 进入续写循环。`sanitizeToolCall` 扩展到 `create_item`（过滤不在 `availableFrameIds` 的 `screenshotIds` 与 `steps[].screenshotId`）。非工具文档直出走 `completeWorkbenchMarkdown` + 续写。
- [ ] **Step 4: 运行确认通过**　Run: `pnpm test tests/workbench-service.test.ts`　Expected: PASS（既有 `commits staged tool mutations only after a successful current response` 四分支仍通过）。
- [ ] **Step 5: 提交**　`git commit -m "feat: organize through a bounded agent loop with automatic continuation"`

---

### Task 6: 侧栏折叠已整理面板

**Files:**
- Modify: `entrypoints/sidepanel/components/PipelineBanner.tsx`、`entrypoints/sidepanel/Workbench.tsx`
- Test: `tests/workbench-review-navigation.test.ts`（或新建 `tests/pipeline-banner.test.tsx`，与既有 React 测试方式一致）

**Interfaces:**
- `PipelineBanner` 新增 prop `compact?: boolean`：为 true 时只渲染一行 `<div>`——状态摘要文本 + 「重新整理」按钮（`aria-expanded` 切换）；点击展开为现有完整面板。
- `Workbench.tsx`：`const hasOutput = data.items.length > 0 || data.document !== undefined`；`hasOutput && !busy` 时初始 `compact = true`；用户点击「重新整理」或「一键整理会话」后保持展开；运行中始终展开。

- [ ] **Step 1: 写失败测试**　渲染 `<PipelineBanner compact … />`，断言「四步整理进度」列表不存在、「重新整理」按钮存在且 `aria-expanded="false"`；点击后列表出现。`Workbench` 层：已有产物且非运行中时 `compact` 为 true（通过 data 属性 `data-compact="true"` 断言）。
- [ ] **Step 2: 运行确认失败**　Run: 对应测试文件　Expected: FAIL。
- [ ] **Step 3: 实现**　按 Interfaces。同步更新 `e2e/70-stage5-workbench.spec.ts` L427–433：该用例是「新会话无产物」，行为不变，无需改动；若有用例依赖已整理会话展开态，改为先点「重新整理」。
- [ ] **Step 4: 运行确认通过**　Run: 该测试 + `pnpm test`　Expected: PASS
- [ ] **Step 5: 提交**　`git commit -m "feat: collapse the pipeline panel once a session has organized output"`

---

### Task 7: 全量门禁、真机验证与发布包

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm test:coverage && pnpm build && pnpm license:check`（全部退出 0）
- [ ] `pnpm test:e2e`（退出 0）
- [ ] 真机：若 `chrome.storage.local` 已配置模型凭据，用一段短录屏执行「一键整理」，确认不再出现「JSON 不完整」；记录模型、Tier、耗时与结果到 [进度台账](2026-12-02-incremental-workbench.progress.md)。
- [ ] `pnpm zip`；更新 `.output/` 发布包与进度台账；`git commit -m "test: verify and package the incremental workbench"`。

## 审核与交接

当前交付为实施计划。用户已要求「确认无误后直接按 TDD 推进」，故计划保存后即按 Task 1 → 7 顺序以 Native 方式执行（本会话内实现，每个 Task 结束跑该 Task 的针对性测试，Task 7 跑全量门禁）。

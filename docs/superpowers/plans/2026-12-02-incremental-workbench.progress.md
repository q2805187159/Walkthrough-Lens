# 工作台增量整理与截断续写进度

配套 [实施计划](2026-12-02-incremental-workbench.md)。实施从分支 `main` HEAD `606688a` 派生，2026-12-02 完成。

## 已核对的基线

| 检查 | 结果 |
| --- | --- |
| Git | `main`，HEAD `606688a`，工作区干净 |
| `pnpm test` | 65 个文件，704 个单测通过 |
| 根因核对 | 用户定位的 3 处硬伤均在代码中证实：围栏正则误截断、缺少增量写入工具、未透传 `maxOutputTokens` / `finishReason` |

## 提交台账

| # | 意图 | SHA |
| --- | --- | --- |
| 1 | `fix:` JSON 提取改为括号平衡扫描，区分截断与语法错误 | `7b1dbf6` |
| 2 | `feat:` 增量写入工具 `create_item` / `create_document` / `append_document_section` | `5be9949` |
| 3 | `feat:` SSE/transport 透传 `finishReason`，多轮会话续接，Markdown 直出 | `68a77ef` |
| 4 | `feat:` `maxOutputTokens`（默认 16384）透传与 400 超限降级重试 | `5cfdaa9` |
| 5 | `feat:` 8 轮 Agent Loop（单轮 ≤10 工具）与截断自动续写（≤3 轮） | `bfd10be` |
| 6 | `feat:` 已整理会话折叠顶部面板为紧凑单行条 | `0269fc4` |
| 7 | `fix:` 文档直出按结构化输出能力路由，并解包 JSON 信封 | `a58b8cb` |
| 8 | `fix:` handoff 结算期间保持面板展开；E2E 断言折叠态 | `1fa8bd9` |
| 9 | `docs:` 验收与发布台账 | `effdf45` |
| 10 | `test:` 真实 GLM-5.4 端点的 Agent Loop 整理验证（`e2e/91-live-organize.spec.ts`） | 本提交 |

## 验收证据（2026-12-02）

| 门禁 | 结果 |
| --- | --- |
| `pnpm typecheck` | 退出 0 |
| `pnpm lint` | 退出 0 |
| `pnpm test` | 66 个文件，**738** 个单测通过 || `pnpm test:coverage` | 退出 0；行覆盖 `src/ai` **95.80%**、`src/shared` **89.10%**、`src/state` **100%**（阈值 85%） |
| `pnpm build` | 退出 0；WXT + manifest 入口完整性断言通过 |
| `pnpm license:check` | 退出 0；181 个运行时依赖全部过白名单 |
| `pnpm test:e2e` | 退出 0；Windows Playwright Chromium **25/25** 通过（含 35s 静默、停止、断线重连） |
| `pnpm zip` | 退出 0；`.output/walkthrough-lens-0.1.0-chrome.zip` 7.27 MB，SHA-256 `59DBA56370E07E43FD9951F0FAF5906B5973BEACC268ECB8B5DB4062F4EA2C4B` |
| 发布包内容核验 | bundle 内含 `create_item`、`append_document_section`、「从中断处紧接继续」、`maxOutputTokens`、`max_completion_tokens`、「重新整理」、「最大输出 Token 上限」、`data-compact` |

## 实施中的设计修正

- **文档直出的触发条件**收窄为 `expectedView === 'document' && supportsStructuredOutput === 'prompt_fallback'`。`json_schema` / `json_object` 端点会强制 JSON，直出会把 JSON 原文当 Markdown 展示；这类端点继续走结构化路径 + 续写。E2E 暴露此问题后修正。
- **JSON 信封解包**：`prompt_fallback` 端点即便被要求输出 Markdown 仍可能返回 JSON，直出路径先尝试 `parseWorkbenchOutput` 提取 `title` / `markdown`，失败才按原生 Markdown 处理。
- **用户显式 Token 上限不降级**：仅对扩展注入的默认值做 400 超限降级（16384 → 8192 → 4096）；用户在 Extra Body 显式设置的值被拒时直接报错，尊重用户意图。
- **截断不再逐级降级输出契约**：`completeWorkbench` 遇 `finishReason ∈ {length, max_tokens}` 立即抛 `WorkbenchTruncatedError`，由 `workbench.ts` 续写后再用容错提取器解析，避免换 `response_format` 白白多耗 2 次请求。
- **面板折叠的结算条件**：设置或 handoff 未就绪时不折叠，避免录制结束交接时「补充要求」输入框先出现再被收起。

## 真机验证（2026-12-02，GLM-5.4 真实端点）

凭据经环境变量 `WL_LIVE_BYOK_URL/KEY/MODEL` 注入，未写入任何文件；证据 JSON 只含布尔请求形状与 HTTP 状态。

| 测试 | 结果 | 证据 |
| --- | --- | --- |
| `e2e/90-live-byok.spec.ts`（既有 smoke） | 通过，5.4s | HTTP 200、流式、图片送达、回复可读且基于证据 |
| `e2e/91-live-organize.spec.ts`（本次新增，复现原始故障路径） | **通过，46.3s** | 见下表 |

`91-live-organize` 实测数据：内置「录屏走查」清单模板、合成短录屏（1 帧 + 2 句转写 + 1 条带探针的 `console_error`）、`supportsToolCalling: true`、`json_object`、**不限制 Token、不关闭思考**。

| 指标 | 实测值 |
| --- | --- |
| 模型 / 耗时 | glm-5.4 / 42,818 ms |
| 请求轮次 | 2（初始工具轮 → 带 `role: tool` 结果的收尾轮） |
| 每次请求 | HTTP 200、`stream: true`、`max_tokens: 16384`、声明 `create_item`、未覆盖 `reasoning_effort` |
| 工具调用 | `create_item × 2` → 2 条事项落库 |
| 事项质量 | 均引用截图；`src/checkout/SubmitButton.tsx` 探针位置保留 |
| 流式 | 97 个 `text_delta` |
| 原始故障 | 无「JSON 不完整」/「Token 上限」提示 |

真机发现：该网关（`usage_source: anthropic`，Claude 兼容层）**不强制执行**过小的 `max_tokens`（传 220 仍返回 `finish_reason: stop`），因此无法在其上可靠制造 `length` 截断；`finishReason: length` → 自动续写 → 合并的链路由 7 个单测以模拟 SSE 覆盖。这也说明用户在该网关上遇到的「JSON 不完整」主要来自根因 #1（围栏正则在字段内首个 ```` ``` ```` 处误截断），Task 1 已修复并由上述真机 Agent Loop 验证无报错。

## 未执行项

- macOS 本轮未实测。

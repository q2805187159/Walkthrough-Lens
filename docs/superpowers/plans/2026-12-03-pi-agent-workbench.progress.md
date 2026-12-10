# Pi Agent 工作台重构进度

配套 [实施计划](2026-12-03-pi-agent-workbench.md)。实施从分支 `main` HEAD `dd0042c` 派生至 `feat/pi-agent-workbench`，2026-12-03 完成。

## 已核对的基线

| 检查 | 结果 |
| --- | --- |
| Git | `main`，HEAD `159096b`（+1 chore: `.worktrees/` ignore），工作区干净 |
| `pnpm test` | 66 个文件，738 个单测通过 |
| pi SDK 核验 | `@earendil-works/pi-agent-core@1.7.0`、`pi-ai@1.7.0`、`pi-schema@1.7.0`、`pi-telemetry@1.7.0` 均 MIT；104 个传递依赖零 GPL；仅含 `Agent` 的浏览器 bundle 156 KB（gzip 38 KB），`node:` 导入 0、`eval`/`new Function` 0，重型 provider SDK 全在动态 `import()` 之后 |
| 根因核对 | 「JSON 没有可用内容」仅在模型输出**形似 JSON** 时触发；纯文本本就安全。新架构对工具模型**完全不解析**最终回复，对非工具模型改用平衡括号提取器 |

## 提交台账

| # | 意图 | SHA |
| --- | --- | --- |
| 1 | `build:` 引入 pi 依赖树（MIT），白名单放行 0BSD/Unlicense，修正 RFC §3.1/§3.2/附录 B 与 AGENTS.md | `0758e63` |
| 2 | `feat:` `get_session_telemetry` 分页工具 + `request_extra_frame` 回传帧字节 | `8781bc5` |
| 3 | `feat:` 流协议 `records_changed` / `agent_end` / `steer` 命令 | `bf40058` |
| 4 | `feat:` `piModelAdapter.ts`：`ModelProfile`→pi `Model`，自定义 `StreamFn`（不抛错契约） | `2724d60` |
| 5 | `feat:` `toAgentTools`：工具→`AgentTool`，JSON Schema 参数，图像回传，变更信号 | `01352a6` |
| 6 | `feat:` `workbenchAgent.ts`：pi `Agent` 生命周期/abort/steer/turn cap，IndexedDB v4 `agentTranscripts` | `6dbc6a3` |
| 7 | `refactor:` `workbench.ts` 切换 Agent 编排，**移除强制 JSON 崩溃链** | `7bc566b` |
| 8 | `feat:` 侧栏素材就绪状态条 + Agent 对话流 + 实时联动 | `f433de5` |
| 9 | `build:` `verify-build.mjs` 断言 SW bundle MV3 干净，随包 `pi-MIT.txt` | `0f01f1e` |
| 10 | `fix:` 真机发现——`finish_reason: stop` 带 tool_calls 不丢工具；Agent 提示词落实证据字段 | `0d8416e` |
| 11 | `fix:` 最终回复为 legacy `replace_items` 信封时不清空工具写入事项 | `5b82b9b` |
| 12 | `test:` 真机验收规格去掉 `create_item` 计数断言 | `fbc9686` |
| 13 | `fix:` 流式回复去重、live-region 标签唯一、紧凑条摘要 `role=status` | `67bc353` |
| 14 | `fix:` turn cap 显式 `capped` 终态，所有终态写 transcript，停止报中文 | `3f8c3df` |
| 15 | `fix:` `agentTranscripts` 级联删除，`by-session` 索引 | `bc732c1` |
| 16 | `fix:` 工具拒绝检测透传 `[HTTP nnn]` 前缀 | `10d25a9` |
| 17 | `fix:` `replace_items` 合并显式 `touchedThisRun` 集合 | `dc1b79e` |
| 18 | `fix:` Gemini `SAFETY` 映射 error，补 verify-build needles | `5c3f9ef` |
| 19 | `refactor:` 非工具模型续写按 capability 门控 `declareTools` | `fd39b07` |
| 20 | `refactor:` 移除死代码 `completeWorkbenchToolTurn/FollowUp` 及测试 | `f656e39` |
| 21 | `docs:` 记录 pi-agent 集成至 RFC §10/§11 与 appendix B | `f596dfa` |
| 22 | `docs:` 进度台账与验收 | 本提交 |

## 验收证据（2026-12-03）

| 门禁 | 结果 |
| --- | --- |
| `pnpm typecheck` | 退出 0 |
| `pnpm lint` | 退出 0 |
| `pnpm test` | **70 个文件，802 个单测通过**（基线 738 → +64） |
| `pnpm test:coverage` | 退出 0；行覆盖 `src/ai` **94.79%**、`src/shared` **89.29%**、`src/state` **100%**（阈值 85%） |
| `pnpm build` | 退出 0；WXT + `verify-build` 入口完整性 + **SW bundle MV3 断言**通过 |
| `pnpm license:check` | 退出 0；**250** 个运行时依赖全部过白名单 |
| `pnpm test:e2e` | 退出 0；Windows Playwright Chromium **25/25** 通过（含录制→转写→视觉审核→Agent 对话全链路） |
| `pnpm zip` | 退出 0；`.output/walkthrough-lens-0.1.0-chrome.zip` 7.30 MB，SHA-256 `0356FF2C11FA08479F01E4E7680CBEAF807F104DF6C1F4DA42BB357C3FC77735` |
| 发布包内容核验 | SW bundle：`create_item`×9、`get_session_telemetry`×4、`append_document_section`×8、`records_changed`×2、`agent_end`×7、「最多进行 24 轮」×1、`suspectedCodeLocations`×10；侧栏：「一键整理会话」×5、「思考过程」×2、「撤销本轮修改」×1、「停止生成」×4、「补抽高清帧」×3；**「补充整理要求」已不在 bundle** |
| SW bundle MV3 扫描 | `node:` 导入 0、`eval`/`new Function` 0、AWS/Google/Anthropic/proxy SDK 0（唯一 `openai/` 命中为 Groq ASR 预设 URL） |

## 真机验证（2026-12-03，GLM-5.4 真实端点）

凭据经环境变量 `WL_LIVE_BYOK_URL/KEY/MODEL` 注入，未写入任何文件；`e2e/91-live-organize.spec.ts` 的证据 JSON 只含布尔请求形状与 HTTP 状态。

| 测试 | 结果 | 证据 |
| --- | --- | --- |
| `91-live-organize`（最终构建，最终一次） | **通过，53.8s** | `view: checklist`，事项 ≥1、有截图引用、经 Agent 循环写入、无「JSON 不完整 / 没有可用内容」 |
| 修复后累计有效运行 | 7/8 通过 | 唯一非通过为上游 **HTTP 503**（网关「No available channel for model glm-5.4」），我方正确处理为 `error`、不落库 |
| 写入路径 | 两种均出现 | 工具路径：`get_session_telemetry → create_item ×N`，3 次请求（2 次带 tool results）；信封路径：1 次请求 + legacy `replace_items`（经 `parseChecklistFallback` 落地） |
| 模型质量信号 | 探针位置保留约 60–80% 运行 | GLM-5.4 是否附 `suspectedCodeLocations` 逐次波动；提示词已显式要求该字段，作为 annotation 记录而非门禁 |

### 真机发现并修复的缺陷（均先 RED 后 GREEN）

1. **`finish_reason: stop` 带 tool_calls 被丢弃**：部分 OpenAI 兼容网关在工具调用回复末尾报 `stop` 而非 `tool_calls`，pi 循环随即退出，`create_item` 被静默丢弃。修复：回复含 toolCall 块即为 `toolUse`，与 `finish_reason` 拼写无关。
2. **工具写入事项被最终信封清空**：`applyOutput` 对 `replace_items` 整体替换 `records.items`，在 Agent 路径下会丢掉本轮 `create_item` 写入的事项并落到 `chat` 视图。修复：按标题与**运行前快照**合并——旧清单仍被替换，本轮工具写入不丢。
3. **Agent 提示词未落实证据字段**：模板只说「疑似代码位置」，未命名 `suspectedCodeLocations`/`sourceQuote`/`screenshotIds` 参数，模型常跳过探针位置。修复：清单指引显式拼写参数名；turn 上限与 `MAX_AGENT_TURNS`（24）对齐，删除过期的 8 轮常量。
4. **流式回复重复渲染**：pi 在 hook 清空 live 文本前已把最终 assistant 消息写入 transcript。修复：live 文本是 transcript 末条 assistant 的前缀时去重。
5. **可访问性**：`aria-label="模型生成内容"` 误挂到全部历史消息；紧凑条整理摘要缺 `role="status"`。

## 未执行项

- macOS 本轮未实测。
- GLM-5.4 的 `probeLocationKept` 为模型质量信号，未作为门禁（见上）。

## 审查修复（2026-12-03）

全分支审查（1 Critical / 7 Important / 9 Minor）修复：

| 审查项 | 修复内容 | 提交 |
| --- | --- | --- |
| C1 turn cap 丢 24 轮工作 | `capped` 显式终态，保留事项 + 警告 | `3f8c3df` |
| I1 transcript 无生产写入 | 所有终态路径 `saveAgentTranscript` | `3f8c3df` |
| I2 级联删除漏 agentTranscripts | `by-session` 索引 + `CHILD_STORES` | `bc732c1` |
| I3 工具拒绝检测丢 status | `[HTTP nnn]` 前缀透传 + 要求 400/422 | `10d25a9` |
| I4 截断静默空成功 | `truncatedToolTurns` → 可读错误 | `3f8c3df` |
| I5 停止报英文 | 中文 AbortError | `3f8c3df` |
| I6 replace_items 合并边界 | `touchedThisRun` 显式集合 | `dc1b79e` |
| I7 toolLog 死数组 | 从 tool_done 填充 | `3f8c3df` |
| M5 Gemini SAFETY 当 stop | 映射为 error | `5c3f9ef` |
| M6 verify-build needles | 补 `@google/genai`/`openai` | `5c3f9ef` |
| M8 aria-label 每卡重复 | 改 `role="listitem"` | `5c3f9ef` |
| M1 衍生：非工具续写带 tools | `declareTools` 按 capability 门控 | `fd39b07` |
| M1 死代码清理 | 移除 `completeWorkbenchToolTurn/FollowUp` 及测试 | `f656e39` |
| M9 文档对齐 | RFC §10/§11 pi-agent 集成 + 附录 B 许可证 | `f596dfa` |
| M2 计划注释 | `buildAgentSystemPrompt` 保留说明 | 本提交 |
| M3 deferred minor | `mergeOutputs` 去重逻辑无害，记入 SDD 台账 | 本提交 |

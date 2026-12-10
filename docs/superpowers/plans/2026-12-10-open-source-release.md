# 开源发布（README 重写 + 脱敏 + GitHub 公开仓库）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.
>
> **状态：已执行完毕。** 本计划全部任务已于 2026-12-10 完成并随根提交 `de9a4cd` 发布；后继修正见后续 `docs:` / `chore:` 提交。

**Goal:** 清除已跟踪文件中的私有端点引用，重写中英双语 README，补 MIT LICENSE，以全新初始提交发布到 GitHub 公开仓库 `<owner>/Walkthrough-Lens`。

**Architecture:** 文档清洗与 README 重写在工作树上完成并过质量门禁；发布采用 orphan 分支生成单一 "initial public release" 提交（不携带旧历史），旧 main 以本地分支 `private/backup-main` 留档且永不推送；用 `gh` CLI 创建仓库并推送 main。

**Tech Stack:** Markdown、shields.io 徽章、Mermaid、MIT License、git（orphan branch）、GitHub CLI（gh，已登录用户账号，账号名见会话上下文）。

**Spec:** 本计划即设计文档（brainstorming 已在会话中完成，用户已确认：MIT / 全新初始提交 / 中文主+英文版 / GitHub 公开仓库）。本计划与最终仓库中均不得出现私有中转域名的字面值；下文一律以 `<私有域名根>` 占位，执行 grep 时以会话上下文中的字面值代入。

## Global Constraints

- 最终推送到远端的任意文件不得包含：私有中转端点（`<私有域名根>` 及其「GLM-5.4 · 私有中转」预设名表述）、个人 QQ 邮箱（字面值见会话上下文）、内网 IP 网段（字面值见会话上下文）。
- 提交作者/提交者使用已登录 GitHub 账号的 noreply 邮箱（repo 级 git config，字面值见会话上下文）。
- 5 个未跟踪内部文档（`docs/WALKTHROUGH_LENS_V3_AGENT_PROMPT.md`、`docs/WALKTHROUGH_LENS_V3_IMPLEMENTATION_MANUAL.md`、`docs/WALKTHROUGH_LENS_V4_AGENT_COMPLETENESS_REPORT.md`、`docs/superpowers/plans/2026-12-07-v4-agent-runtime-completeness.md`、`docs/walkthrough_lens_v2_implementation_manual.md`）保持不提交；发布前复制到仓库外的 `E:\project\Walkthrough-Lens-archive\` 留档。
- 提交前全门禁必须绿：`pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build && pnpm license:check`。
- 测试文件改动（Task 1 的 presets.test.ts 强化）不改变生产行为，属测试加固，无需红-绿流程，但必须随门禁全量运行。
- README 中的模型预设列表只能列官方公开端点（智谱/Gemini/OpenAI/xAI/DeepSeek/通义/硅基流动/OpenRouter/Ollama），与 `src/storage/modelProfiles.ts` 的 10 个内置预设一一对应。

## Review Focus

- 任何清洗遗漏：以 grep 全树复扫为准（Task 5 验证步骤），人工直觉不作数。
- README 事实错误：命令、快捷键、版本门槛必须与 `package.json`、`wxt.config.ts`、`src/storage/modelProfiles.ts` 逐项核对，不得凭空写功能。
- orphan 分支操作失误可能丢弃旧 main：先打本地备份分支再重命名，且旧 main 顶端提交哈希记录在本计划的执行留档中。
- 推送范围失控：`private/backup-main` 本地分支绝不能推送；推送后用 `gh api` 核对远端分支列表。
- 英文版与中文版内容漂移：以中文版为事实源，英文版逐节镜像。

---

### Task 1: 已跟踪文件私有端点清洗 + 预设守卫测试强化

**Files:**
- Modify: `docs/architecture-rfc.md:315`
- Modify: `docs/superpowers/plans/2026-11-30-stage5-ai-workbench.progress.md:18-23`
- Modify: `docs/superpowers/specs/redesign-spec.md:2762-2778`
- Modify: `docs/superpowers/specs/redesign-prompt.md:96`
- Modify: `tests/presets.test.ts:66-68`

**Interfaces:**
- Consumes: 会话上下文中已确认的 5 处敏感命中清单。
- Produces: 全树 grep 无 `<私有域名根>`/私有中转预设名命中；`tests/presets.test.ts` 用「官方域名白名单」断言替代「含 `<私有域名根>` 反例」断言（白名单：bigmodel.cn、generativelanguage.googleapis.com、api.openai.com、api.x.ai、api.deepseek.com、dashscope.aliyuncs.com、api.siliconflow.cn、openrouter.ai、localhost 及空串）。

- [x] **Step 1: 逐文件替换敏感表述（不引入 `<私有域名根>` 字面值）**

  - `architecture-rfc.md:315`：将「私有中转预设的 `Off` 采用该端点已接受的请求形式」改写为「未适配端点使用 `Off` 档，不附加思考参数，采用该端点已接受的请求形式」（原句含私有预设名，不在此引用）。
  - `progress.md:18`：改写为「使用用户提供的 OpenAI 兼容私有端点完成真实 Background 代理端到端验证；端点与 Key 未写入仓库，临时 Profile 已删除」。
  - `progress.md:19`：改写为「新增无密钥 GLM-5.4 预设并通过设置页 E2E 验证；该预设其后被移除，保留无私有端点守卫断言」。
  - `progress.md:23`：改写为「额外的 live test 验证了用户提供的 OpenAI 兼容 GLM-5.4 端点（凭据未入库）」。
  - `redesign-spec.md:2762`：现状描述改为「内置预设曾硬编码私有中转域名（现已移除，见 `tests/presets.test.ts` 守卫断言）」。
  - `redesign-spec.md:2778` 与 `redesign-prompt.md:96`：验收命令「grep -r "<私有域名根>" .output/」改为「构建产物 grep 确认无私有域名残留」。

- [x] **Step 2: 强化 `tests/presets.test.ts` 守卫断言**

  将「内置预设 JSON 不含 `<私有域名根>`」断言替换为：遍历 `BUILT_IN_MODEL_PROFILES`，每个 `baseUrl` 必须为空串或 hostname 属于官方域名白名单（用 `new URL` 解析断言）。测试名改为「内置预设 baseUrl 全部为官方端点或留空」。

- [x] **Step 3: 运行测试验证**

  Run: `pnpm test -- tests/presets.test.ts`
  Expected: PASS（白名单断言对当前 10 个内置预设应全部通过）

- [x] **Step 4: 全树复扫**

  Run: `git grep -n -i -E '<私有域名根>|<个人QQ邮箱字面值>|[A-Za-z0-9._%+-]+@qq\.com' -- .`（`<私有域名根>` 处以会话字面值代入执行）
  Expected: 无任何命中（exit code 1）

### Task 2: 重写 README.md（中文主版本）

**Files:**
- Modify: `README.md`（整文件重写）

**Interfaces:**
- Consumes: `wxt.config.ts`（权限、快捷键 Alt+Shift+R/P/M、CSP）、`package.json`（scripts、engines）、`src/storage/modelProfiles.ts`（10 个官方预设）、AGENTS.md（L1-L6 分层、TDD 门禁）。
- Produces: 中文版事实源；Task 3 英文版逐节镜像其结构。

- [x] **Step 1: 撰写全文并核对事实**

  结构：居中标题 + 一句话定位（中英双语 tagline）→ shields.io 徽章（license MIT、Chrome ≥116、React 19、TypeScript、Vitest+Playwright、PRs welcome）→ 特性亮点（6-8 条，全部可溯源：悬浮胶囊+快捷键、双轨转写（云端多协议 + 本地 WebGPU Whisper）、四级模态路由 Tier1→Tier4、AI Agent 多轮工作台、只读探针代码定位、脱敏导出三通道、BYOK 10 官方预设、断线恢复）→ Mermaid 架构图（L1 SW / L2 offscreen / L3 capsule / L4 probe / L5 sidepanel / L6 IndexedDB + BYOK 代理）→ 快速开始（环境要求 Chrome ≥116 / Node ≥22 / pnpm；install/build/zip；加载 .output/chrome-mv3）→ 模型配置（列 10 个官方预设 + 任意 OpenAI 兼容端点；BYOK 说明）→ 使用流程（录制 → 处理 → AI 整理 → 审核导出）→ 导出三通道与脱敏扫描 → 隐私与数据（本地 IndexedDB、密钥本地保存、无服务端）→ 开发指南（门禁命令表、TDD 约定、目录结构摘要）→ FAQ（≥5 条）→ Roadmap（克制、不虚构）→ License + 致谢。
  事实核对：每条命令与 `package.json` scripts 一致；快捷键与 `wxt.config.ts` 一致；预设与 `modelProfiles.ts` 一致。

- [x] **Step 2: 移除过时引用**

  确认新 README 不再出现「GLM-5.4 · 私有中转」预设（该预设已从代码删除，预设名含 `<私有域名根>` 表述）。

- [x] **Step 3: 校对链接**

  Run: 人工核对文中所有外链（Chrome 开发者文档、pnpm、各模型平台文档）均为公开 URL。

### Task 3: 新增 README.en.md（英文镜像版）

**Files:**
- Create: `README.en.md`

**Interfaces:**
- Consumes: Task 2 的中文版结构与事实。
- Produces: 双向链接（两版顶部互相指向）。

- [x] **Step 1: 逐节翻译镜像**（结构、徽章、Mermaid、表格与中文版一一对应；技术名词保留英文原文）
- [x] **Step 2: 校对**（英文行文自然；无机器翻译腔；术语与 UI 文案不符处按产品语义意译）

### Task 4: LICENSE 与 package.json

**Files:**
- Create: `LICENSE`（MIT，Copyright (c) 2026 Walkthrough Lens Contributors）
- Modify: `package.json`（新增 `"license": "MIT"`；保留 `"private": true`）

- [x] **Step 1: 写入 LICENSE 与 license 字段**
- [x] **Step 2: 校验** Run: `pnpm license:check` Expected: PASS

### Task 5: 质量门禁 + 脱敏终扫

- [x] **Step 1:** `pnpm lint && pnpm typecheck && pnpm test` Expected: 全绿
- [x] **Step 2:** `pnpm build && pnpm license:check` Expected: 全绿
- [x] **Step 3:** `pnpm test:e2e` Expected: 14 spec 全过（如因本机环境失败且与本改动无关，记录证据后单独评估）
- [x] **Step 4: 终扫（必须全工作树，不能用 `git grep -- .`——它只扫已跟踪文件，会漏掉新写入的未跟踪文件）** Run: PowerShell 全工作树文本扫描（含所有扩展名与新文件），模式以会话字面值代入。 Expected: 除本计划文件的占位符外无命中

### Task 6: 全新初始提交（orphan 分支）

**Files:** 无新文件；git 操作。

- [x] **Step 1: 留档旧历史** `git branch private/backup-main`（本地分支，永不推送），记录旧 main 顶端哈希（当前 `ff0637a`）到会话留档。
- [x] **Step 2: 内部文档与内部验证产物出库留档** 复制 5 个未跟踪内部文档与整个 `docs/verification/` 目录（内部 QA 基线截图/JSON/交付包，含旧版含私有预设名的 UI 截图，不适开源）到 `E:\project\Walkthrough-Lens-archive\`，然后从工作树删除。
- [x] **Step 3: orphan 提交** `git checkout --orphan public-release` → `git add -A` → 以 repo 级身份 `commit -m "chore: initial public release"`；随后 `git config user.name/user.email` 写入 repo 级配置，`git branch -M public-release main`。
- [x] **Step 4: 校验** `git log --oneline` 仅 1 个提交；`git ls-files | Select-String 'WALKTHROUGH_LENS_V3|V4_|v2_implementation'` 为空；`git show --stat HEAD` 不含 5 个内部文档。

### Task 7: 创建 GitHub 公开仓库并推送

- [x] **Step 1:** `gh repo create Walkthrough-Lens --public --description "录屏走查 → 带标注截图与复现步骤的 AI 工作台 | Record, narrate, and turn walkthroughs into annotated step-by-step reports — BYOK, fully client-side MV3 extension" --source . --remote origin --push`（推送当前 main）
- [x] **Step 2: 仓库元数据** `gh repo edit <owner>/Walkthrough-Lens --add-topic browser-extension --add-topic chrome-extension --add-topic mv3 --add-topic react --add-topic typescript --add-topic ai --add-topic byok --add-topic screen-recording`
- [x] **Step 3: 远端核验** `gh api repos/<owner>/Walkthrough-Lens/branches --jq '.[].name'` 仅 `main`；`gh repo view` 确认 LICENSE 与 README 渲染正常。

### Task 8: 交付总结

- [ ] 向用户报告：仓库 URL、README 双语版、清洗清单、留档位置（`E:\project\Walkthrough-Lens-archive\` 与本地分支 `private/backup-main`）、后续建议（截图/GIF、CONTRIBUTING/SECURITY、Topics 与 Social preview）。

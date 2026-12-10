# Stage 0：开源调研核验与架构 RFC 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 产出经过第一手核验的 `docs/architecture-rfc.md`（六层 MV3 架构 / BYOK 配置中心 / 四级异构模态路由引擎）与 `AGENTS.md`（全局工程规范锚点），作为后续所有 Stage 的上下文基础。

**Architecture:** 本阶段零业务代码。调研已完成（npm registry / GitHub API / developer.chrome.com / 各模型文档，核验日 2026-11-26）；剩余工作是把核验事实固化为两份文档，并以 grep 可检查的验收断言自证质量。

**Tech Stack:** 文档（Markdown）。技术选型结论由 RFC 承载：WXT 0.21.5 + Vercel AI SDK 7 + React 19 + TypeScript。

**Spec:** 用户 Stage 0 指令（2026-11-26）：核验拟缝合开源库的真实版本与 License（零 GPL）；编写 RFC（六层运行时架构与消息协议、BYOK 配置中心含 CORS 代理与动态域名授权、四级异构模态路由引擎含 Gemini Files API 与 GLM video_url 互斥隔离与体积降级）；编写 AGENTS.md（目录规范、TDD、pnpm 质量门禁、MV3 工程禁区）。

## Global Constraints

- 本阶段不写业务实现代码，仅产出 `docs/architecture-rfc.md` 与 `AGENTS.md`（外加本计划文档）。
- 所有开源库必须附带真实版本号与 License 结论，核验来源为第一手数据（npm registry `latest` dist-tag、GitHub API、官方文档），核验日期 2026-11-26。
- 零 GPL 依赖：jszip 3.10.2 为 `(MIT OR GPL-3.0-or-later)` 双许可，按 MIT 分支行使并在文档中显式声明；Screenity（GPL-3.0）仅作交互参考，零代码复用。
- 平台基线：Chrome ≥ 116（tabCapture×offscreen）、Side Panel 114+；工具链 Node ≥ 22（wxt 0.21.5 engines 要求）、pnpm。
- 文档语言：中文为主，代码标识符与命令用英文。
- 探针能力声明必须区分「dev 构建（有 sourcemap/_debugStack）」与「生产构建」两档，不得对生产页面过度承诺。

## Review Focus

文档型阶段最可能编码进未来的五类错误（写作时逐条自检）：

1. **版本/协议失真**——依赖表出现未核验的版本号或 License。断言：表中每个版本号都能在附录 A 的核验链接中找到出处。
2. **Tier 路由与模型事实矛盾**——例如声称 GLM 支持 Base64 视频（事实：仅公网 URL，≤200MB）。断言：RFC §9 与 §3.4 交叉一致。
3. **MV3 生命周期误解**——例如在 SW 里放 MediaRecorder、用 setTimeout 保活。断言：RFC 与 AGENTS.md 禁区均明确 SW 30s/5min 与 DOM 隔离。
4. **协议通道命名漂移**——同一通道在不同章节出现两个名字。断言：通道名唯一集合，grep 校验。
5. **对参考项目的许可误导**——例如暗示复用了 Screenity 代码。断言：参考项目表逐项写明参考方式与隔离措施。

---

### Task 1: RFC 骨架与核验事实表

**Files:**
- Create: `docs/architecture-rfc.md`

**Interfaces:**
- Produces: RFC §1-§3（愿景/目标/核验结论）+ 附录 A（核验证据链接清单）。后续 Task 在同一文件追加。

- [x] **Step 1: 撰写 RFC 头部、§1 愿景、§2 目标/非目标/反目标、§3 核验结论（依赖表 + 参考项目表 + MV3 平台事实 + 模型能力事实）、附录 A 证据链接**

依赖表列：库 | 核验版本 | License | MV3/兼容性结论 | 用途。参考项目表列：项目 | 版本/状态 | License | 参考方式与隔离措施。

- [x] **Step 2: 验证版本号与 License 齐全**

Run: `grep -c "Apache-2.0" docs/architecture-rfc.md` 等；逐包检查表行含版本号与 License。
Expected: 每个拟缝合库（wxt、ai、5 个 @ai-sdk 包、@huggingface/transformers、idb、jszip、zod、lucide-react、tailwindcss、@medv/finder）各占至少一行，且附录 A 有对应核验链接。

- [x] **Step 3: Commit**

```bash
git add docs/architecture-rfc.md
git commit -m "docs(rfc): add vision, goals and verified dependency matrix"
```

### Task 2: RFC 架构主体章节

**Files:**
- Modify: `docs/architecture-rfc.md`

**Interfaces:**
- Consumes: Task 1 的核验事实（版本、平台事实、模型能力事实）。
- Produces: §4 关键取舍、§5 六层架构与消息协议（通道名集合：`wl/media`、`wl/capsule`、`wl/probe`、`wl/panel`、`session/*`）、§6 录制子系统、§7 探针子系统、§8 BYOK 配置中心、§9 四级路由引擎、§10 Side Panel、§11 存储设计。

- [x] **Step 1: 撰写 §4-§11**

§9 必须包含：Tier 1a（Gemini Files API，约 2GB/文件）与 Tier 1b（GLM video_url，仅公网 URL、≤200MB、MP4/MKV/MOV）互斥隔离规则、降级触发矩阵、Tier 2 关键帧图集+语音剧本、Tier 3 拼图故事板、Tier 4 纯文本兜底。

- [x] **Step 2: 验证架构断言**

Run: grep 检查六层全部命名（Background Service Worker / Offscreen Document / Content Script Shadow DOM / Main World Probe / Side Panel / IndexedDB）；Tier 1-4 全部出现；通道名仅使用 Step 1 Interfaces 中定义的集合；全文无 "TBD"。
Expected: 全部命中；`grep -c "TBD\|TODO" docs/architecture-rfc.md` 返回 0（引用外部待办除外，如有则改写为明确的 Stage 1 决策点标注）。

- [x] **Step 3: Commit**

```bash
git add docs/architecture-rfc.md
git commit -m "docs(rfc): add 6-layer runtime architecture, message protocol, BYOK and 4-tier routing"
```

### Task 3: RFC 风险册与 Stage 划分

**Files:**
- Modify: `docs/architecture-rfc.md`

- [x] **Step 1: 撰写 §12 风险登记册、§13 Stage 划分建议**

- [x] **Step 2: 验证风险册覆盖已核验的高风险事实**

Run: grep 检查风险册含 GLM 公网 URL 约束、SW 生命周期、WebGPU 可用性、生产构建无 sourcemap、`<all_urls>` 信任摩擦。
Expected: 全部命中。

- [x] **Step 3: Commit**

```bash
git add docs/architecture-rfc.md
git commit -m "docs(rfc): add risk register and stage roadmap"
```

### Task 4: AGENTS.md 全局规范锚点

**Files:**
- Create: `AGENTS.md`

**Interfaces:**
- Consumes: RFC 的技术栈基线与 MV3 平台事实。
- Produces: 目录规范（WXT srcDir）、TDD 要求、pnpm 质量门禁命令（`pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` / `pnpm license:check`）、MV3 工程禁区清单、许可证红线、提交规范。

- [x] **Step 1: 撰写 AGENTS.md**

- [x] **Step 2: 验证门禁与禁区齐全**

Run: grep 检查 5 条质量门禁命令全部出现；MV3 禁区 ≥ 10 条（含 eval/远程代码、localStorage、SW 持有长时态、SW 直接操作 DOM/媒体、content script 接触密钥、chrome.storage 存大二进制、未校验消息、GPL 依赖、alert/confirm、setTimeout 跨生命周期计时）。
Expected: 全部命中。

- [x] **Step 3: Commit**

```bash
git add AGENTS.md
git commit -m "docs(agents): add global engineering conventions and MV3 guardrails"
```

### Task 5: 交叉自审与独立评审

**Files:**
- Modify: `docs/architecture-rfc.md`、`AGENTS.md`（按评审结论修正）

- [x] **Step 1: 按 writing-plans 自审清单逐项检查（规格覆盖/步骤扫描/类型一致/Review Focus/比例）**

- [x] **Step 2: 派发独立评审 subagent（builder check），聚焦 Review Focus 五类错误**

- [x] **Step 3: 修正评审发现的问题，重跑 Task 1-4 的全部 grep 断言**

- [x] **Step 4: Commit**

```bash
git add docs/ AGENTS.md
git commit -m "docs: apply review feedback from stage 0 builder check"
```

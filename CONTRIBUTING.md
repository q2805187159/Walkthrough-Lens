# 贡献指南 · Contributing

感谢关注 Walkthrough Lens！无论是报告问题、完善文档还是提交代码，都欢迎。

Thanks for your interest in improving Walkthrough Lens — issues, docs, and code are all welcome.

## 提 Issue 前先看这里 · Before opening an issue

1. 先搜索 [现有 Issue](../../issues?q=is%3Aissue)，避免重复。
   Search [existing issues](../../issues?q=is%3Aissue) first.
2. **Bug 报告**请附：浏览器与版本（如 Chrome 141 / Windows 11）、复现步骤、期望与实际行为、`chrome://extensions` 开发者模式下的控制台报错截图。
   For **bug reports** include: browser & version, steps to reproduce, expected vs actual, and console errors from the extensions page.
3. **功能建议**请说明使用场景与期望效果，而非仅罗列方案。
   For **feature requests** describe the use case, not just the solution.

## 本地开发 · Local development

环境要求：Node ≥ 22、pnpm ≥ 9、Chrome/Edge ≥ 116（详见 [README](README.md#-快速开始)）。

```bash
pnpm install
pnpm dev          # WXT 开发模式，在 Chrome 加载 .output/chrome-mv3
pnpm test         # Vitest 单测
pnpm test:e2e     # Playwright 真机 e2e（本地 Chromium 加载扩展）
pnpm build        # 构建并校验产物
```

## 提交规范 · Commit conventions

- Conventional Commits：`feat:` / `fix:` / `docs:` / `test:` / `refactor:` / `chore:` / `build:`；一次提交一个意图。
  One intent per commit, Conventional Commits format.
- **TDD 硬门槛**：任何行为变更先写失败测试（测试名即行为名），实现与测试同一提交。
  Behavior changes must start with a failing test (TDD red-green), test and implementation in the same commit.
- 覆盖率门禁：`src/ai/`、`src/state/`、`src/report/`、`src/shared/` 核心分支行覆盖率 ≥ 85%。
  Core branches keep ≥ 85% line coverage.

## 合并前检查 · Pre-PR checklist

- [ ] `pnpm lint && pnpm typecheck && pnpm test` 全绿（pre-commit 钩子会强制）
      `pnpm lint && pnpm typecheck && pnpm test` pass (enforced by the pre-commit hook)
- [ ] `pnpm test:e2e` 通过（涉及录制/工作台/导出链路时必跑）
      `pnpm test:e2e` passes (required when touching recording / workbench / export flows)
- [ ] 新增依赖已过 `pnpm license:check` 白名单（**零 GPL**）
      New dependencies pass `pnpm license:check` (GPL-free whitelist)
- [ ] 涉及架构决策的改动已同步 `docs/architecture-rfc.md` 与 `AGENTS.md`
      Architecture changes update `docs/architecture-rfc.md` and `AGENTS.md`
- [ ] 提交中不含任何密钥、令牌或私有端点
      No keys, tokens, or private endpoints in the diff

> MV3 工程红线（eval/远程代码、SW 全局态、DOM 进 SW、探针碰 Key 等）见 [AGENTS.md §6](AGENTS.md#6-mv3-工程禁区任何-stage-不得违反)，提交前请自查。
> MV3 guardrails (eval/remote code, SW global state, DOM in SW, probes touching keys, …) are listed in [AGENTS.md §6](AGENTS.md); please self-check before submitting.

## PR 流程 · Pull request flow

1. Fork → 从 `main` 切出分支（`feat/xxx` 或 `fix/xxx`）。
   Fork → branch from `main`.
2. 开发、提交（确保门禁全绿）。
   Develop and commit with all gates green.
3. PR 描述写清：动机、改动范围、验证方式（附命令输出）。
   In the PR description state motivation, scope, and how you verified it.
4. CI 通过后等待评审；较大的改动建议先开 Issue 对齐方向。
   CI must pass; for larger changes please align on an issue first.

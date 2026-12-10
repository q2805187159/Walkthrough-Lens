# Walkthrough Lens 正式产品升级进度

配套 [六批实施计划](2026-12-01-product-hardening.md)。实施从 2026-12-01 的工作区快照 d8b1413799ff0cd2e490fc7d9d2029af09929b8a 派生至分支 codex/product-hardening。

## 已核对的基线

| 检查 | 结果 |
| --- | --- |
| Git | `codex/stage3-capsule-probe`，HEAD `2af4412`，同时有未提交 Stage 4–6 文件 |
| `pnpm test` | 46 个文件，520 个单测通过 |
| `pnpm typecheck` | 退出 0 |
| `pnpm lint` | 退出 0 |
| `pnpm license:check` | 178 个运行时依赖通过现有门禁 |
| pnpm typecheck | 退出 0，Batch 1 最终代码 |
| pnpm lint | 退出 0，Batch 1 最终代码 |
| pnpm test | 50 个文件，594 个测试通过 |
| pnpm build | 退出 0，WXT + manifest 断言通过 |
| pnpm license:check | 181 个运行时依赖通过（包含本批新增依赖） |
| pnpm test:e2e | 16 项通过，Windows Playwright Chromium；含 35s 响应静默/停止/重连 |
| pnpm test:coverage | 最终行覆盖 src/ai 92.94%、src/shared 97.99%、src/state 100% |
| Windows 原生应用窗口及 BYOK | 真实应用窗口通过。GLM-5.4 真端点 HTTP 200 并流式回复 |
| macOS | 本轮未实测 |

## 批次验收台账

| 批次 | RED / GREEN 与验收证据 | SHA | 状态 |
| --- | --- | --- | --- |
| 1 · 协议、流式和清单 | 50 文件 / 594 单测。typecheck、lint、build、license 全过。Windows E2E 16/16，独立无调试连接的 Chromium 159.0.8154.6 测得 35,246 ms 静默、增量输出、停止、断线重试。 | `d83df5a` | 已提交 |
| 2 · 截图、数据库和导出 | 52 文件 / 612 单测。六个门禁均退出 0，Windows E2E 17/17。双 Canvas、v3 迁移、马赛克像素、两种复制模式和 ZIP/HTML 合成图一致性通过。视觉 96/100。 | `b1f908f` | 已提交 |
| 3 · Popup、胶囊和录制 | 54 文件 / 631 单测。六个门禁均退出 0，Windows E2E 19/19。独立选窗、真实回放、同素材像素抽帧、本地字幕隔离、窄宽及亮暗视觉通过。 | `a1c48e2` | 已提交 |
| 4 · 设置和模板 | 58 文件 / 645 单测。六个门禁均退出 0，Windows E2E 23/23。未保存模型探测、WAV fixture、缓存、清理和模板通过，归档 16 张亮暗宽窄实测截图。 | `f30c6d4` | 已提交 |
| 5 · 一键工作台 | 65 文件 / 676 单测。六个门禁均退出 0，Windows E2E 24/24。完成窗口交接、四步流水线及独立转写设置、取消事务、四视图、文档版本、撤销与打码输入。工作台视觉 94/100。 | `2eb31bd` | 已提交 |
| 6 · 回归与发布包 | 65 文件 / 677 单测。默认 Windows E2E 24/24，另通过真实 GLM-5.4 SSE 和 120 秒双语 WebGPU Whisper 两项。覆盖率、许可证、构建及 ZIP 通过，40 个包内文件逐字节校验。 | `df18270` | 已提交 |

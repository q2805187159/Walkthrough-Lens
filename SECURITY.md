# 安全政策 · Security Policy

## 支持版本 · Supported versions

仅最新 `main` 分支接受安全修复。项目尚未发布到 Chrome Web Store，请始终从源码构建使用。

Only the latest `main` branch receives security fixes. The extension is not yet on the Chrome Web Store — build from source.

## 报告漏洞 · Reporting a vulnerability

**请不要以公开 Issue 的形式报告安全漏洞。**
**Please do not report security vulnerabilities through public GitHub issues.**

使用 GitHub 的 [私密漏洞报告](../../security/advisories/new) 提交，或通过仓库主页的「Report a vulnerability」按钮。

Use GitHub [private vulnerability reporting](../../security/advisories/new) (the "Report a vulnerability" button on the Security tab).

请在报告中附上：影响范围、复现步骤（含最小复现工程或录屏）、受影响版本/提交哈希。我们会在 72 小时内首次回应，并在修复发布前不公开细节。

Include impact, reproduction steps (minimal repro or a screen recording), and the affected commit. Expect a first response within 72 hours; details stay private until a fix ships.

## 安全设计边界 · Security model

理解以下边界有助于更快定位问题：

- **BYOK 密钥**：API Key 仅保存在用户浏览器本地配置；一切模型请求经 Background Service Worker 代理，content script / MAIN world 探针零接触。若发现任何绕过该隔离的路径，属高危。
  Keys live only in local extension storage; every model request is proxied by the Background SW. Any path that bypasses this isolation is high severity.
- **消息校验**：所有跨上下文 runtime message 均经 zod 校验（防宿主页面伪造）。未校验的处理入口一律视为漏洞。
  All cross-context runtime messages are zod-validated. An unvalidated handler is a vulnerability.
- **导出脱敏**：导出前的本地扫描（密码/Bearer/JWT/API Key 等）是最后护栏。绕过扫描把密钥写进导出内容的问题请单独报告。
  The pre-export local redaction scan is the last guardrail; bypasses belong here too.
- **MV3 CSP**：扩展页面禁止 eval / 远程代码；CSP 为 WASM 仅放行 `'wasm-unsafe-eval'`。
  No eval / remote code in extension pages; CSP only adds `'wasm-unsafe-eval'` for WASM.

## 已知取舍 · Known trade-offs

- 用户在设置页主动配置的第三方端点（含自建中转）由用户自行信任，扩展不校验其内容安全。
  Third-party endpoints configured by the user are trusted by choice of the user.
- 本地 WebGPU Whisper 首次使用会从 Hugging Face 下载模型权重到本地 Cache Storage；该下载走用户显式操作。
  Local WebGPU Whisper downloads weights from Hugging Face on first explicit use.

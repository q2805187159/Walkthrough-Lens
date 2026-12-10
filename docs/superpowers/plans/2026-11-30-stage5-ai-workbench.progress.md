# Stage 5 进度记录

## 2026-11-30

- 已读取 AGENTS.md 与 docs/architecture-rfc.md。
- 已完成设计与实施计划文档。
- 已实现 BYOK Registry 摘要/保存代理、预设、Headers、Extra Body、能力覆盖、模型列表、连通性探测、角色分工和最小 origin 权限。
- 已实现四级路由、GLM 视频/图片互斥、GLM 体积/格式/公网 URL 降级、Gemini resumable Files API、15 秒重叠的 5 分钟窗口、Contact Sheet、纯文本 Tier 4、结构化输出降级和同 Profile fallback。
- 已实现工作台四步进度、事项/文档/对话视图、键盘审核、低置信度/来源徽章、截图回挂、时间轴播放、截图标注与马赛克副本、模板管理、工具调用和一步撤销。
- 已实现 Background-only 模型请求、API Key 摘要隔离、请求前文本脱敏和上传 origin 校验。

## 验证证据

- `pnpm test` 通过，40 个测试文件，483 项。
- `pnpm test:coverage` 通过，`src/ai/` 行覆盖率 92.53%，`src/shared/` 行覆盖率 95.29%。
- `pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm license:check` 通过。
- `pnpm test:e2e` 通过，14 项。Stage 5 测试真实启动 Chromium 录制，经过本地 ASR fixture、视觉 Profile、键盘审核、纯文本 Profile 多轮文档重构。
- 2026-12-01 使用用户提供的 OpenAI 兼容私有端点，在临时 Chromium 扩展 Profile 中通过真实 Background 代理完成端到端验证。`GET /models` 返回 2 个模型并包含 `glm-5.4`，连通性探测成功（约 2.9 秒），工作台真实生成 Markdown 文档。端点地址与 Key 均未写入仓库/测试文件，临时浏览器 Profile 在测试结束后删除。
- 曾新增无密钥的 GLM-5.4 私有端点预设并通过设置页 E2E 验证；该预设其后随私有端点清理一并移除，`tests/presets.test.ts` 保留「内置预设不含私有端点」守卫断言。

## 边界

- 常规 E2E 使用本地 HTTP fixture。额外的 live test 验证了用户提供的 OpenAI 兼容 GLM-5.4 端点（凭据未入库）。
- Gemini Files API 和 GLM 公网视频通道仍需对应服务权限与凭据。上传 URI 校验和降级行为已由单测验证。
- 当前 Edge 的 `edge://extensions` 被浏览器 URL 策略阻止，因此新预设已加入代码，但 live test Profile 只存在于清理掉的临时浏览器配置中。日常 Edge 扩展配置仍需从设置页选择预设并输入 Key。
- 独立 code review 子代理因外部服务 503 未返回报告，主代理完成了门禁、测试和代码边界复核。

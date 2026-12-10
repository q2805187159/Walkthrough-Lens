# Stage 5 实施计划

> 目标：在现有 Stage 4 工作树上增量交付 BYOK Registry、四级模态路由和 Side Panel 工作台。

## 文件边界

- 新增 `src/ai/modalityRouter.ts` 与 `tests/modality-router.test.ts`，负责纯函数路由与请求计划。
- 新增 `src/ai/structuredOutput.ts` 与对应测试，负责 json_schema/json_object/Prompt JSON 解析和 zod 重试。
- 新增 `src/background/modelProxy.ts` 与 `tests/model-proxy.test.ts`，负责 Background 端点代理、模型列表、探测和模型请求。
- 修改 `src/shared/analysisProtocol.ts`、`src/shared/protocol.ts` 和 `src/types/schema.ts`，补充消息与角色分工契约。
- 修改 `src/storage/modelProfiles.ts` 与 `tests/presets.test.ts`，补充角色设置、预设默认值和能力覆写辅助函数。
- 修改 `entrypoints/options/App.tsx`，增加预设、Headers/Body、能力标签、模型列表、探测和角色选择。
- 修改 `entrypoints/background.ts` 与 `src/background/wiring.ts`，把模型代理接入唯一消息入口。
- 修改 `entrypoints/sidepanel/App.tsx`、`AnalysisPanel.tsx`，增加四步状态、结果双视图、键盘审核和聊天工具区。
- 新增 `entrypoints/sidepanel/Workbench.tsx`、`src/ai/workbenchTools.ts` 与 `tests/workbench.test.ts`，保持 UI 和纯工具执行可单独测试。
- 必要时修改 `src/storage/db.ts` 以补充版本化文档/事项/聊天的读写 helper，保留现有 store 和 Stage 4 数据。
- 新增 `e2e/70-stage5-workbench.spec.ts`，使用本地 fixture 端点覆盖设置页到工作台。

## 任务顺序

1. 先写路由、结构化输出、代理和工具的失败测试，运行针对性 Vitest 确认 RED。
2. 实现 `modalityRouter`。先完成能力与媒体元数据 schema，再实现首中决策和降级链，运行路由测试变 GREEN。
3. 实现结构化输出和模型代理。先通过 fake fetch 覆盖鉴权、模型列表和探测，再接 Background 唯一 listener。
4. 扩展 Profile schema/storage/options UI。保存前申请端点权限，API Key 只进入 storage.local，UI 只显示掩码。模型列表和探测失败不破坏已保存配置。
5. 实现工作台纯工具和结果状态，再接 React 组件。键盘快捷键只在工作台焦点范围内处理，低置信度和来源标识必须可见。
6. 把分析请求接到同一 Profile 的路由计划，按失败原因显示降级提示。没有可用模型调用时保留 Stage 4 本地处理结果。
7. 添加本地端点 E2E 和必要的视觉检查，随后运行完整质量门禁。

## 测试策略

- 路由测试使用表驱动输入，验证每个 tier、降级原因和请求体互斥。
- 代理测试注入 `fetch`，断言 Authorization、Gemini key header、自定义 header 和额外 body，不打印密钥。
- 工作台测试使用 React DOM 测试工具现有 Vitest 环境可支持的最小渲染方式，纯工具逻辑优先。
- 每次行为变更先运行目标测试，再运行全套 `pnpm test`。不修改或跳过 Stage 4 既有测试。

## 风险与决定

- 真实 Gemini Files API 与 GLM 公网视频通道需要用户授权，自动化仅验证请求计划和本地 fixture。
- 当前不引入 Vercel AI SDK。结构化输出 API 采用同等能力的内部接口，后续可替换实现。
- Stage 4 改动尚未提交，所有修改遵循当前工作树并避免回滚既有文件。

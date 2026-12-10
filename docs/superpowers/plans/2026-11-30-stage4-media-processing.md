# Stage 4 Media Processing Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax. Each behavior follows RED → GREEN → REFACTOR.

**Goal:** 从录制会话生成可重试的语音转写、标注关键帧及故事板。

**Architecture:** 云端 Provider 和本地 Transformers.js 共用转写段落契约。Offscreen 解码媒体和处理本地推理，云端请求通过用户选择的 Provider 配置执行。派生结果成功后原子写入 IndexedDB，失败时保留原始音视频分片和先前成功的结果。

**Tech Stack:** TypeScript, WXT, Vitest, IndexedDB, Chromium Media/Canvas APIs, Transformers.js Web build.

**Spec:** [Stage 4 设计](../specs/2026-11-30-stage4-media-processing.md) 与 [上游 Stage 4 规格](../../walkthrough_extension_agent_spec.md#stage-4-语音转写双轨引擎与关键帧自动抽图标注)

## Global Constraints

- 兼容现有 `TranscriptSegment`、IndexedDB v2 `mediaChunks` 与 `ScreenshotRecord` 契约。
- 模型 API 请求只能由用户显式发起并发送到用户选定的 endpoint。
- 本地推理只收本地解码的 PCM，模型首次下载报告进度并缓存。
- ASR 或关键帧失败不得删除或覆盖 `mediaChunks`。
- 候选去重窗 1500ms；每分钟默认自动帧密度 4–8 张；压缩帧长边 ≤1280px、JPEG/WebP quality 82%。
- Provider 超时后指数退避重试；自动失败后允许传入新的 Provider 配置重试。
- 全面遵循 AGENTS.md MV3、消息验证、CSP、许可证与 Offscreen 生命周期规则。
- 运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm license:check`。

## Review Focus

- OpenAI-Compatible endpoint 的尾斜杠、multipart 边界、未知 Provider verbose_json 能力及超时必须有确定行为。
- Gemini 结果只有按文本推断的时间戳时，不得标成词级精确时间。
- WebGPU API 存在但模型初始化或推理失败时，必须有可测的 WASM 降级。
- MediaRecorder 暂停会让墙钟事件时间与录像媒体时间分歧，抽帧寻址必须基于媒体时钟或显式校正。
- 人工打点与画笔在时间窗内合并并保留。错误优先获得自动帧名额，自动候选过密时沿时间轴均匀选取。
- 失败发生在转写成功、抽帧失败或事务提交期间时，旧派生结果及所有原始轨必须保持完整。

### Task 1: 云端 Provider 与隐私脱敏

**Files:** Create `src/asr/types.ts`, `src/asr/cloud.ts`, `src/privacy/redactor.ts`; Test `tests/cloud-asr.test.ts`, `tests/redactor.test.ts`.

- [x] 先写 OpenAI-Compatible multipart、verbose_json 规范化与 JSON 回退测试。
- [x] 覆盖 Gemini Files、原生词级标注映射和通用音频的时间范围。
- [x] 覆盖连接与响应体超时、退避、错误脱敏和禁止跟随重定向。
- [x] 覆盖手机号、邮箱、身份证、银行卡、Bearer Token、常见 API Key 与开关。
- [x] 运行目标测试确认 RED，完成实现后运行目标测试和全量单测。

### Task 2: Transformers.js 本地 Whisper

**Files:** Create `src/asr/localWhisper.ts`, `src/asr/audio.ts`, `src/asr/whisper.worker.ts`; Modify `package.json`, `pnpm-lock.yaml`, license/build gates as needed; Test `tests/local-whisper.test.ts`.

- [x] 核验 registry 与源码 LICENSE，使用 RFC 矩阵中的 Transformers.js 4.3.2。
- [x] 先写 WebGPU 选择、WASM 回退、模型进度、段落与缓存测试，观察 RED。
- [x] 实现本地 Worker、语音区间语言检测、16 kHz PCM 与 WAV 转换。
- [x] 构建并检查 Worker 引用随扩展打包的 ONNX WASM。

### Task 3: 关键帧与故事板

**Files:** Create `src/media/keyframeExtractor.ts`, `src/media/contactSheet.ts`; Test `tests/keyframes.test.ts`, `e2e/50-stage4-processing.spec.ts`.

- [x] 写时间窗去重、优先级、密度、帧差与 2×2/3×2 网格坐标测试。
- [x] 写原图与压缩标注图的格式、尺寸和像素断言。
- [x] 实现候选筛选、暂停区间时间换算、历史录像寻址、自动标注和按需补帧。
- [x] 实现 4/6 帧故事板，测试网格坐标与不足一页的情形。

### Task 4: 会话处理与事务持久化

**Files:** Create `src/media/sessionProcessor.ts`; Modify `src/storage/db.ts`; Test `tests/session-processor.test.ts`, `tests/db.test.ts`.

- [x] 写处理成功替换派生结果、保留手动帧与跨会话隔离的 RED 测试。
- [x] 写转写失败时 raw chunks 和已有结果不变的 RED 测试。
- [x] 实现 ready 会话的轨道选择、完整音频 Blob 装配和一次事务提交。
- [x] 运行单测观察 GREEN。验证截图 ID 冲突时事务回滚，保留旧结果。

### Task 5: 扩展装配与验收

**Files:** Integrate `entrypoints/offscreen/`, `entrypoints/sidepanel/`, and validated protocol/background routes only if needed; add `e2e/50-stage4-processing.spec.ts` or `docs/manual-test-stage4.md`.

- [x] 连通使用单监听器的 Offscreen 和 Side Panel，提供显式处理与 Provider 重试入口。
- [x] 验证消息来源、会话与请求字段。在扩展设置保存主模型连接，复用配置的响应只包含非密钥字段。
- [x] 使用合成 120 秒中英录像实跑 WebGPU 和断网复跑。通过模拟云端验证端点切换、智谱 WAV 分片及主模型密钥复用。
- [x] 运行完整门禁与 Chromium 测试，并完成独立代码复核。记录证据与真实云服务的验证范围。

## 验收证据

见 [Stage 4 验收](../../manual-test-stage4.md)。最终常规 Chromium 套件 13 项，真实本地推理 1 项，Vitest 444 项全部通过。

# Stage 2：MV3 录屏核心引擎 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在 Background SW 实现持久化录制状态机 + Offscreen 幂等管理 + 双模式录屏混音引擎（tabCapture / getDisplayMedia、tab 直通、混音 + 独立纯麦克风轨、RMS 电平广播、5s 分片防 OOM）+ 麦克风权限引导 + Pause/Resume/Finish/Cancel + SW 冷启动恢复 + Side Panel 回放。

**Architecture:** 状态机/协议/分片队列为纯逻辑（Node 可 TDD）；引擎编排层用可注入假件（recorderFactory/graph/clock）测试编排语义；浏览器绑定（AudioContext 图、真实 MediaRecorder、chrome.* 调用）保持薄层走手动验收。媒体数据流：录制全部在 offscreen document（模式 B 主路径，R16 spike 验证；失败回退方案已记录），分片直接写 IndexedDB（不经 SW 中转，SW 重启不丢数据）。

**Tech Stack:** wxt 0.21.5 · zod 4.6.7 · idb 8.0.4（DB_VERSION 1→2：mediaChunks 增 track 维度）· fake-indexeddb · vitest。

**Spec:** 用户 Stage 2 指令（本会话）；[docs/architecture-rfc.md](../../architecture-rfc.md) §5.1/§5.2/§5.7/§5.8/R16；[docs/walkthrough_extension_agent_spec.md](../../walkthrough_extension_agent_spec.md) §4/§4.1/§8.2/§8.5。

## Global Constraints

- MV3 禁区（AGENTS.md §6）16 条全生效；**本 Stage 兑现 M15 债务：所有跨上下文消息走 zod 信封（wl/media、wl/panel、wl/capsule）**。
- SW 零跨生命周期内存态：状态机快照每次迁移即写 `chrome.storage.session`；录制重活全在 offscreen；`setTimeout/setInterval` 仅允许在 offscreen/页面文档（禁区 #7 仅约束 SW）。
- 分片纪律：`timeslice = 5000`，`ondataavailable` → ChunkQueue 顺序异步写 IndexedDB（防 OOM：写完释放引用；失败上抛可辨识错误）。
- 模式 B 主路径 = offscreen 内 `getDisplayMedia`（官方 screen-capture 指南模式）；R16 spike（真实 Chrome 验证选择器弹出）列入手动验收；若失败回退「可见引导页取流就地录制」——设计已留位，实现待 spike 结论（Ruling）。
- 取消必须彻底释放：MediaStream tracks 全 stop、offscreen 用毕关闭、该会话分片删除。
- 状态机含 CANCELLED 终态（用户 Stage 2 指令）；schema `WalkthroughSession.status` 增 `'cancelled'`。
- DB v2：mediaChunks 复合主键 `['sessionId','track','seq']`（track: 'av' | 'mic'），v1→v2 迁移删除重建该 store（开发期无存量数据，Ruling 记录）。
- 浏览器绑定薄层（audioPipeline 图构建、真实 MediaRecorder、权限页 UI、回放 UI）以手动验收清单验证；其余全部 TDD。

## Review Focus

1. **SW 30s 休眠/手动重启丢状态** → 快照持久化 + 冷启动 reconcile（offscreen 存活→保持；消失→从分片 salvage 收尾）→ Task 2 测试。
2. **分片写入竞态/丢块**（ondataavailable 高频连发、写库慢）→ ChunkQueue 顺序/背压/错误传播 → Task 3 测试（慢写假件 + 连发断言零丢失）。
3. **暂停期间时间误计**（durationMs 混入暂停段）→ 假时钟测试：pause 段不计入 → Task 4。
4. **取消泄漏**（tracks 未停 / offscreen 未关 / 分片未删）→ cancel 断言全释放 + chunks 删除 → Task 4。
5. **消息伪造/畸形**（宿主页面冒充、坏 envelope）→ protocol zod 拒绝 + router 不处理未校验消息 → Task 1/5。

---

### Task 1: 消息协议（zod 信封）与录制状态机

**Files:** Create `src/shared/protocol.ts`、`src/state/recorderState.ts`；Modify `src/types/schema.ts`（status 增 'cancelled'）；Test `tests/protocol.test.ts`、`tests/recorder-state.test.ts`

**Interfaces（后续任务依赖的精确导出）：**
- `EnvelopeSchema`：`{v:1(literal), channel: enum('wl/media'|'wl/capsule'|'wl/probe'|'wl/panel'|'session/*'), type: string(min1), payload: unknown, requestId: string(min1), ts: number(int≥0)}`；`makeEnvelope(channel, type, payload, requestId?): Envelope`；`parseEnvelope(raw): Envelope`（不合法抛 `[wl:protocol]` 前缀错）。
- 命令 payload schema：`StartTabCapture{sessionId:uuid, streamId:string(min1)}`、`StartDisplayCapture{sessionId:uuid}`、`EngineControl{sessionId:uuid}`（pause/resume/get-engine-status）、`StopSession{sessionId:uuid, reason:enum('finish'|'cancel')}`、`EngineEvent`（off→SW：`recording-started/recording-finished{sessionId,durationMs,chunkCount}/recording-cancelled{sessionId}/engine-error{sessionId,code,message}/audio-level{sessionId,level:0..1}/chunk-saved{sessionId,track,seq,bytes,timestampMs}`）、panel 命令 `StartSession{mode, outputTemplateId, userGoalPrompt?}`、`MicPermissionResult{granted:boolean, error?}`。
- 状态机：`RecorderState = 'idle'|'preparing'|'recording'|'paused'|'processing'|'ready'|'failed'|'cancelled'`；`RecorderEvent = 'START_REQUESTED'|'PREPARE_DONE'|'PREPARE_FAILED'|'RECORDING_STARTED'|'PAUSE'|'RESUME'|'FINISH_REQUESTED'|'FINISH_DONE'|'CANCEL_REQUESTED'|'CANCEL_DONE'|'FAIL'`；`transition(state, event): RecorderState`（非法迁移抛 `非法状态迁移: <state> × <event>`）；快照类型 `RecorderSnapshot{state, sessionId?, updatedAt, detail?}`。
- `WalkthroughSessionSchema.status` 枚举增 `'cancelled'`。

- [x] Step 1: RED 两测试文件（协议：合法 envelope/坏 channel/坏 type/伪造 payload 拒绝；状态机：表驱动全合法迁移 + 非法迁移抛错 + 快照形状）
- [x] Step 2: 跑确认 RED → Step 3: GREEN 实现两模块 + schema 修改 → Step 4: 套件绿 → Step 5: Commit `feat: add message protocol and recorder state machine`

### Task 2: 状态持久化、offscreen 幂等管理与 SW 冷启动恢复

**Files:** Create `src/state/sessionStore.ts`、`src/background/offscreenManager.ts`、`src/background/recovery.ts`；Test `tests/session-store.test.ts`、`tests/offscreen-manager.test.ts`、`tests/recovery.test.ts`

**Interfaces:**
- `SessionStore`（注入 `StorageAreaLike{get,set}`，默认包装 `browser.storage.session`）：`save(snapshot: RecorderSnapshot): Promise<void>`（键 `'wl:recorderSnapshot'`）、`load(): Promise<RecorderSnapshot | null>`（坏 JSON → null + console.warn）、`clear()`。
- `OffscreenManager`（注入 `chromeRuntimeLike{getContexts(), offscreen:{createDocument,closeDocument}}`）：`ensure(reason: 'USER_MEDIA'|'DISPLAY_MEDIA'): Promise<void>`（存在即复用——先 getContexts 查 OFFSCREEN_DOCUMENT；创建仅一次，重复创建错误吞掉重查）、`closeIfOpen(): Promise<void>`。
- `reconcileOnStartup(snapshot: RecorderSnapshot, offscreenAlive: boolean, engineStatus: {sessionId, state} | null): {next: RecorderSnapshot, action: 'none'|'salvage'|'fail'}`——活动态(recording/paused/preparing/processing) + offscreen 活 + engine 匹配 sessionId → none；活动态 + offscreen 死/不匹配 → salvage（状态 ready、session 从分片收尾）；快照 null/idle → none。
- Chrome mock：测试用注入假件（ContextsResult 形状按 chrome.runtime.Contexts）。

- [x] Step 1: RED（store 坏数据→null 不炸；manager 幂等/复用/关闭；reconcile 三分支含 salvage）→ Step 2: 确认 → Step 3: GREEN → Step 4: 套件绿 → Step 5: Commit `feat: session snapshot store, offscreen manager and SW recovery`

### Task 3: DB v2 与媒体纯函数层（RMS / 合并 / 分片队列）

**Files:** Modify `src/storage/db.ts`（DB_VERSION=2 + track 维度 + addMediaChunk/listMediaChunks 带签名更新）；Create `src/media/rms.ts`、`src/media/blobMerge.ts`、`src/media/chunkWriter.ts`；Modify `tests/db.test.ts`；Create `tests/media.test.ts`

**Interfaces:**
- `MediaChunkRecord{sessionId, track: 'av'|'mic', seq, blob, timestampMs}`；主键 `['sessionId','track','seq']`；`addMediaChunk(c)`（track 校验枚举、seq 非负、重复 → 'duplicate-seq'）；`listMediaChunks(sessionId, track?)`（升序，可按轨过滤）；`deleteMediaChunksBySession(sessionId)`（cancel 清理用）。
- `rmsToDb(samples: Float32Array): number`（满刻度正弦≈0dBFS、静音=-Infinity→返回 -60 下限、钳位）；`levelFromDb(db): number`（0..1 UI 电平，-60→0、0→1）。
- `mergeChunksToBlob(chunks: MediaChunkRecord[]): {blob: Blob, mimeType: string}`（同轨 concat，av→'video/webm'，mic→'audio/webm'；空数组→空 Blob）。
- `ChunkWriter`（注入 `writeChunk(c: MediaChunkRecord): Promise<void>` 与 `deleteAll(sessionId)`）：`push(track, blob, timestampMs): void`（不 await，内部顺序队列；每轨独立 seq 递增）；`flush(): Promise<void>`（等全部写完；写失败→上抛 `[wl:chunk]` 前缀错误且停止接收）；`purge(sessionId): Promise<void>`。

- [x] Step 1: RED（db v2：新键形状/重复 seq 按轨/过滤/删除；v1→v2 迁移清旧 store；rms 数值表；merge；ChunkWriter 慢写连发零丢失+顺序+seq+错误传播）→ Step 2: 确认 → Step 3: GREEN → Step 4: 套件绿 → Step 5: Commit `feat: media chunk track dimension, rms, merge and sequential writer`

### Task 4: 录制引擎编排（注入假件 TDD）

**Files:** Create `src/media/recordingEngine.ts`、`src/media/audioPipeline.ts`（浏览器薄层）；Test `tests/recording-engine.test.ts`

**Interfaces:**
- `EngineDeps{redeemTabStream(streamId): Promise<{tabStream}>, getMicStream(): Promise<MediaStream>, getDisplayStream(): Promise<MediaStream>, buildGraph(input: {tabStream?, micStream?, displayStream?}): AudioGraph, createRecorder(stream, track: 'av'|'mic'): RecorderLike, chunkWriter: ChunkWriter, emit(msg: EngineEvent): void, now(): number, makeTimer(): {set(fn,ms): void, clear(): void}}`
- `AudioGraph{mixedStream: MediaStream, micOnlyStream: MediaStream | null, analyserSampler: () => number, close(): void}`（audioPipeline.ts 浏览器实现：tab 音频→destination 直通 + tab&mic→MediaStreamAudioDestinationNode 混合；mic 独立轨；AnalyserNode 采样给 RMS）
- `RecorderLike{start(timeslice): void, pause(), resume(), stop(), stream}`（浏览器= MediaRecorder 包装，timeslice=5000）
- `RecordingEngine`：`startTab({sessionId, streamId})` / `startDisplay({sessionId})`（建轨→双 recorder→emit recording-started；失败 emit engine-error）；`pause()/resume()`（双 recorder 同步）；`finish(): Promise<{durationMs, chunkCount}>`（stop→flush→emit recording-finished；durationMs=有效时长，暂停段不计）；`cancel(): Promise<void>`（stop+全 track stop+graph close+chunkWriter.purge+emit recording-cancelled）；`startLevelLoop()`（100ms 节流 emit audio-level）；`status(): {sessionId, state, durationMs}`。

- [x] Step 1: RED（假 recorder/假流/假时钟：start 双 recorder+started 事件；chunk push 顺序；pause/resume 双 recorder 调用；finish 时长排除 pause 段（假时钟拨 10s→pause→拨 30s→resume→拨 10s→finish=20s）；cancel 全释放断言（tracks stopped/graph closed/purged/emitted）；audio-level 10Hz 节流（假 timer 拨 25 次只 emit 2 次）；engine-error 路径）→ Step 2: 确认 → Step 3: GREEN（引擎纯编排）+ audioPipeline 薄层（无单测，文档注释指向手动验收）→ Step 4: 套件绿 → Step 5: Commit `feat: recording engine orchestration with injectable fakes`

### Task 5: Background 装配、权限引导、启动入口与回放

**Files:** Modify `entrypoints/background.ts`（router 装配+冷启动恢复）、`entrypoints/offscreen/main.ts`（引擎宿主）、`entrypoints/permissions/App.tsx`（麦克风授权流）、`entrypoints/popup/App.tsx`（双模式启动+停止）、`entrypoints/sidepanel/App.tsx`（会话列表+回放）；Create `src/background/router.ts`、`src/background/micPermission.ts`；Test `tests/router.test.ts`、`tests/mic-permission.test.ts`

**Interfaces:**
- `RecorderRouter`（注入：state 转发、SessionStore、OffscreenManager、engineBridge{send(msg), onEvent(cb)}、sessionsApi{createSession, finalizeSession, cancelSession, listSessions}、micBootstrap、openPage(url)）：处理 wl/panel `start-session`（建 session→PREPARING→mic 引导→ensure offscreen→发 start-tab-capture(由 launcher 提供的 streamId)/start-display-capture）；`pause/resume/finish/cancel`；处理 wl/media 引擎事件（recording-started→RECORDING、finished→PROCESSING→READY+session 收尾、cancelled→CANCELLED、engine-error→FAILED）；`get-status`。所有入站消息先 `parseEnvelope`，非法丢弃记 warn。
- `micBootstrap(openPage, waitFor(fn), timeoutMs=120_000): Promise<void>`（打开 permissions 页→等 `MicPermissionResult{granted:true}`；granted=false/超时抛错）。
- permissions 页：加载即 `navigator.permissions.query({name:'microphone'})`；prompt/denied 显示「授予麦克风」按钮（getUserMedia 成功后立即停 tracks、回报 granted）；页面自动回报当前状态。
- popup：模式 A 按钮（调 `browser.tabCapture.getMediaStreamId({targetTabId})` 后发 start-session）、模式 B 按钮（直接发 start-session{mode:'screen'}）、录制中显示 暂停/完成/取消。
- sidepanel：列出 sessions（ready 在前）→ 点击加载 av 分片 mergeChunksToBlob → `<video controls>` 播放（URL.createObjectURL，卸载时 revoke）。
- offscreen main：装配真实 EngineDeps（audioPipeline + MediaRecorder + ChunkWriter→db）+ 处理 wl/media 命令 + emit 事件回 SW。

- [x] Step 1: RED（router：合法 start-session 全链路状态迁移+出站消息序列；非法 envelope 丢弃不炸；finish 收尾 READY；cancel 清理；reconcile on 启动。micBootstrap：granted 路径、denied 抛错、超时抛错）→ Step 2: 确认 → Step 3: GREEN 实现装配（UI 薄层手动验收）→ Step 4: 套件绿+typecheck+lint+build → Step 5: Commit `feat: background router, mic bootstrap, launcher and playback`

### Task 6: 全量门禁、手动验收清单与文档同步

**Files:** Create `docs/manual-test-stage2.md`；Modify `docs/architecture-rfc.md`（附录 B 增补：CANCELLED 终态、DB v2 track 维度、模式 B offscreen 主路径+R16 回退设计、wl/panel 增 mic 命令）、`AGENTS.md`（目录树补 src/state、src/media、src/background）

- [x] Step 1: 五项门禁全绿（license:check/typecheck/lint/test/build+产物校验）
- [x] Step 2: 手动验收清单（对照用户三条验收标准：状态机+分片单测已自动；真实 Chrome 录制 1 分钟双音轨+暂停继续音画同步+回放；SW 手动重启恢复）
- [x] Step 3: 文档同步 + Commit `docs: stage 2 rulings and manual test guide`

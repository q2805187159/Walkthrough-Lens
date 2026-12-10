# Stage 3 胶囊、标注与网页深度探针实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付 Stage 3 的 Shadow DOM 录制胶囊、网页事件采集、源码/异常/网络探针及可验证的 Chromium 端到端链路。

**Architecture:** 纯函数核心放在 `src/probe/`，入口只做浏览器 API、消息和生命周期装配。胶囊在 `entrypoints/capsule.content.ts` 通过 WXT `createShadowRootUi` 创建 Shadow DOM，探针在 `entrypoints/probe.content.ts` 以 MAIN world 安装并通过 `window.postMessage` 回传，事件沿现有 `CapturedEvent`/`putEvent` 进入 IndexedDB。

**Tech Stack:** WXT 0.21.5, TypeScript 5.9, React 19, zod 4, idb 8, Vitest, Playwright, `@medv/finder` 4.0.2.

**Spec:** `docs/superpowers/specs/2026-11-30-stage3-capsule-probe-design.md`

## Global Constraints

- 所有胶囊和标注层尺寸、间距、坐标与动画必须使用 `px`，不得使用 `rem`。
- Content script 和 MAIN world 不得读取 API Key、发起模型请求或写宿主页面。
- 所有跨上下文消息先通过现有 envelope/zod 校验，未处理消息同步返回 `undefined`。
- 胶囊状态和音量只能定向发给会话所属 `tabId`，不得向所有网页标签广播。
- 事件写入沿用 `CapturedEventSchema` 与 `putEvent`，不升级 IndexedDB schema。
- 录制时间用录制起点相对毫秒，探针卸载时还原所有原生函数和监听器。
- 新依赖先核验 registry license。`@medv/finder@4.0.2` 为 MIT，禁止引入 GPL/AGPL 运行时依赖。
- 每个行为先写失败测试并实际观察 RED，再写最小实现，之后跑全套 `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm license:check`。

## Review Focus

- 受保护 URL 无法注入时，扩展必须在可见页面给出切换桌面窗口/全屏模式的提示。
- React 19 `_debugStack` 无 source map 时必须保留组件名和 DOM fallback，不能伪造文件路径。
- fetch/XHR/console/error 包装失败时必须透传原始行为，卸载后原函数引用恢复。
- 事件采集必须忽略 Shadow DOM 内 `data-walkthrough-ignore="true"`，并对 password、`autocomplete` 信用卡字段和 `data-sensitive` 强制 `[REDACTED]`。
- 胶囊拖动、键盘句柄移动、贴边磁吸和 viewport resize 不能把控件移出可视区域。

### Task 1: 探针纯函数与协议/定位器核心

**Files:**
- Modify: `package.json`, `pnpm-lock.yaml`（加入已核验的 `@medv/finder@4.0.2`）
- Modify: `src/shared/protocol.ts`（增加 session events/probe payload schema）
- Create: `src/probe/sensitive.ts`
- Create: `src/probe/ignore.ts`
- Create: `src/probe/locator.ts`
- Create: `src/probe/source-map.ts`
- Test: `tests/probe-locator.test.ts`
- Test: `tests/probe-source-map.test.ts`

**Interfaces:**
- `isSensitiveField(element: { type?: string; autocomplete?: string; dataset?: DOMStringMap; }) -> boolean`
- `redactInputValue(element: { value?: string } & SensitiveFieldLike) -> string`
- `isIgnoredTarget(target: { closest?: (selector: string) => Element | null } | null) -> boolean`
- `buildPlaywrightLocator(element: Element, finder?: (element: Element) => string) -> string | undefined`
- `parseSourceMapStackFrame(stack: string, map: SourceMapLike, sourceRoot?: string) -> { filePath: string; line: number; column?: number } | undefined`

- [x] **Step 1: Write failing tests** for selector priority, redaction matrix, ignore ancestor, Source Map `sources/sourceRoot` and unmapped fallback.
- [x] **Step 2: Run `pnpm vitest run tests/probe-locator.test.ts tests/probe-source-map.test.ts`** and observe expected missing-module failures.
- [x] **Step 3: Add the dependency and implement the four focused modules** with no DOM globals at module load.
- [x] **Step 4: Re-run focused tests and then `pnpm test`**.
- [x] **Step 5: Commit** with `feat: add stage 3 probe primitives` and trailers for Tested and Scope-risk.

### Task 2: MAIN world probe lifecycle and event normalization

**Files:**
- Create: `src/probe/page-probe.ts`
- Create: `src/probe/event-normalizer.ts`
- Create: `src/probe/framework-source.ts`
- Create: `src/probe/source-map-resolver.ts`
- Modify: `src/probe/source-map.ts` (export generated stack frame parser)
- Modify: `src/shared/protocol.ts` (probe control/request/response message schemas)
- Modify: `entrypoints/probe.content.ts`
- Test: `tests/page-probe.test.ts`
- Test: `tests/framework-source.test.ts`
- Test: `tests/source-map-resolver.test.ts`
- Test: `tests/protocol.test.ts`

**Interfaces:**
- `createPageProbe(options: PageProbeOptions) -> { detach(): void }`
- `normalizeProbeMessage(raw: unknown, startedAt: number) -> NormalizedProbeEvent | undefined`
- `PageProbeOptions` includes `now`, `postMessage`, `getSourceHint`, and optional `fetch/XHR/console/window` bindings for deterministic tests.

- [x] **Step 1: Write failing tests** for console.error, window.onerror, unhandledrejection, fetch >=400, XHR >=400, timestamp relative to start, native return/throw behavior, and detach restoration.
- [x] **Step 2: Run the focused tests and observe RED** caused by missing probe, source extraction, resolver and message schemas.
- [x] **Step 3: Implement wrapper lifecycle** with saved originals, `try/catch`, status-only network metadata, and fixed `wl/probe` postMessage marker.
- [x] **Step 4: Add React 18/19 and Vue 2/3 source hint extraction** using read-only traversal, `_debugSource` first and `_debugStack` source-map resolution second. Test Vue 3 `type.__file`, Vue 2 `__vue__`, source-map mapped frames and no-map fallback.
- [x] **Step 5: Add same-origin Source Map discovery** from script `sourceMappingURL` comments with inline base64 support and per-script caching.
- [x] **Step 6: Make `entrypoints/probe.content.ts` a thin `defineContentScript` binder** for validated attach/detach and source-hint request/response messages.
- [x] **Step 7: Run focused tests, `pnpm test`, `pnpm typecheck`, `pnpm lint`, and `pnpm build`**.
- [x] **Step 8: Commit** with `feat: add main world page probe`.

### Task 3: Isolated event collector and capsule controller

**Files:**
- Create: `src/probe/event-collector.ts`
- Create: `src/probe/capsule-ui.ts`
- Modify: `entrypoints/capsule.content.ts`
- Modify: `src/media/recordingEngine.ts`, `src/media/offscreenWiring.ts`, `src/shared/protocol.ts` (mic mute command)
- Modify: `src/types/schema.ts` (optional session `tabId`)
- Test: `tests/event-collector.test.ts`
- Test: `tests/capsule-controller.test.ts`
- Test: `tests/recording-engine.test.ts`, `tests/offscreen-wiring.test.ts`

**Interfaces:**
- `createEventCollector(options: EventCollectorOptions) -> { start(): void; stop(): void; flush(): Promise<void> }`
- `mountCapsuleUi(container: HTMLElement, options: CapsuleUiOptions): CapsuleUiController` provides state, volume, pointer feedback and teardown.
- Collector options provide `sessionId`, `startedAt`, `sendBatch`, `now`, `window`, and `document`.

- [x] **Step 1: Write failing tests** for click/input/navigation listeners, debounce aggregation, ignore filtering, coordinates and target locator, manual mark and annotation events.
- [x] **Step 2: Run focused tests and observe RED**.
- [x] **Step 3: Implement collector** using the Task 1 primitives and `CapturedEventSchema`-compatible records.
- [x] **Step 4: Write failing engine tests** proving `setMicMuted(true/false)` toggles the microphone capture track while leaving the primary tab/display audio unchanged; test the `mute-mic` offscreen command.
- [x] **Step 5: Implement mic mute in RecordingEngine/OffscreenWiring** and verify focused tests.
- [x] **Step 6: Write failing controller tests** for state transitions, 4-bar audio level, auto-dim timer, keyboard shortcuts, cancel confirmation threshold, and px-only style source.
- [x] **Step 7: Implement Shadow DOM capsule** with `createShadowRootUi`, dedicated draggable handle, pointer capture, clamping/magnetism, ripple, caption strip, drawing overlay and native dialog confirmation. Use `data-walkthrough-ignore="true"` on every extension node.
- [x] **Step 8: Fix the existing listener discipline** so unsupported messages return synchronous `undefined`, and route capsule commands through existing envelopes.
- [x] **Step 9: Run focused and full tests, then commit** with `feat: add isolated event collector and capsule ui`.

### Task 4: Background event persistence and protected-page UX

**Files:**
- Modify: `src/background/wiring.ts` or `src/background/router.ts` to accept validated `session/* events-batch`.
- Modify: `entrypoints/background.ts` to persist batches using `putEvent` and screenshots using `putScreenshot`.
- Modify: `src/background/wiring.ts` for event batches and screenshot requests.
- Modify: `src/background/router.ts`, `src/background/wiring.ts`, and `entrypoints/background.ts` for tab-targeted capsule state/audio messages and sender-tab status filtering.
- Modify: visible extension entrypoints that launch recording to show a protected-page guidance state.
- Test: `tests/event-routing.test.ts`
- Test: `tests/protected-page.test.ts`

**Interfaces:**
- `EventsBatchSchema` validates `{ sessionId, events: CapturedEvent[] }`.
- `handleEventsBatch(payload: unknown) -> Promise<void>` persists every event after schema validation.
- `capture-annotation` relays the session ID and event timestamp to Offscreen. Offscreen captures the session's video track and returns the stored PNG identifier and dimensions.
- `getRecordingAvailability(url: string) -> { allowed: boolean; mode: 'tab' | 'screen'; message?: string }`.

- [x] **Step 1: Write failing tests** for valid batch persistence, malformed event rejection, session isolation, screenshot record persistence with returned `screenshotId`, and `chrome://`, `chrome-extension://`, Web Store rejection with desktop/fullscreen guidance.
- [x] **Step 2: Run focused tests and observe RED**.
- [x] **Step 3: Add validated event batch and screenshot handling** with the originating tab and current session checked. Capture from the active Offscreen video track, store PNG in IndexedDB, and return the screenshot ID.
- [x] **Step 4: Add protected-page availability helper and visible popup state**, including the Web Store host and the desktop/fullscreen instructions.
- [x] **Step 5: Run unit tests and existing wiring tests, then commit** with `feat: persist stage 3 events and protected page guidance`.

### Task 5: Chromium E2E and static build verification

**Files:**
- Modify: `e2e/helpers.ts` to support Chromium launch overrides. Fixtures and IndexedDB queries live in the Stage 3 spec.
- Create: `e2e/40-stage3-capsule-probe.spec.ts`
- Modify: `scripts/verify-build.mjs` to assert capsule/probe markers and no `rem` in capsule styles if needed.
- Create: `docs/manual-test-stage3.md`

- [x] **Step 1: Write the E2E test** for root font-size distortion, click/input capture, button coordinates and Playwright locator, console.error, fetch 500, and cleanup.
- [x] **Step 2: Run `pnpm test:e2e -- e2e/40-stage3-capsule-probe.spec.ts`** and observe the expected failure before implementation is complete.
- [x] **Step 3: Make the fixture and build verifier pass** without adding test-only production branches.
- [x] **Step 4: Run the complete gate** `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm license:check` and run Stage 3 E2E when Chromium is available.
- [x] **Step 5: Commit** with `test: verify stage 3 capsule and probe flow`.

## Plan self-review

- Every requested target maps to a task. Capsule behavior is Task 3, event collection and sensitive filtering span Tasks 1 and 3, MAIN probe is Task 2, persistence and protected-page guidance are Task 4, and local React/Vue plus 500/console acceptance is Task 5.
- Shared interfaces are explicit. Task 1 primitives feed Tasks 2 and 3, Task 2 emits normalized probe events consumed by Task 4, and Task 3 emits `CapturedEvent` batches consumed by Task 4.
- The highest-risk inputs are listed in Review Focus and pinned to tests in Tasks 1–5.
- `@medv/finder` is the only new runtime dependency. Its registry license is MIT, matching the RFC whitelist.

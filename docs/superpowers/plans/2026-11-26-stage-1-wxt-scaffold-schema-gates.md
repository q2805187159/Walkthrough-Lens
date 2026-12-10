# Stage 1：WXT 工程脚手架、核心 Schema 与质量门禁 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 初始化可加载的 WXT MV3 扩展工程（React + TS + Tailwind v4），建立全部质量门禁，并以 TDD 交付核心 zod 数据契约、IndexedDB 存储层与预设注册表。

**Architecture:** WXT 0.21.5 以文件约定生成 manifest（entrypoints：background / capsule.content / probe.content(MAIN) / offscreen / sidepanel / popup / options / permissions）。业务代码分层：`src/types`（zod 契约）→ `src/storage`（idb + chrome.storage 封装，依赖注入可测）→ `src/ai`（输出模板注册表）。门禁：`pnpm lint / typecheck / test / build / license:check`，build 末尾挂 manifest 静态校验脚本。

**Tech Stack:** wxt 0.21.5、react 19.3.1、tailwindcss 4.3.5 + @tailwindcss/vite、zod 4.6.7、idb 8.0.4、vitest、fake-indexeddb、eslint + prettier。

**Spec:** 用户 Stage 1 指令（本会话）；上游 [docs/walkthrough_extension_agent_spec.md](../../walkthrough_extension_agent_spec.md) §5.1 数据契约；[docs/architecture-rfc.md](../../architecture-rfc.md) §3.1 依赖矩阵 / §5 架构 / §9.1 能力档案。

## Global Constraints

- 版本基线（RFC §3.1 核验于 2026-11-26）：wxt 0.21.5、react/react-dom 19.3.1、tailwindcss + @tailwindcss/vite 4.3.5、zod 4.6.7、idb 8.0.4。
- **只安装本 Stage 实际使用的依赖**（YAGNI）：lucide-react / jszip / @ai-sdk/* / @huggingface/transformers 等在后续 Stage 用到时再引入；每次新增依赖前先查 npm registry license 并过白名单（MIT / Apache-2.0 / ISC / BSD / 双许可 MIT 分支），零 GPL。
- Node ≥22、pnpm、TypeScript ≥5.4（按 registry 实际 latest 装并核验）。
- MV3 禁区（AGENTS.md §6）全条生效；密钥/模型请求代码不进本 Stage（仅 schema + 预设数据）。
- TDD 硬性：每个行为先写失败测试并亲眼看它失败；`pnpm test` 每任务末全绿。
- 数据契约字段名与用户 Stage 1 指令逐字对齐（mode/outputTemplateId/userGoalPrompt/pageContext/status…）；与上游规格 §5.1 的差异走附录 B 裁定（如 intentPreset → outputTemplateId、WalkthroughIssue → StructuredItem 通用化）。

## Review Focus

1. **损坏/手改过的持久化数据**（IndexedDB 旧记录、storage 里的坏 profile JSON）→ zod safeParse 必须拒绝并抛出可辨识错误，而不是静默通过或裸异常 → Task 2 malformed 用例、Task 4 saveModelProfile 坏数据用例。
2. **jszip 双许可引发 license:check 误报**——将来引入 `(MIT OR GPL-3.0-or-later)` 依赖时被误判 GPL → Task 1 isAllowedLicense 双许可用例。
3. **mediaChunks 乱序/重复 seq** → 读取必须按 seq 升序、重复 seq 写入被拒（复合主键）→ Task 3 复合键用例。
4. **purge 留孤儿数据**（session 删除后子表残留）→ purgeSessionsOlderThan 必须按 sessionId 级联清子表 → Task 3 级联用例。
5. **内置 preset 数据漂移**（手改 baseUrl/枚举/字段名）→ 注册表导出的每个内置项必须能被自身 schema parse → Task 4 "每个内置 preset 均合法" 用例。

---

### Task 1: WXT 脚手架与质量门禁

**Files:**
- Create: `package.json`、`wxt.config.ts`、`tsconfig.json`、`eslint.config.js`、`.prettierrc.json`、`vitest.config.ts`、`src/shared/licenseCheck.ts`、`scripts/license-check.mjs`、`scripts/verify-build.mjs`、`src/style.css`
- Create entrypoints: `background.ts`、`capsule.content.ts`、`probe.content.ts`、`offscreen/index.html`+`main.ts`、`sidepanel/index.html`+`main.tsx`、`popup/index.html`+`main.tsx`、`options/index.html`+`main.tsx`、`permissions/index.html`+`main.tsx`
- Test: `tests/license-check.test.ts`
- Modify: `AGENTS.md`（目录树同步实际命名）、`.gitignore`

**Interfaces:**
- Produces: `isAllowedLicense(name: string): boolean`、`findLicenseViolations(licensesByPkg: Record<string, string>): string[]`（src/shared/licenseCheck.ts）；pnpm scripts：`dev/build/typecheck/lint/format/test/license:check`；`build` 末尾自动跑 `scripts/verify-build.mjs`（校验 .output/chrome-mv3：manifest_version=3、background service_worker、side_panel、2 个 content_scripts（其一 world=MAIN）、permissions ⊇ {offscreen,sidePanel,tabCapture,storage}、optional_host_permissions、5 个 HTML 入口文件存在）。

- [x] **Step 1: 依赖核验（AGENTS.md 红线）**：registry 拉取 wxt/react/react-dom/tailwindcss/@tailwindcss/vite/zod/idb + 新增 dev 依赖（typescript、vitest、@vitest/coverage-v8、eslint、typescript-eslint、eslint-plugin-react-hooks、eslint-config-prettier、prettier、fake-indexeddb、@wxt-dev/react、@types/react、@types/react-dom）的 `latest` license 字段，全部过白名单后才 `pnpm add`。
- [x] **Step 2: RED——写失败测试** `tests/license-check.test.ts`：isAllowedLicense 表驱动（'MIT'✓ 'Apache-2.0'✓ 'ISC'✓ 'BSD-3-Clause'✓ '(MIT OR GPL-3.0-or-later)'✓ 'GPL-3.0'✗ 'AGPL-3.0'✗ 'UNKNOWN'✗ ''✗）；findLicenseViolations（含 jszip 双许可不误报、GPL 报出、空表返回空）。
- [x] **Step 3: 跑测试确认 RED**（模块不存在导入失败）。
- [x] **Step 4: GREEN——实现** `src/shared/licenseCheck.ts` + 脚手架全套（wxt.config.ts 的 manifest 权限、各入口最小实现、门禁脚本）。规则：白名单精确匹配 MIT/Apache-2.0/ISC；BSD-2/BSD-3 前缀；双许可仅当分支全为 MIT 或 GPL* 时放行。
- [x] **Step 5: 跑测试确认 GREEN**，然后 `pnpm typecheck && pnpm lint && pnpm build` 全绿（build 含 manifest 静态校验）。
- [x] **Step 6: AGENTS.md 目录树同步**（content/ → capsule.content.ts，补 options/permissions/scripts/）+ Commit `feat: scaffold wxt mv3 project with quality gates`。

### Task 2: 核心数据契约 src/types/schema.ts

**Files:**
- Create: `src/types/schema.ts`
- Test: `tests/schema.test.ts`

**Interfaces:**
- Produces（后续所有 Stage 依赖的精确导出名）：`WalkthroughSessionSchema`、`OutputTemplatePresetSchema`、`TranscriptSegmentSchema`、`CapturedEventSchema`、`StructuredItemSchema`、`GeneratedDocumentSchema`、`ChatMessageSchema`、`ModelCapabilityProfileSchema`、`ModelProfileSchema`，及 `z.infer` 类型同名去 Schema 后缀。字段规格：
  - WalkthroughSession：`id` uuid、`title`(default '未命名会话')、`mode` enum tab|screen、`outputTemplateId` string、`userGoalPrompt`(default '')、`pageContext{url,title(default ''),viewport{width,height},userAgent(default ''),frameworkDetected enum react19|react18|vue3|vue2|unknown}`、`startedAt`、`endedAt?`、`durationMs`(default 0)、`status` enum recording|paused|processing|ready|failed。
  - OutputTemplatePreset：`id`、`name`(≤80)、`description`(default '')、`systemPrompt`(min 1)、`expectedView` enum checklist|document|hybrid、`builtIn` boolean。
  - TranscriptSegment：`id`、`sessionId`、`startMs`、`endMs`、`text`(min 1)、`words?`[{word,startMs,endMs}]、`provider`(min 1)。
  - CapturedEvent：`id`、`sessionId`、`timestampMs`、`kind` enum click|input|navigation|manual_mark|annotation_draw|console_error|network_error、`value?`(已脱敏字符串)、`coords?`{x,y,viewportW,viewportH}、`target?`{tag,textSnippet,cssSelector,playwrightLocator,boundingBox{x,y,width,height}}、`sourceHint?`{framework,componentStack[],filePath?,line?,column?,resolutionMethod enum debugSource|debugStack_sourcemap|vue_sfc|fallback_dom}、`errorDetail?`{message,stack?,requestUrl?,httpStatus?}、`screenshotId?` uuid。
  - StructuredItem：`id`、`sessionId`、`index`(正整数)、`kind` 自由 string(min 1)（bug/action/step/insight/note/任意）、`severity?` enum blocker|high|medium|low、`title`(≤200)、`summary`(default '')、`steps[]`{stepNumber,action,locator?,expectedResult?,screenshotId?}(default [])、`suspectedCodeLocations?`[{filePath?,line?,componentName?,apiEndpoint?,reason,confidence 0..1}]、`sourceQuote?`{startMs,endMs,quote}、`screenshotIds[]` uuid(≤8, default [])、`confidence` 0..1、`reviewStatus` enum pending|confirmed|rejected|edited(default pending)。
  - GeneratedDocument：`id`、`sessionId`、`title`(min 1)、`markdown`、`currentVersion`(default 1)、`versions[]`{version,markdown,createdAt,summary(default '')}(default [])、`updatedAt`。
  - ChatMessage：`id`、`sessionId`、`role` enum user|assistant|system、`content`、`createdAt`、`modelProfileId?`。
  - ModelCapabilityProfile：`supportsNativeVideo` enum none|gemini_files_api|public_video_url(default none)、`supportsMixedVideoAndImage`(default false)、`supportsMultiImage`(default false)、`maxImagesPerTurn` int ≥0(default 0)、`supportsNativeAudio`(default false)、`supportsStructuredOutput` enum json_schema|json_object|prompt_fallback(default prompt_fallback)、`supportsToolCalling`(default false)、`maxPayloadMB` positive(default 20)。
  - ModelProfile：`id` uuid、`profileName`(1..80)、`protocol` enum openai_compatible|google_gemini|openai_native|xai_grok、`baseUrl` URL、`apiKey?`、`modelId`(min 1)、`customHeaders` record(default {})、`extraBody` record(default {})、`capabilities`、`builtIn`(default false)。

- [x] **Step 1: RED** `tests/schema.test.ts`：每 schema 一组合法 fixture（safeParse 成功 + JSON round-trip 相等）+ 非法 fixture 拒绝 + 默认值填充断言 + 关键枚举拒绝（如 mode:'window'、confidence:1.5、expectedView:'canvas'、supportsNativeVideo:'openai_video_url' 旧枚举必须拒绝）。
- [x] **Step 2: 跑测试确认 RED**。
- [x] **Step 3: GREEN 实现 schema.ts**（zod v4 API：z.uuid()/z.url()/两参 z.record）。
- [x] **Step 4: 全套件 `pnpm test` GREEN + typecheck**。
- [x] **Step 5: Commit** `feat: add core zod data contracts`。

### Task 3: IndexedDB 存储层 src/storage/db.ts

**Files:**
- Create: `src/storage/db.ts`
- Test: `tests/db.test.ts`（fake-indexeddb，beforeEach `vi.stubGlobal('indexedDB', new IDBFactory())`）

**Interfaces:**
- Produces: `DB_NAME = 'walkthrough-lens'`、`DB_VERSION = 1`、`openWalkthroughDB(factory?: IDBFactory): Promise<IDBDatabase>`（stores：sessions(id, idx by-startedAt)、events(id, idx by-session)、transcripts(id, by-session)、issues(id, by-session)、chatMessages(id, by-session)、documents(id, by-session)、screenshots(id, by-session)、mediaChunks(复合主键 ['sessionId','seq'], idx by-session)）；`createStorage(db: IDBDatabase)` 返回：
  - `putSession(s: WalkthroughSession): Promise<void>`、`getSession(id: string): Promise<WalkthroughSession | undefined>`、`listSessions(): Promise<WalkthroughSession[]>`（按 startedAt 降序）
  - `addMediaChunk(c: {sessionId: string; seq: number; blob: Blob; timestampMs: number}): Promise<void>`（seq 重复→reject 'duplicate-seq'）、`listMediaChunks(sessionId: string): Promise<MediaChunkRecord[]>`（seq 升序；`MediaChunkRecord = {sessionId, seq, blob, timestampMs}`）
  - `putScreenshot(r: ScreenshotRecord)`（`{id, sessionId, timestampMs, original: Blob, compressed?: Blob, width, height, mimeType}` 原图/压缩图分离字段）、`getScreenshot(id)`
  - `putEvent / putTranscriptSegment / putStructuredItem / putChatMessage / putGeneratedDocument`（均 zod parse 后入库）、`listEventsBySession(sessionId)`、`listTranscriptsBySession`、`listItemsBySession`、`listDocumentsBySession`（sessionId 索引，时间/id 稳定序）
  - `getStorageEstimate(): Promise<{usage: number; quota: number}>`（navigator.storage.estimate 注入兜底 0）
  - `purgeSessionsOlderThan(days: number): Promise<string[]>`（按 startedAt 早于 cutoff 的 session 级联删 7 张子表，返回被删 session id）
  - `clearAllData(): Promise<void>`
- Consumes: Task 2 全部 schema。

- [x] **Step 1: RED** tests/db.test.ts：sessions CRUD+排序；mediaChunks 升序读取+重复 seq 拒绝；截图双字段；按会话列表；purge 级联（子表 0 残留）；clearAll 后全空；getStorageEstimate stub；putEvent 坏数据 reject（zod）。
- [x] **Step 2: 确认 RED**。
- [x] **Step 3: GREEN 实现**（idb openDB + 事务封装；purge 用 by-session 索引游标删除）。
- [x] **Step 4: `pnpm test` 全绿**。
- [x] **Step 5: Commit** `feat: add indexeddb storage layer with quota and purge`。

### Task 4: 预设注册表与 chrome.storage CRUD

**Files:**
- Create: `src/storage/kvStorage.ts`、`src/storage/modelProfiles.ts`、`src/ai/outputTemplates.ts`
- Test: `tests/presets.test.ts`（内存版 KeyValueStorage）

**Interfaces:**
- Produces:
  - `KeyValueStorage` 接口：`get<T>(key): Promise<T | undefined>`、`set<T>(key, value): Promise<void>`、`remove(key): Promise<void>`；`chromeLocalKeyValueStorage()`（惰性读 globalThis.chrome.storage.local）。
  - `src/storage/modelProfiles.ts`：`BUILT_IN_MODEL_PROFILES: ModelProfile[]`（7 项：glm-4.6v、glm-5v-turbo、gemini-2.5-pro、openai-gpt-4o、xai-grok、deepseek-chat、ollama-local，builtIn:true，capabilities 按 RFC §3.4 事实）；`listModelProfiles(storage?): Promise<ModelProfile[]>`（内置+自定义）、`saveModelProfile(profile, storage?)`（parse 失败 reject；builtIn 不可覆盖 reject）、`updateModelProfile(id, patch, storage?)`（合并后再 parse）、`deleteModelProfile(id, storage?)`（内置 reject）、`maskApiKey(key: string): string`（空/短→'***'，否则前 3+`***`+后 4）。存储键 `'wl:modelProfiles'`（自定义数组）。
  - `src/ai/outputTemplates.ts`：`BUILT_IN_OUTPUT_TEMPLATES: OutputTemplatePreset[]`（5 项：'builtin:walkthrough-review' checklist、'builtin:sop-tutorial' document、'builtin:test-spec' hybrid、'builtin:ux-review' document、'builtin:free-chat' hybrid）；`listOutputTemplates / saveOutputTemplate / deleteOutputTemplate`（同 CRUD 语义，内置保护）。存储键 `'wl:outputTemplates'`。
- Consumes: Task 2 ModelProfileSchema / OutputTemplatePresetSchema、Task 1 KeyValueStorage。

- [x] **Step 1: RED** tests/presets.test.ts：每个内置 model profile / output template 均通过自身 schema parse（Review Focus #5）；CRUD（save→list 出现、update 合并、delete 移除）；内置删除/覆盖 reject；坏 profile reject；maskApiKey 用例；storage 键持久化（同一 storage 实例二次 list 仍在）。
- [x] **Step 2: 确认 RED**。
- [x] **Step 3: GREEN 实现**。
- [x] **Step 4: `pnpm test` 全绿 + typecheck + lint**。
- [x] **Step 5: Commit** `feat: add model profile and output template registries`。

### Task 5: 全量门禁验收与交付

**Files:**
- Modify（如需）: `AGENTS.md`、`docs/architecture-rfc.md`（附录 B 增补 Stage 1 命名裁定行）

- [x] **Step 1: 全量门禁**：`pnpm license:check && pnpm typecheck && pnpm lint && pnpm test && pnpm build` 全绿并读输出。
- [x] **Step 2: Chrome 手动加载指引写入交付消息**（chrome://extensions → 开发者模式 → 加载已解压 → .output/chrome-mv3，预期零报错 + Side Panel 入口可用）。
- [x] **Step 3: 文档同步**（命名裁定：intentPreset→outputTemplateId、WalkthroughIssue→StructuredItem、content/→capsule.content.ts）+ Commit `docs: sync stage 1 naming rulings`。

# Walkthrough Lens 全面改造执行提示词

> 本提示词面向无历史上下文的新会话 Agent，配合以下三个文件使用：
> - **`docs/superpowers/specs/redesign-spec.md`**（详细设计规格文档，共 15 章）
> - **`docs/superpowers/specs/redesign-demo.html`**（高保真可视化参考 demo，可在浏览器打开）

---

## 0. 你的角色与任务

你是一名全栈工程师，负责将 Chrome MV3 扩展「Walkthrough Lens」从功能可用提升到**生产级、企业级、高度美观**的完整产品。

**开始工作前必须做的三件事（顺序不可变）**：
1. 读 `AGENTS.md`（全局规范锚点，所有质量门禁和禁区都在这里）
2. 读 `docs/architecture-rfc.md`（架构 RFC，理解各层职责）
3. **完整读 `docs/superpowers/specs/redesign-spec.md`（设计规格文档，共 15 章，这是你实现的唯一依据）**

---

## 1. 关于设计规格文档 `redesign-spec.md` 的重要说明

- 文档描述了每一个界面、每一个组件、每一个交互细节的**精确实现方式**
- 文档中出现的 CSS 代码、HTML 结构、数值是**直接使用的规格**，不是示意图
- **当你面临实现细节的选择时，以文档描述为准，不要自行发挥**
- 文档描述了完整的视觉 token 体系，**必须完全按照这套 token 实现**，不得使用 Tailwind 默认的 slate/gray/blue 等颜色
- 每个 Phase 结束后对照文档的验收标准自检

**关于可视化 demo `redesign-demo.html`**：
- 这是最终界面的高保真参考，在浏览器中打开后可看到所有界面状态的交互演示
- demo 包含完整的 Agent 对话流模拟（工具调用时间线、Markdown 渲染、汇总条）、Popup 三种状态、设置页、悬浮胶囊、截图编辑器
- 当文档描述和 demo 有微小差异时，**以 demo 视觉效果为准**

---

## 2. 项目背景（一段话）

Walkthrough Lens 是一个 Chromium MV3 扩展，录屏走查 + 口述 → AI（pi-agent-core 多轮工具调用）自动整理成带标注截图的事项清单。纯客户端 + BYOK（用户自带 API Key）。

技术栈：WXT 0.21.5 + React 19 + Tailwind CSS v4 + TypeScript + Zod v4 + idb 8.0.4 + @earendil-works/pi-agent-core 1.7.0 + marked（已存在）+ DOMPurify（已存在）

当前状态：功能全部实现，803 单测 + E2E 25/25 通过。**只改 UI/UX 和工程纯净度，不改核心业务逻辑**。

---

## 3. 工作纪律

- TDD：每次行为变更先写失败测试（RED），再实现（GREEN）
- 每个完整 Phase 的改动单独 commit，提交前 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全绿
- **不修改以下文件的业务逻辑**（只改这些文件的 className/style）：
  - `src/background/workbench.ts`、`workbenchAgent.ts`、`workbenchTransport.ts`
  - `src/ai/`（除非 spec 第 9 章明确要求新增文件）
  - `src/state/`、`src/shared/`（除非 spec 第 11 章要求）
  - `src/storage/`（除非 spec 第 11 章要求清理私有域名）
- MV3 禁区（AGENTS.md §6）任何阶段都不得违反

---

## 4. 实施顺序（严格按此执行，完成一个 Phase 再进入下一个）

```
Phase 1：设计 Token 体系
  → 完整替换 src/style.css，新建 src/ui/components.css
  → 验收：Chrome DevTools 能看到 --color-brand-500、--surface、--accent 变量

Phase 2a：Segmented Control 导航 + PipelineBanner 步骤追踪器
  → 验收：4 个 Tab 显示为 Segmented Control，PipelineBanner 显示水平步进器

Phase 2b：CopilotView 多行 Composer + ToolCallCard 时间线 + Markdown 渲染
  → 验收：textarea 随内容自适应高度；Shift+Enter 换行；工具卡片显示耗时和旋转状态图标；
           AI 消息完整渲染 Markdown（加粗/代码块/表格）；代码块右上角有复制按钮

Phase 2c：汇总条 + 迷你播放器 + 事项卡片语义色条
  → 验收：整理完成后显示绿色汇总条和一键撤销；点击原话显示悬浮播放器；
           事项卡片左侧 4px 语义色条（Critical=红/Important=黄/confirmed=绿）

Phase 3：Popup 双模式入口 + 最近会话 + 录制状态条
  → 验收：标签页/桌面两种模式卡片；高级选项含最近会话；录制中显示音量可视化条

Phase 4：事项清单 ItemCard 改造
  → 验收：事项卡片显示截图缩略图；左侧语义色条（Critical=红/Important=黄）；
           卡片只保留编辑（✎）和时间戳跳转，不显示确认/拒绝按钮，不显示进度条

Phase 5：设置页 Options（侧边导航 + 模型连接页完整表单）
  → 验收：竖向侧边导航；2×3 预设卡片矩阵；探测按钮；思考深度 Segmented Control

Phase 6：交互动效统一
  → 验收：prefers-reduced-motion: reduce 下所有动效停止；focus 环在所有可聚焦元素可见

Phase 7：悬浮胶囊（Shadow DOM + 倒计时覆盖层）
  → 验收：胶囊全部使用 px 单位；3-2-1 倒计时覆盖层正常工作；静音/打点/画笔按钮可用

Phase 8：截图标注编辑器（Canvas 工具）
  → 验收：马赛克/红框/箭头/画笔四种工具可用；撤销；保存

Phase 9（工程项）：私有域名清理 + 降级兜底 + 存储自检
  → 验收：grep 构建产物 .output/ 无私有域名残留
           grep -r "JSON 没有可用内容" src/ 结果为空
           parseChecklistFallback 任何情况下不抛错

全量门禁：
  pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build
  → 803+ 单测通过；E2E 25/25；build + verify-build 通过
```

---

## 5. 需要你根据实际代码决定的一处细节

**截图编辑器文件名**：规格第 13 章提到 `ScreenshotEditorModal.tsx`，请先检查 `entrypoints/sidepanel/components/` 目录下是否已有此文件及其实际文件名，然后在现有文件基础上改造，不要新建重复文件。

---

*配套文档：`docs/superpowers/specs/redesign-spec.md`（详细规格 15 章）+ `docs/superpowers/specs/redesign-demo.html`（可视化参考）*

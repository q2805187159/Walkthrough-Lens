# Walkthrough Lens 改造设计规格文档

> 本文档是唯一的设计实现依据。所有数值、颜色、CSS 代码都是**直接使用的规格**，不是示意图。
> 当你面临任何实现选择时，以本文档描述为准，不得自行发挥。
> 配合 `redesign-demo.html` 可视化参考使用。

---

## 一、设计 Token 体系（Phase 1 必须首先建立）

### 1.1 文件位置与结构

**修改文件**：`src/style.css`（当前只有 3 行，完全替换内容）

**新建文件**：`src/ui/components.css`（新建，存放原子组件类）

在 `wxt.config.ts` 中确认 Tailwind 的 `@import` 路径正确引用这两个文件（`src/style.css` 已经是入口，在其中 `@import './ui/components.css'` 即可）。

### 1.2 完整的 `src/style.css`

将以下内容**完整替换** `src/style.css` 的全部内容：

```css
@import 'tailwindcss';
@import './ui/components.css';

/* ══════════════════════════════════════════════
   Tailwind v4 主题 Token 定义
   所有颜色使用 OKLCH（感知均匀，暗模式不偏色）
   ══════════════════════════════════════════════ */
@theme {
  /* ── 品牌色：深靛蓝 ── */
  --color-brand-50:  oklch(97.2% 0.012 268);
  --color-brand-100: oklch(93.5% 0.028 268);
  --color-brand-200: oklch(87.0% 0.058 268);
  --color-brand-300: oklch(78.0% 0.100 268);
  --color-brand-400: oklch(66.0% 0.155 268);
  --color-brand-500: oklch(54.0% 0.200 268);
  --color-brand-600: oklch(45.0% 0.195 268);
  --color-brand-700: oklch(37.0% 0.175 268);
  --color-brand-800: oklch(29.0% 0.145 268);
  --color-brand-900: oklch(21.0% 0.110 268);

  /* ── 中性色：暖调（非 slate 冷灰） ── */
  --color-ink-0:   oklch(99.5% 0.002 265);
  --color-ink-50:  oklch(97.2% 0.004 265);
  --color-ink-100: oklch(93.0% 0.006 265);
  --color-ink-200: oklch(87.5% 0.008 265);
  --color-ink-300: oklch(80.0% 0.010 265);
  --color-ink-400: oklch(67.0% 0.011 265);
  --color-ink-500: oklch(53.0% 0.012 265);
  --color-ink-600: oklch(41.0% 0.011 265);
  --color-ink-700: oklch(31.0% 0.010 265);
  --color-ink-800: oklch(21.0% 0.008 265);
  --color-ink-900: oklch(13.5% 0.006 265);
  --color-ink-950: oklch(8.5%  0.005 265);

  /* ── 语义色 ── */
  --color-success-100: oklch(94.0% 0.055 148);
  --color-success-500: oklch(59.0% 0.175 148);
  --color-success-700: oklch(43.0% 0.140 148);
  --color-warning-100: oklch(96.0% 0.058  76);
  --color-warning-500: oklch(72.0% 0.175  76);
  --color-warning-700: oklch(52.0% 0.140  76);
  --color-danger-100:  oklch(95.5% 0.062  24);
  --color-danger-500:  oklch(57.0% 0.210  24);
  --color-danger-700:  oklch(41.0% 0.165  24);

  /* ── 间距（4pt 节律，直接映射 Tailwind spacing） ── */
  --spacing-0: 0px;
  --spacing-1: 4px;
  --spacing-2: 8px;
  --spacing-3: 12px;
  --spacing-4: 16px;
  --spacing-5: 20px;
  --spacing-6: 24px;
  --spacing-8: 32px;
  --spacing-10: 40px;
  --spacing-12: 48px;
  --spacing-16: 64px;

  /* ── 字阶（固定 px，不用 rem 防止宿主页面 font-size 污染） ── */
  --font-size-label:   11px;
  --font-size-caption: 12px;
  --font-size-body:    13px;
  --font-size-ui:      14px;
  --font-size-heading: 15px;
  --font-size-title:   17px;

  /* ── 圆角（整站只用这三个值） ── */
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;

  /* ── 阴影（三级） ── */
  --shadow-sm: 0 1px 2px oklch(0% 0 0 / 0.06), 0 1px 4px oklch(0% 0 0 / 0.04);
  --shadow-md: 0 2px 8px oklch(0% 0 0 / 0.08), 0 4px 16px oklch(0% 0 0 / 0.06);
  --shadow-lg: 0 8px 24px oklch(0% 0 0 / 0.12), 0 2px 8px oklch(0% 0 0 / 0.08);
}

/* ══════════════════════════════════════════════
   语义角色变量（light mode）
   ══════════════════════════════════════════════ */
:root {
  /* 表面层级 */
  --surface:        var(--color-ink-0);
  --surface-raised: var(--color-ink-50);
  --surface-sunken: var(--color-ink-100);
  --surface-overlay: oklch(99.5% 0.002 265 / 0.95);

  /* 边框 */
  --border:        var(--color-ink-200);
  --border-subtle: var(--color-ink-100);
  --border-strong: var(--color-ink-300);

  /* 文字 */
  --text-primary:   var(--color-ink-900);
  --text-secondary: var(--color-ink-500);
  --text-muted:     var(--color-ink-400);
  --text-disabled:  var(--color-ink-300);
  --text-inverse:   var(--color-ink-0);

  /* 品牌/强调色 */
  --accent:         var(--color-brand-600);
  --accent-hover:   var(--color-brand-700);
  --accent-active:  var(--color-brand-800);
  --accent-subtle:  var(--color-brand-50);
  --accent-muted:   var(--color-brand-100);
  --accent-text:    var(--color-brand-700);

  /* 状态色 */
  --success:       var(--color-success-500);
  --success-bg:    var(--color-success-100);
  --success-text:  var(--color-success-700);
  --warning:       var(--color-warning-500);
  --warning-bg:    var(--color-warning-100);
  --warning-text:  var(--color-warning-700);
  --danger:        var(--color-danger-500);
  --danger-bg:     var(--color-danger-100);
  --danger-text:   var(--color-danger-700);

  /* focus 环颜色 */
  --focus-ring: var(--color-brand-500);
}

/* ══════════════════════════════════════════════
   语义角色变量（dark mode）
   ══════════════════════════════════════════════ */
[data-theme='dark'],
.dark {
  --surface:        var(--color-ink-950);
  --surface-raised: var(--color-ink-900);
  --surface-sunken: oklch(6.5% 0.004 265);
  --surface-overlay: oklch(8.5% 0.005 265 / 0.96);

  --border:        var(--color-ink-800);
  --border-subtle: oklch(14% 0.007 265);
  --border-strong: var(--color-ink-700);

  --text-primary:   var(--color-ink-50);
  --text-secondary: var(--color-ink-400);
  --text-muted:     var(--color-ink-500);
  --text-disabled:  var(--color-ink-700);
  --text-inverse:   var(--color-ink-950);

  --accent:         var(--color-brand-400);
  --accent-hover:   var(--color-brand-300);
  --accent-active:  var(--color-brand-200);
  --accent-subtle:  oklch(21% 0.065 268);
  --accent-muted:   oklch(26% 0.085 268);
  --accent-text:    var(--color-brand-300);

  --success:       oklch(66% 0.155 148);
  --success-bg:    oklch(18% 0.055 148);
  --success-text:  oklch(72% 0.145 148);
  --warning:       oklch(76% 0.155  76);
  --warning-bg:    oklch(20% 0.058  76);
  --warning-text:  oklch(80% 0.145  76);
  --danger:        oklch(66% 0.185  24);
  --danger-bg:     oklch(18% 0.065  24);
  --danger-text:   oklch(72% 0.175  24);

  --focus-ring: var(--color-brand-400);
}

/* ══════════════════════════════════════════════
   全局 base 样式
   ══════════════════════════════════════════════ */
*,
*::before,
*::after {
  box-sizing: border-box;
}

/* focus 环：全局可见，不隐藏 */
:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: 4px;
}
:focus:not(:focus-visible) {
  outline: none;
}

/* 动效：尊重用户系统偏好 */
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}

/* dialog 滚动锁定 */
dialog:modal {
  overscroll-behavior: contain;
}
dialog::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
}

/* ══════════════════════════════════════════════
   动效关键帧
   ══════════════════════════════════════════════ */
@keyframes blink-cursor {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0; }
}

@keyframes pulse-opacity {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0.45; }
}

@keyframes fade-in-up {
  from { opacity: 0; transform: translateY(6px); }
  to   { opacity: 1; transform: translateY(0); }
}

@keyframes fade-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}

@keyframes scale-in {
  from { opacity: 0; transform: scale(0.96); }
  to   { opacity: 1; transform: scale(1); }
}
```

### 1.3 完整的 `src/ui/components.css`

新建此文件，内容如下（原子组件 CSS 类，无 React 依赖）：

```css
/* ══════════════════════════════════════════════
   Button 组件
   ══════════════════════════════════════════════ */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: var(--radius-sm);
  font-size: var(--font-size-body);
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  border: 1px solid transparent;
  padding: 6px 12px;
  transition: background-color 150ms ease-out, color 150ms ease-out,
    border-color 150ms ease-out, box-shadow 150ms ease-out, transform 100ms ease-out;
  white-space: nowrap;
  text-decoration: none;
  user-select: none;
}
.btn:active:not(:disabled) {
  transform: scale(0.97);
}
.btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
  pointer-events: none;
}

/* Primary：品牌色实心背景，白色文字 */
.btn-primary {
  background: var(--accent);
  color: var(--text-inverse);
  border-color: transparent;
}
.btn-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  box-shadow: 0 1px 4px oklch(0% 0 0 / 0.14);
}
.btn-primary:active:not(:disabled) {
  background: var(--accent-active);
}

/* Secondary：透明背景，border，主文字色 */
.btn-secondary {
  background: transparent;
  color: var(--text-primary);
  border-color: var(--border);
}
.btn-secondary:hover:not(:disabled) {
  background: var(--surface-raised);
  border-color: var(--border-strong);
}

/* Ghost：无边框无背景，次要文字色 */
.btn-ghost {
  background: transparent;
  color: var(--text-secondary);
  border-color: transparent;
}
.btn-ghost:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--surface-raised);
}

/* Danger：危险操作 */
.btn-danger {
  background: transparent;
  color: var(--danger-text);
  border-color: var(--danger);
}
.btn-danger:hover:not(:disabled) {
  background: var(--danger-bg);
}

/* 尺寸变体 */
.btn-xs { padding: 3px 7px; font-size: var(--font-size-label); gap: 4px; }
.btn-sm { padding: 4px 9px;  font-size: var(--font-size-caption); gap: 4px; }
.btn-lg { padding: 10px 18px; font-size: var(--font-size-ui); gap: 8px; }
.btn-xl { padding: 13px 22px; font-size: var(--font-size-heading); gap: 8px; }

/* Full width */
.btn-block { width: 100%; }

/* Icon-only（正方形） */
.btn-icon { padding: 6px; }
.btn-icon.btn-sm { padding: 4px; }
.btn-icon.btn-xs { padding: 3px; }

/* ══════════════════════════════════════════════
   Badge 组件
   ══════════════════════════════════════════════ */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 999px;
  padding: 2px 7px;
  font-size: var(--font-size-label);
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}
.badge-neutral { background: var(--surface-sunken); color: var(--text-secondary); border: 1px solid var(--border); }
.badge-brand   { background: var(--accent-subtle);  color: var(--accent-text); }
.badge-success { background: var(--success-bg);     color: var(--success-text); }
.badge-warning { background: var(--warning-bg);     color: var(--warning-text); }
.badge-danger  { background: var(--danger-bg);      color: var(--danger-text); }

/* Running badge：脉冲动效 */
.badge-running {
  background: var(--accent-subtle);
  color: var(--accent-text);
  animation: pulse-opacity 1.8s ease-in-out infinite;
}

/* ══════════════════════════════════════════════
   Card 组件
   ══════════════════════════════════════════════ */
.card {
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
}
.card-body { padding: 12px 14px; }
.card-sm .card-body { padding: 8px 10px; }
.card-hover {
  transition: box-shadow 150ms ease-out, border-color 150ms ease-out;
}
.card-hover:hover {
  box-shadow: var(--shadow-md);
  border-color: var(--border-strong);
}

/* ══════════════════════════════════════════════
   Input / Textarea 组件
   ══════════════════════════════════════════════ */
.input {
  display: block;
  width: 100%;
  padding: 7px 10px;
  font-size: var(--font-size-body);
  line-height: 1.5;
  color: var(--text-primary);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  transition: border-color 150ms ease-out, box-shadow 150ms ease-out;
}
.input::placeholder {
  color: var(--text-muted);
}
.input:hover:not(:disabled) {
  border-color: var(--border-strong);
}
.input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px oklch(54% 0.20 268 / 0.15);
  outline: none;
}
.input:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  background: var(--surface-sunken);
}
.input-sm {
  padding: 4px 8px;
  font-size: var(--font-size-caption);
}

/* Label */
.field-label {
  display: block;
  font-size: var(--font-size-caption);
  font-weight: 500;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

/* ══════════════════════════════════════════════
   流式光标
   ══════════════════════════════════════════════ */
.stream-cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  background: var(--accent);
  border-radius: 1px;
  margin-left: 2px;
  vertical-align: middle;
  animation: blink-cursor 1s step-end infinite;
}

/* ══════════════════════════════════════════════
   Tab Bar 组件（工作台导航）
   ══════════════════════════════════════════════ */
.tab-bar {
  display: flex;
  gap: 0;
  border-bottom: 1px solid var(--border);
  padding: 0 4px;
}
.tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 8px 10px;
  font-size: var(--font-size-body);
  font-weight: 450;
  color: var(--text-muted);
  border: none;
  background: transparent;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  cursor: pointer;
  transition: color 150ms ease-out, border-color 150ms ease-out;
  white-space: nowrap;
}
.tab:hover:not([aria-selected='true']) {
  color: var(--text-secondary);
}
.tab[aria-selected='true'] {
  color: var(--accent-text);
  border-bottom-color: var(--accent);
  font-weight: 500;
}

/* ══════════════════════════════════════════════
   工具卡片（Tool Call Card）
   ══════════════════════════════════════════════ */
.tool-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  font-size: var(--font-size-label);
  animation: fade-in-up 120ms ease-out;
}
.tool-card-running {
  border-color: oklch(78% 0.11 268 / 0.45);
  background: var(--accent-subtle);
  animation: fade-in-up 120ms ease-out, pulse-opacity 2s ease-in-out infinite;
  animation-delay: 0s, 0.5s;
}
.tool-card-done {
  border-color: oklch(80% 0.10 148 / 0.4);
  background: oklch(97% 0.025 148);
}
[data-theme='dark'] .tool-card-done,
.dark .tool-card-done {
  border-color: oklch(43% 0.09 148 / 0.5);
  background: oklch(18% 0.04 148);
}
.tool-card-error {
  border-color: oklch(78% 0.15 24 / 0.4);
  background: var(--danger-bg);
}
.tool-icon {
  flex-shrink: 0;
  line-height: 1.6;
  font-style: normal;
  width: 14px;
  text-align: center;
}
.tool-name {
  font-weight: 600;
  color: var(--text-primary);
  font-size: var(--font-size-label);
}
.tool-desc {
  color: var(--text-secondary);
  margin-top: 1px;
  font-size: var(--font-size-label);
  word-break: break-all;
}
.tool-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  flex-shrink: 0;
}
.tool-time {
  font-size: 10px;
  color: var(--text-muted);
}
.tool-thumb {
  width: 52px;
  height: 38px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--border);
  flex-shrink: 0;
  cursor: zoom-in;
}
```

---

## 二、Popup 录制入口（Phase 3）

### 2.1 文件说明

**主文件**：`entrypoints/popup/App.tsx`（PopupApp 组件）
**配套文件**：`entrypoints/popup/RecordingSetup.tsx`（麦克风/模板选择）
**尺寸**：popup 固定宽度 320px，高度自适应 240px - 420px

### 2.2 整体布局

popup 页面从上到下分为三个区域：

```
┌──────────────────────────────────────┐  ← 整体 padding: 12px
│ [◉ 图标 16px]  Walkthrough Lens      │  ← header 区，高度 36px
│                              [⚙ 图标]│    字号 font-size-heading，font-weight 600
├──────────────────────────────────────┤
│                                      │
│       [主操作区：录制按钮/状态条]    │  ← 中间主区域，padding 0 4px
│                                      │
├──────────────────────────────────────┤
│ ▸ 高级选项                           │  ← details 折叠区，默认关闭
│   麦克风 / 模板 / 录制目标           │
└──────────────────────────────────────┘
```

**背景色**：`var(--surface)`
**整体 padding**：`12px`

### 2.3 Header 区（始终显示）

```tsx
<header style={{
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  marginBottom: '10px',
}}>
  <Aperture size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} aria-hidden />
  <span style={{
    fontSize: 'var(--font-size-heading)',
    fontWeight: 600,
    color: 'var(--text-primary)',
    flex: 1,
  }}>
    Walkthrough Lens
  </span>
  <button
    className="btn btn-ghost btn-icon btn-xs"
    onClick={() => chrome.runtime.openOptionsPage()}
    title="设置"
    aria-label="打开设置页"
  >
    <Settings size={14} />
  </button>
</header>
```

### 2.4 主操作区——空闲状态（state = 'idle'）

**大录制按钮**：
```tsx
<button
  className="btn btn-primary btn-block"
  style={{
    height: '48px',
    fontSize: 'var(--font-size-heading)',
    fontWeight: 600,
    gap: '8px',
    borderRadius: 'var(--radius-md)',
    marginBottom: '8px',
  }}
  disabled={!micGranted || busy}
  onClick={onStartRecording}
>
  <Circle size={16} fill="currentColor" aria-hidden />
  开始录制
</button>
```

**倒计时 badge**（在按钮下方，仅当 countdownEnabled 为 true 时显示）：
```tsx
{countdownEnabled && (
  <p style={{ fontSize: 'var(--font-size-label)', color: 'var(--text-muted)', textAlign: 'center' }}>
    将在 3 秒后开始
  </p>
)}
```

**倒计时进行中**（countdown 不为 null 时替换上面的按钮区）：
```tsx
<div style={{
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '8px',
  padding: '12px 0',
}}>
  <span style={{
    fontSize: '32px',
    fontWeight: 700,
    color: 'var(--accent)',
    fontVariantNumeric: 'tabular-nums',
  }}>
    {countdown}
  </span>
  <button className="btn btn-ghost btn-sm" onClick={onCancelCountdown}>
    取消
  </button>
</div>
```

### 2.5 主操作区——录制中（state = 'recording'）

**整个主区域替换为录制状态条**：

```tsx
<div style={{
  background: 'oklch(97% 0.012 24)',
  border: '1px solid oklch(88% 0.08 24)',
  borderRadius: 'var(--radius-md)',
  padding: '10px 12px',
  marginBottom: '8px',
}}>
  {/* 顶行：红点 + 计时 + RMS 条 */}
  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
    {/* 红色录制指示点，1秒闪烁 */}
    <span style={{
      width: '8px', height: '8px',
      borderRadius: '50%',
      background: '#e53e3e',
      flexShrink: 0,
      animation: 'pulse-opacity 1s ease-in-out infinite',
    }} aria-hidden />
    {/* 计时器 */}
    <span style={{
      fontVariantNumeric: 'tabular-nums',
      fontSize: 'var(--font-size-heading)',
      fontWeight: 600,
      color: 'oklch(41% 0.165 24)',
      flex: 1,
    }}>
      {formatElapsedMs(elapsedMs)}
    </span>
    {/* 麦克风音量 RMS 可视化：5 条竖线 */}
    <MicLevelBars level={micLevel} />
  </div>

  {/* 操作按钮行 */}
  <div style={{ display: 'flex', gap: '6px' }}>
    <button
      className="btn btn-secondary btn-sm"
      style={{ flex: 1 }}
      onClick={onPause}
    >
      <Pause size={12} /> 暂停
    </button>
    <button
      className="btn btn-danger btn-sm"
      style={{ flex: 1 }}
      onClick={onStop}
    >
      <Square size={12} /> 停止
    </button>
  </div>
</div>
```

**MicLevelBars 组件**（内联在 App.tsx 或单独文件均可）：
```tsx
function MicLevelBars({ level }: { level: number }) {
  // level: 0-1 的 RMS 值
  const bars = 5;
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '16px' }}>
      {Array.from({ length: bars }, (_, i) => {
        const threshold = (i + 1) / bars;
        const active = level >= threshold * 0.8;
        return (
          <div
            key={i}
            style={{
              width: '3px',
              height: `${(i + 1) * 3 + 3}px`,
              borderRadius: '2px',
              background: active ? 'oklch(41% 0.165 24)' : 'oklch(80% 0.05 24)',
              transition: 'background 80ms ease',
            }}
          />
        );
      })}
    </div>
  );
}
```

### 2.6 主操作区——已暂停（state = 'paused'）

```tsx
<div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
  <button className="btn btn-primary" style={{ flex: 1 }} onClick={onResume}>
    <Play size={14} /> 继续录制
  </button>
  <button className="btn btn-danger btn-sm" onClick={onStop}>
    <Square size={12} />
  </button>
</div>
<p style={{ fontSize: 'var(--font-size-caption)', color: 'var(--text-muted)', textAlign: 'center' }}>
  已暂停 · {formatElapsedMs(elapsedMs)}
</p>
```

### 2.7 主操作区——处理完成（state = 'ready'）

```tsx
<div style={{
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '8px',
  background: 'var(--success-bg)',
  border: '1px solid oklch(80% 0.10 148 / 0.4)',
  borderRadius: 'var(--radius-md)',
  marginBottom: '8px',
}}>
  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
    <CheckCircle2 size={16} style={{ color: 'var(--success)', flexShrink: 0 }} />
    <span style={{ fontSize: 'var(--font-size-body)', fontWeight: 500, color: 'var(--success-text)' }}>
      录制已完成
    </span>
  </div>
  <button className="btn btn-primary btn-block btn-sm" onClick={onOpenSidePanel}>
    <PanelRight size={13} /> 在工作台中整理
  </button>
</div>
```

### 2.8 高级选项（`<details>` 折叠区）

默认 `open={false}`，点击展开：

```tsx
<details style={{ marginTop: '8px' }}>
  <summary style={{
    fontSize: 'var(--font-size-caption)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    userSelect: 'none',
    listStyle: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '4px 0',
  }}>
    <ChevronRight size={12} style={{ transition: 'transform 150ms' }} />
    高级选项
  </summary>

  <div style={{ paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
    {/* 麦克风选择 */}
    <div>
      <label className="field-label">麦克风</label>
      <select className="input input-sm">
        {micDevices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
      </select>
    </div>

    {/* 输出模板 */}
    <div>
      <label className="field-label">整理模板</label>
      <select className="input input-sm">
        {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </div>

    {/* 完成后选项 */}
    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
      <input type="checkbox" checked={finishOpensPanel} onChange={e => setFinishOpensPanel(e.target.checked)} />
      <span style={{ fontSize: 'var(--font-size-caption)', color: 'var(--text-secondary)' }}>
        完成后自动打开工作台
      </span>
    </label>
  </div>
</details>
```

### 2.9 错误/警告状态

页面底部（非 modal，inline 显示）：

```tsx
{pageNotice && (
  <p style={{
    marginTop: '8px',
    padding: '6px 8px',
    background: 'var(--warning-bg)',
    border: '1px solid var(--warning)',
    borderRadius: 'var(--radius-sm)',
    fontSize: 'var(--font-size-label)',
    color: 'var(--warning-text)',
  }}>
    {pageNotice}
  </p>
)}
```

---

## 三、Sidepanel 工作台（Phase 2 — 最重要）

### 3.1 整体布局

工作台 (`entrypoints/sidepanel/Workbench.tsx`) 是整个侧边栏，高度 100vh，分为：

```
┌──────────────────────────────────────┐  ← 高度 100%，display:flex, flex-direction:column
│ [WorkbenchHeader：标题 + tab 导航]   │  ← flex-shrink: 0，高度 auto
├──────────────────────────────────────┤
│ [PipelineBanner：素材就绪/整理进度]  │  ← flex-shrink: 0，仅在需要时显示
├──────────────────────────────────────┤
│                                      │
│      [主内容区：当前 Tab 内容]       │  ← flex: 1, min-height: 0, overflow: hidden
│                                      │
└──────────────────────────────────────┘
```

**背景色**：`var(--surface)`
**整体 padding**：`0`（内部组件自带 padding）

### 3.2 WorkbenchHeader 组件

**文件**：`entrypoints/sidepanel/components/WorkbenchHeader.tsx`（已存在，改造）

```
┌──────────────────────────────────────┐
│ ← [会话标题，可点击重命名]           │  ← 高度 44px
│                        [↓] [⚙]      │
├──────────────────────────────────────┤
│ 对话 │ 文档 │ 时间轴                  │  ← tab bar，高度 40px（三个 Tab，不设清单 Tab）
└──────────────────────────────────────┘
```

**标题栏（上半部分）**：

```tsx
<div style={{
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '0 12px',
  height: '44px',
  borderBottom: '1px solid var(--border-subtle)',
}}>
  {/* 返回按钮 */}
  <button
    className="btn btn-ghost btn-icon btn-sm"
    onClick={onBack}
    aria-label="返回会话列表"
  >
    <ArrowLeft size={15} />
  </button>

  {/* 会话标题 —— 点击进入内联编辑模式 */}
  <button
    style={{
      flex: 1,
      textAlign: 'left',
      fontSize: 'var(--font-size-heading)',
      fontWeight: 600,
      color: 'var(--text-primary)',
      background: 'transparent',
      border: 'none',
      cursor: 'pointer',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      padding: '2px 4px',
      borderRadius: 'var(--radius-sm)',
      transition: 'background 150ms',
    }}
    onClick={onRenameClick}
    title="点击重命名"
  >
    {title || '未命名会话'}
  </button>

  {/* 操作按钮组 */}
  <div style={{ display: 'flex', gap: '2px' }}>
    <button className="btn btn-ghost btn-icon btn-sm" title="导出" aria-label="导出">
      <Download size={14} />
    </button>
    <button className="btn btn-ghost btn-icon btn-sm" title="设置" aria-label="打开设置"
      onClick={() => chrome.runtime.openOptionsPage()}>
      <Settings size={14} />
    </button>
  </div>
</div>
```

**Tab 导航（下半部分）**：

**原则**：只有三个 Tab——「对话」「文档」「时间轴」。不设「事项清单」Tab，整理结果事项内嵌在「对话」Tab 末尾的汇总条下方，用户无需切换视图即可看到所有事项。

```tsx
<nav className="tab-bar" role="tablist" aria-label="工作台视图">
  <button
    role="tab"
    className="tab"
    aria-selected={tab === 'chat'}
    onClick={() => setTab('chat')}
  >
    <Bot size={13} aria-hidden />
    对话
  </button>
  <button
    role="tab"
    className="tab"
    aria-selected={tab === 'document'}
    onClick={() => setTab('document')}
  >
    <FileText size={13} aria-hidden />
    文档
  </button>
  <button
    role="tab"
    className="tab"
    aria-selected={tab === 'timeline'}
    onClick={() => setTab('timeline')}
  >
    <Clock size={13} aria-hidden />
    时间轴
  </button>
</nav>
```

**Tab 内容区的切换动效**（包裹 tab panel 的容器）：

```tsx
<div
  key={tab}  // key 变化触发重新挂载，从而触发 CSS 动画
  role="tabpanel"
  style={{
    flex: 1,
    minHeight: 0,
    overflow: 'hidden',
    animation: 'fade-in 150ms ease-out',
  }}
>
  {/* 当前 tab 的内容 */}
</div>
```

### 3.3 PipelineBanner 组件完整改造

**文件**：`entrypoints/sidepanel/components/PipelineBanner.tsx`

#### 3.3.1 紧凑模式（整理前 / 完成后，compact=true 且 !busy）

```
┌────────────────────────────────────────────────────────────────┐
│ ✓ 语音转写 · 关键帧 6 张 · 探针线索 4 条       [一键整理会话] │
└────────────────────────────────────────────────────────────────┘
```

实现：
```tsx
<section
  style={{
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 12px',
    background: 'var(--accent-subtle)',
    borderBottom: '1px solid var(--border-subtle)',
    flexShrink: 0,
  }}
  aria-label="素材准备状态"
>
  <p
    role="status"
    style={{
      flex: 1,
      fontSize: 'var(--font-size-caption)',
      color: 'var(--accent-text)',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      minWidth: 0,
    }}
  >
    {materialSummary ?? summary}
  </p>
  <button
    className="btn btn-primary btn-sm"
    disabled={!ready}
    onClick={onStart}
    style={{ flexShrink: 0 }}
  >
    一键整理会话
  </button>
</section>
```

#### 3.3.2 整理进行中（busy=true）

整体展开为全宽进度面板：

```
┌────────────────────────────────────────────────────────────────┐
│                                                                │
│  ①语音转写──②关键帧──③探针──④AI整理                          │
│      ✓          ✓       ► 进行中                              │
│                                                                │
│  多模态 AI 流式拆解中…                              [停止生成] │
└────────────────────────────────────────────────────────────────┘
```

实现：

```tsx
<section
  style={{
    padding: '10px 12px',
    background: 'var(--surface-raised)',
    borderBottom: '1px solid var(--border)',
    flexShrink: 0,
  }}
  aria-label="整理进度"
>
  {/* 步骤追踪器 */}
  <div
    style={{ display: 'flex', alignItems: 'center', marginBottom: '8px' }}
    aria-label="四步整理进度"
  >
    {stages.map(([id, label], index) => {
      const isDone = complete || index < stageIndex;
      const isActive = busy && index === stageIndex;
      const isUpcoming = !isDone && !isActive;
      return (
        <React.Fragment key={id}>
          {/* 步骤节点 */}
          <div
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}
            aria-current={isActive ? 'step' : undefined}
          >
            {/* 节点圆圈 */}
            <div style={{
              width: '20px',
              height: '20px',
              borderRadius: '50%',
              border: `2px solid ${
                isDone ? 'var(--success)' :
                isActive ? 'var(--accent)' :
                'var(--border)'
              }`,
              background: isDone ? 'var(--success)' :
                isActive ? 'var(--accent-subtle)' :
                'var(--surface)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '10px',
              color: isDone ? '#fff' :
                isActive ? 'var(--accent)' :
                'var(--text-muted)',
              fontWeight: 600,
              marginBottom: '4px',
              flexShrink: 0,
              ...(isActive ? { animation: 'pulse-opacity 1.5s ease-in-out infinite' } : {}),
            }}>
              {isDone ? '✓' : index + 1}
            </div>
            {/* 步骤文字 */}
            <span style={{
              fontSize: '10px',
              color: isDone ? 'var(--success-text)' :
                isActive ? 'var(--accent-text)' :
                'var(--text-muted)',
              fontWeight: isActive ? 600 : 400,
              textAlign: 'center',
              lineHeight: 1.3,
            }}>
              {label}
            </span>
          </div>

          {/* 连接线（最后一个节点后不加） */}
          {index < stages.length - 1 && (
            <div style={{
              height: '2px',
              flex: 0.8,
              marginBottom: '16px',
              background: isDone ? 'var(--success)' : 'var(--border)',
              transition: 'background 300ms ease',
            }} />
          )}
        </React.Fragment>
      );
    })}
  </div>

  {/* 当前步骤消息 + 停止按钮 */}
  {(message || busy) && (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <p
        role="status"
        style={{
          flex: 1,
          fontSize: 'var(--font-size-label)',
          color: 'var(--text-secondary)',
        }}
      >
        {message}
      </p>
      {busy && (
        <button className="btn btn-ghost btn-xs" onClick={onStop}>
          <Square size={10} /> 停止生成
        </button>
      )}
    </div>
  )}
</section>
```

### 3.4 CopilotView / AI 对话流重构

**文件**：`entrypoints/sidepanel/components/CopilotView.tsx`

#### 3.4.1 整体布局

```tsx
<div style={{
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  gap: 0,
  padding: '0 12px 12px',
}}>
  {/* 快捷意图按钮（无历史时显示） */}
  {!busy && messages.length === 0 && legacy.length === 0 && (
    <div style={{
      display: 'flex',
      flexWrap: 'wrap',
      gap: '6px',
      paddingTop: '10px',
      paddingBottom: '8px',
    }}>
      {intents.map((intent) => (
        <button
          key={intent}
          className="btn btn-secondary btn-xs"
          onClick={() => onChange(intent)}
        >
          {intent}
        </button>
      ))}
    </div>
  )}

  {/* 对话流区域 */}
  <AgentTranscript ... />

  {/* 插话提示（临时出现 2.5s） */}
  {steerNote && (
    <p role="status" style={{
      fontSize: 'var(--font-size-label)',
      color: 'var(--accent-text)',
      padding: '4px 0',
      animation: 'fade-in 200ms ease-out',
    }}>
      {steerNote}
    </p>
  )}

  {/* 输入区 */}
  <form style={{ display: 'flex', gap: '6px', paddingTop: '8px' }} onSubmit={submit}>
    <input
      className="input"
      style={{ flex: 1 }}
      placeholder={busy ? '运行中可输入补充要求，回车插话纠偏' : '输入整理要求…'}
      value={value}
      onChange={e => onChange(e.target.value)}
      aria-label={busy ? '运行中插话纠偏' : '整理指令'}
    />
    {busy ? (
      <button className="btn btn-primary btn-sm" type="submit" disabled={!value.trim()}>
        <CornerDownLeft size={13} /> 插话
      </button>
    ) : (
      <button className="btn btn-primary btn-sm" type="submit" disabled={!value.trim()}>
        <Send size={13} />
      </button>
    )}
  </form>

  {/* 操作行（停止/撤销） */}
  <div style={{ display: 'flex', gap: '8px', paddingTop: '6px' }}>
    {busy && (
      <button className="btn btn-ghost btn-xs" onClick={onStop}>
        <Square size={11} /> 停止生成
      </button>
    )}
    {onUndo && (
      <button className="btn btn-ghost btn-xs" disabled={busy} onClick={onUndo}>
        <Undo2 size={11} /> 撤销本轮修改
      </button>
    )}
  </div>
</div>
```

### 3.5 AgentTranscript 组件重构

**文件**：`entrypoints/sidepanel/components/AgentTranscript.tsx`

#### 3.5.1 滚动容器

```tsx
<div
  ref={thread}
  style={{
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    paddingTop: '8px',
    paddingBottom: '4px',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--border) transparent',
  }}
  aria-label="整理对话"
  onScroll={...}
>
```

#### 3.5.2 空状态

```tsx
{entries.length === 0 && (
  <p style={{
    fontSize: 'var(--font-size-body)',
    color: 'var(--text-muted)',
    textAlign: 'center',
    padding: '24px 16px',
    lineHeight: 1.6,
  }}>
    点击「一键整理会话」，或在下方输入整理要求
  </p>
)}
```

#### 3.5.3 用户消息气泡（右对齐）

```tsx
<div style={{ display: 'flex', justifyContent: 'flex-end' }}>
  <div style={{
    maxWidth: '82%',
    background: 'var(--accent)',
    color: '#fff',
    borderRadius: '10px 10px 2px 10px',
    padding: '8px 12px',
    fontSize: 'var(--font-size-body)',
    lineHeight: 1.5,
    wordBreak: 'break-word',
    whiteSpace: 'pre-wrap',
    animation: 'fade-in-up 120ms ease-out',
  }}>
    {entry.text}
  </div>
</div>
```

#### 3.5.4 思考过程（折叠 chip）

```tsx
<details style={{
  marginRight: '20%',
  animation: 'fade-in 120ms ease-out',
}}>
  <summary style={{
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontSize: 'var(--font-size-label)',
    color: 'var(--text-muted)',
    fontStyle: 'italic',
    cursor: 'pointer',
    userSelect: 'none',
    listStyle: 'none',
    padding: '3px 8px',
    background: 'var(--surface-sunken)',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-subtle)',
  }}>
    <span aria-hidden>◈</span>
    思考过程
    <ChevronDown size={11} style={{ opacity: 0.6 }} aria-hidden />
  </summary>
  <div style={{
    marginTop: '4px',
    padding: '8px 10px',
    background: 'var(--surface-sunken)',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-subtle)',
    maxHeight: '160px',
    overflowY: 'auto',
  }}>
    <p style={{
      fontSize: 'var(--font-size-label)',
      color: 'var(--text-secondary)',
      whiteSpace: 'pre-wrap',
      lineHeight: 1.5,
    }}>
      {entry.text}
    </p>
  </div>
</details>
```

#### 3.5.5 AI 消息气泡（左对齐）

**普通 AI 消息**（整理完成后的历史）：
```tsx
<div style={{ marginRight: '20%' }}>
  <div style={{
    background: 'var(--surface-raised)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '2px 10px 10px 10px',
    padding: '8px 12px',
    fontSize: 'var(--font-size-body)',
    color: 'var(--text-primary)',
    lineHeight: 1.6,
    wordBreak: 'break-word',
    whiteSpace: 'pre-wrap',
    animation: 'fade-in-up 120ms ease-out',
  }}>
    {entry.text}
  </div>
</div>
```

**流式生成中的 AI 消息**（`entry.live === true`）：
与普通 AI 消息相同，但末尾添加光标：
```tsx
{entry.text}
<span className="stream-cursor" aria-hidden />
```
并添加 `aria-live="polite"` 和 `aria-label="模型生成内容"` 到外层 div。

#### 3.5.6 整理完成摘要条（新增，在 agentTranscriptModel.ts 中添加 'summary' 类型）

在 `buildTranscriptModel` 函数中，当检测到 `stopReason === 'stop'` 时，在条目末尾插入一个 summary 类型的条目。

UI 渲染：
```tsx
{entry.kind === 'summary' && (
  <div style={{
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 12px',
    background: 'var(--success-bg)',
    border: '1px solid oklch(80% 0.10 148 / 0.4)',
    borderRadius: 'var(--radius-md)',
    animation: 'fade-in-up 180ms ease-out',
  }}>
    <CheckCircle2 size={14} style={{ color: 'var(--success)', flexShrink: 0 }} aria-hidden />
    <p style={{
      flex: 1,
      fontSize: 'var(--font-size-caption)',
      color: 'var(--success-text)',
    }}>
      {entry.text /* 例如："整理完成 · 创建 7 条事项 · 3 轮工具调用" */}
    </p>
    <button
      className="btn btn-ghost btn-xs"
      style={{ color: 'var(--success-text)' }}
      onClick={entry.onViewChecklist}
    >
      查看清单 →
    </button>
  </div>
)}
```

### 3.6 ToolCallCard 组件完整改造

**文件**：`entrypoints/sidepanel/components/ToolCallCard.tsx`

```tsx
export function ToolCallCard({ tool }: { tool: ToolEntry }) {
  const running = tool.pending;
  const text = toolCardText(tool.name, tool.args ?? {}, running, tool.error);
  const dataUrl = tool.image ? `data:${tool.image.mimeType};base64,${tool.image.data}` : undefined;

  const cardClass = running ? 'tool-card tool-card-running'
    : tool.error ? 'tool-card tool-card-error'
    : 'tool-card tool-card-done';

  const icon = running ? '◌' : tool.error ? '✕' : '✓';
  const iconColor = running ? 'var(--accent)' : tool.error ? 'var(--danger)' : 'var(--success)';

  return (
    <div
      role="listitem"
      className={cardClass}
      aria-label={tool.label}
      aria-busy={running}
    >
      {/* 状态图标 */}
      <span
        className="tool-icon"
        style={{ color: iconColor }}
        aria-hidden
      >
        {icon}
      </span>

      {/* 内容区 */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
          <span className="tool-name">{tool.name}</span>
          <span className="badge badge-running" style={{ display: running ? 'inline-flex' : 'none' }}>
            进行中
          </span>
          <span className="badge badge-success" style={{ display: !running && !tool.error ? 'inline-flex' : 'none' }}>
            完成
          </span>
          <span className="badge badge-danger" style={{ display: tool.error ? 'inline-flex' : 'none' }}>
            失败
          </span>
        </div>
        <p className="tool-desc">{text}</p>
      </div>

      {/* 右侧：缩略图 + 时间 */}
      <div className="tool-meta">
        {dataUrl && (
          <img
            src={dataUrl}
            alt="抽帧截图"
            className="tool-thumb"
            onClick={() => window.open(dataUrl, '_blank')}
          />
        )}
        {tool.timestampMs !== undefined && (
          <span className="tool-time">{Math.floor(tool.timestampMs / 1000)}s</span>
        )}
      </div>
    </div>
  );
}
```

---

## 四、事项呈现（Phase 4）

**核心原则**：不设独立的「事项清单」Tab。整理完成后，事项列表直接内嵌在「对话」Tab 末尾的汇总条下方，用户无需切换视图即可看到所有事项，整理结果直接可用。

### 4.1 汇总条 + 内嵌事项列表

整理完成时（`stopReason === 'stop'`），在对话流末尾渲染：

```tsx
{/* 1. 绿色汇总条 */}
<div style={{
  display: 'flex', alignItems: 'center', gap: '8px',
  padding: '10px 12px',
  background: 'var(--success-bg)',
  border: '1px solid oklch(80% .10 148 / .4)',
  borderRadius: 'var(--radius-md)',
  animation: 'fade-in-up 180ms ease-out',
}}>
  <CheckCircle2 size={14} style={{ color: 'var(--success)', flexShrink: 0 }} />
  <p style={{ flex: 1, fontSize: 'var(--font-size-caption)', color: 'var(--success-text)', fontWeight: 500 }}>
    整理完成 · 新增 {itemCount} 条事项 · 文档 v1
  </p>
  {canUndo && (
    <button className="btn btn-xs btn-secondary" onClick={onUndo}>撤销</button>
  )}
</div>

{/* 2. 内嵌事项卡片列表（紧跟汇总条下方） */}
{items.map((item, idx) => (
  <ItemCard key={item.id} item={item} onSeek={...} onEdit={...} />
))}
```

### 4.2 ItemCard 组件

**文件**：`entrypoints/sidepanel/components/ItemCard.tsx`

**布局**（去掉所有确认/拒绝交互，只保留内联编辑和时间戳）：

```
┌─────────────────────────────────────────────────────────────────┐
│ [色条] [截图 52×38px]  标题（font-size-heading, weight 500）    │
│                        [Critical badge] [src/file.tsx:84]       │
│                                              ⏱ 00:34  [✎编辑]  │
└─────────────────────────────────────────────────────────────────┘
```

**颜色规则**：
- 左侧 4px 语义色条：Critical = `var(--danger)`，Important = `var(--warning)`，Minor = `var(--text-muted)`
- 不根据「是否已确认」改变颜色——事项没有确认状态

**只允许的操作**：
- ✎ 编辑标题（内联 input，Enter 保存，Escape 取消）
- ⏱ 时间戳按钮（点击触发录像跳转或迷你播放器）
- 源码路径（点击复制到剪贴板）

**严禁出现的 UI**：
- 不要有 ✓（确认）按钮
- 不要有 ✕（拒绝/删除）按钮
- 不要有进度条或「已确认 N/total」计数

```tsx
function ItemCard({ item, onSeek, onEdit }) {
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(item.title);

  const barColor = item.severity === 'Critical' ? 'var(--danger)'
    : item.severity === 'Important' ? 'var(--warning)'
    : 'var(--text-muted)';

  const badgeClass = item.severity === 'Critical' ? 'badge-danger'
    : item.severity === 'Important' ? 'badge-warning'
    : 'badge-neutral';

  const thumbnailUrl = item.screenshots?.[0]; // useScreenshotUrl hook 提供

  return (
    <div
      style={{
        position: 'relative',
        padding: '12px 14px 12px 18px',
        background: 'var(--surface-raised)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: 'var(--shadow-sm)',
        transition: 'box-shadow 150ms, border-color 150ms',
      }}
    >
      {/* 语义色条 */}
      <span style={{
        position: 'absolute', left: 0, top: 0, bottom: 0, width: '4px',
        borderRadius: 'var(--radius-md) 0 0 var(--radius-md)',
        background: barColor,
      }} />

      <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
        {/* 缩略图 */}
        {thumbnailUrl && (
          <img src={thumbnailUrl} alt="" style={{
            width: '52px', height: '38px', objectFit: 'cover',
            borderRadius: '4px', border: '1px solid var(--border)',
            flexShrink: 0, cursor: 'zoom-in',
          }} onClick={onSeek} />
        )}

        {/* 主内容 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {isEditing ? (
            <input className="input" value={editTitle} autoFocus
              onChange={e => setEditTitle(e.target.value)}
              onBlur={() => { onEdit(editTitle); setIsEditing(false); }}
              onKeyDown={e => {
                if (e.key === 'Enter') { onEdit(editTitle); setIsEditing(false); }
                if (e.key === 'Escape') { setEditTitle(item.title); setIsEditing(false); }
              }}
              style={{ marginBottom: '4px' }}
            />
          ) : (
            <p style={{
              fontSize: 'var(--font-size-heading)', fontWeight: 500,
              color: 'var(--text-primary)', lineHeight: 1.4, marginBottom: '5px',
            }}>
              {item.title}
            </p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
            <span className={`badge ${badgeClass}`}>{item.severity}</span>
            {item.sourceQuote?.file && (
              <code style={{
                fontSize: 'var(--font-size-label)', color: 'var(--text-secondary)',
                background: 'var(--surface-sunken)', padding: '1px 5px',
                borderRadius: '4px', cursor: 'pointer', fontFamily: 'monospace',
              }}
                onClick={() => navigator.clipboard.writeText(
                  `${item.sourceQuote.file}:${item.sourceQuote.line ?? ''}`
                )}
              >
                {item.sourceQuote.file}:{item.sourceQuote.line}
              </code>
            )}
            {item.confidence !== undefined && item.confidence < 0.75 && (
              <span style={{
                fontSize: 'var(--font-size-label)', color: 'var(--warning-text)', fontWeight: 600,
              }}>
                {Math.round(item.confidence * 100)}% 置信
              </span>
            )}
          </div>
        </div>

        {/* 右侧操作 */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px', flexShrink: 0 }}>
          {item.sourceQuote?.startMs !== undefined && (
            <button style={{
              fontSize: 'var(--font-size-label)', color: 'var(--text-muted)',
              background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit',
            }} onClick={onSeek}>
              ⏱ {formatMs(item.sourceQuote.startMs)}
            </button>
          )}
          <button className="btn btn-ghost btn-icon btn-xs"
            title="编辑标题" onClick={() => setIsEditing(true)}>
            <Pencil size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}
```

---

## 五、设置页 Options（Phase 5）

### 5.1 整体布局

**文件**：`entrypoints/options/App.tsx`

**从顶部 tab 改为左侧竖向导航**：

```
┌────────────────────────────────────────────────────────────────┐
│ [◉ 图标 24px]  Walkthrough Lens 设置          v0.1.0          │  ← header，高度 56px，border-bottom
├────────────┬───────────────────────────────────────────────────┤
│            │                                                   │
│ ● 模型连接 │                                                   │
│   转写设置 │          当前 Tab 的内容                          │  ← 侧边导航宽 160px
│   隐私录制 │                                                   │
│   输出模板 │                                                   │
│            │                                                   │
└────────────┴───────────────────────────────────────────────────┘
```

实现结构：

```tsx
<div style={{
  minHeight: '100dvh',
  background: 'var(--surface)',
  color: 'var(--text-primary)',
}}>
  {/* Header */}
  <header style={{
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '0 24px',
    height: '56px',
    borderBottom: '1px solid var(--border)',
    background: 'var(--surface-raised)',
  }}>
    <Aperture size={22} style={{ color: 'var(--accent)' }} aria-hidden />
    <span style={{
      fontSize: 'var(--font-size-title)',
      fontWeight: 600,
      color: 'var(--text-primary)',
      flex: 1,
    }}>
      Walkthrough Lens 设置
    </span>
    <span style={{
      fontSize: 'var(--font-size-label)',
      color: 'var(--text-muted)',
    }}>
      v0.1.0
    </span>
  </header>

  {/* Body */}
  <div style={{ display: 'flex', minHeight: 'calc(100dvh - 56px)' }}>
    {/* 侧边导航 */}
    <nav style={{
      width: '160px',
      flexShrink: 0,
      borderRight: '1px solid var(--border)',
      padding: '12px 8px',
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
    }}>
      {navItems.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          onClick={() => setActiveTab(id)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 10px',
            borderRadius: 'var(--radius-sm)',
            border: 'none',
            background: activeTab === id ? 'var(--accent-subtle)' : 'transparent',
            color: activeTab === id ? 'var(--accent-text)' : 'var(--text-secondary)',
            fontWeight: activeTab === id ? 500 : 400,
            fontSize: 'var(--font-size-body)',
            cursor: 'pointer',
            textAlign: 'left',
            transition: 'background 150ms, color 150ms',
          }}
        >
          <Icon size={14} aria-hidden />
          {label}
        </button>
      ))}
    </nav>

    {/* 内容区 */}
    <main style={{ flex: 1, padding: '24px 32px', maxWidth: '640px' }}>
      {activeTab === 'models' && <ModelConnectionsTab />}
      {activeTab === 'asr'    && <AsrSettingsTab />}
      {activeTab === 'recording' && <RecordingPrivacyTab />}
      {activeTab === 'templates' && <TemplateLibraryTab />}
    </main>
  </div>
</div>
```

**navItems 定义**：
```typescript
const navItems = [
  { id: 'models' as SettingsTab, label: '模型连接', icon: Cpu },
  { id: 'asr'    as SettingsTab, label: '转写设置', icon: Mic },
  { id: 'recording' as SettingsTab, label: '隐私录制', icon: Shield },
  { id: 'templates' as SettingsTab, label: '输出模板', icon: LayoutTemplate },
];
```

### 5.2 表单字段统一样式

所有 Tab 内部的表单字段必须遵循：**label 在 input 上方，间距 4px**

```tsx
<div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
  <div>
    <label className="field-label" htmlFor="field-id">字段标签</label>
    <input id="field-id" className="input" type="text" />
  </div>
  <div>
    <label className="field-label" htmlFor="select-id">选择字段</label>
    <select id="select-id" className="input">
      <option>选项 1</option>
    </select>
  </div>
</div>
```

### 5.3 模型连接列表每个连接显示协议标识

在 ModelConnectionsTab 的连接列表每个条目上，根据 `profile.protocol` 字段显示 badge：

```tsx
const protocolBadge: Record<string, { label: string; color: string }> = {
  'openai_compatible': { label: 'OpenAI', color: 'badge-brand' },
  'google_genai':      { label: 'Gemini', color: 'badge-warning' },
  'anthropic':         { label: 'Anthropic', color: 'badge-neutral' },
};
const proto = protocolBadge[profile.protocol] ?? { label: profile.protocol, color: 'badge-neutral' };
<span className={`badge ${proto.color}`}>{proto.label}</span>
```

---

## 六、交互动效（Phase 6）

### 6.1 Tab 切换

在 Workbench.tsx 中，tab 内容区的外层 div 添加 `key={tab}`，让 React 在切换时卸载重建，触发 CSS animation：

```tsx
<div
  key={tab}
  role="tabpanel"
  aria-labelledby={`tab-${tab}`}
  style={{
    flex: 1,
    minHeight: 0,
    overflow: 'hidden',
    animation: 'fade-in 150ms ease-out',
  }}
>
  ...
</div>
```

### 6.2 工具卡片出现动效

ToolCallCard 已经在 `tool-card` 类中包含 `animation: fade-in-up 120ms ease-out`，新增的卡片自动触发。

### 6.3 整理按钮点击反馈

`.btn:active:not(:disabled) { transform: scale(0.97); }` 已在 `.btn` 类中定义，所有按钮自动获得点击触感。

### 6.4 prefers-reduced-motion 保障

`src/style.css` 中已定义全局的 `prefers-reduced-motion: reduce` 规则，将所有 `animation-duration` 和 `transition-duration` 覆盖为 `0.01ms`，不需要在每个组件单独处理。

---

## 七、悬浮胶囊（Phase 7）

### 7.1 重要约束

- 胶囊在 Shadow DOM 内运行，**所有尺寸单位必须是 px**，不用 rem（防止宿主页面 `html { font-size }` 污染）
- CSS 变量在 Shadow DOM 内需要重新声明，**不能继承主 style.css 的变量**
- 胶囊的 CSS 在 `entrypoints/capsule.content.ts` 中内联注入

### 7.2 胶囊样式（在 shadow root 内声明）

```css
/* Shadow DOM 内的 token 重新声明 */
:host {
  --capsule-bg: #0f1120;
  --capsule-text: #f0f0f5;
  --capsule-muted: #8c8ca8;
  --capsule-red: #e53e3e;
  --capsule-brand: #7c8dff;
  --capsule-radius: 20px;
  all: initial;
}

.capsule {
  position: fixed;
  /* 位置由 JS 管理 */
  background: var(--capsule-bg);
  color: var(--capsule-text);
  border-radius: var(--capsule-radius);
  padding: 6px 12px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.3);
  cursor: grab;
  user-select: none;
  z-index: 2147483646;
  transition: opacity 200ms ease;
}

.capsule-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--capsule-red);
  flex-shrink: 0;
  animation: capsule-blink 1s ease-in-out infinite;
}

.capsule-time {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: 0.5px;
}

.capsule-actions {
  display: none;
  align-items: center;
  gap: 6px;
  padding-left: 6px;
  border-left: 1px solid rgba(255,255,255,0.15);
}
.capsule:hover .capsule-actions {
  display: flex;
}

.capsule-btn {
  background: rgba(255,255,255,0.1);
  border: none;
  color: var(--capsule-text);
  font-size: 11px;
  padding: 3px 7px;
  border-radius: 10px;
  cursor: pointer;
  font-family: inherit;
  transition: background 150ms;
}
.capsule-btn:hover {
  background: rgba(255,255,255,0.2);
}

@keyframes capsule-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
```

---

## 八、现有代码的迁移注意事项

### 8.1 Tailwind 类名替换规则

以下是现有代码中常见 Tailwind 类与新 CSS 变量的对应关系：

| 旧 Tailwind 类 | 新写法 |
|---|---|
| `text-xs` | `style={{ fontSize: 'var(--font-size-label)' }}` 或 `font-size: var(--font-size-body)` |
| `text-sm` | `style={{ fontSize: 'var(--font-size-body)' }}` |
| `text-slate-500 dark:text-slate-400` | `style={{ color: 'var(--text-secondary)' }}` |
| `text-slate-900 dark:text-slate-100` | `style={{ color: 'var(--text-primary)' }}` |
| `bg-blue-50 dark:bg-slate-900` | `style={{ background: 'var(--accent-subtle)' }}` |
| `bg-blue-800 dark:bg-blue-200` | `className="btn btn-primary"` |
| `border border-slate-300 dark:border-slate-600` | `style={{ border: '1px solid var(--border)' }}` |
| `rounded-lg` | `style={{ borderRadius: 'var(--radius-md)' }}` |
| `rounded-md` | `style={{ borderRadius: 'var(--radius-sm)' }}` |
| `px-2 py-1 text-xs` (按钮) | `className="btn btn-secondary btn-xs"` |
| `px-2 py-1.5 text-xs` (input) | `className="input input-sm"` |
| `animate-pulse` (工具卡片) | `className="tool-card tool-card-running"` |

### 8.2 dark: 前缀的处理

**现有代码大量使用 `dark:` Tailwind 前缀**，改造后这些都由 CSS 变量自动处理，无需 `dark:` 前缀。迁移时把 `dark:` 类全部删除，确认同等效果由 CSS 变量实现。

### 8.3 不要改动的文件

以下文件**只允许修改 className/style 属性，不得修改函数逻辑**：
- `src/background/workbench.ts`
- `src/background/workbenchAgent.ts`
- `src/ai/agentTools.ts`
- `src/ai/piModelAdapter.ts`
- `src/state/`（所有文件）
- `src/storage/`（所有文件）
- `src/shared/`（所有文件）

### 8.4 组件迁移验证清单

每改造一个组件后，确认：
1. `pnpm build` 通过（无编译错误）
2. 亮色模式下所有文字可读（对比度 ≥4.5:1）
3. 暗色模式下颜色正确（通过 `document.documentElement.dataset.theme = 'dark'` 切换）
4. `prefers-reduced-motion: reduce` 下无动画

---

## 九、Agent 对话流完整升级规格（Phase 2 重点扩充）

> 参考 demo 中 Side Panel 的 Agent 对话流是整个产品的交互核心。本章逐条规定每处细节。

### 9.1 多行自适应输入框（Composer）

**文件**：`entrypoints/sidepanel/components/CopilotView.tsx`

现有代码用 `<input>` 单行，必须替换为 `<textarea>` 自适应高度：

```tsx
// 自适应高度 textarea：内容增加时自动拉伸，最大 5 行
function AutoResizeTextarea({ value, onChange, onSubmit, placeholder, disabled }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px'; // 最大 120px ≈ 5 行
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSubmit(); }
      }}
      placeholder={placeholder}
      disabled={disabled}
      style={{
        width: '100%',
        resize: 'none',
        background: 'transparent',
        border: 'none',
        outline: 'none',
        fontSize: 'var(--font-size-body)',
        color: 'var(--text-primary)',
        lineHeight: 1.6,
        padding: 0,
        minHeight: '20px',
        maxHeight: '120px',
        overflowY: 'auto',
        fontFamily: 'inherit',
      }}
    />
  );
}
```

**Composer 容器**（包裹 textarea + 底部工具栏）：

```tsx
<div style={{
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--surface)',
  transition: 'border-color 150ms',
  // focus-within 高亮：用 JS 切换 border-color
}}>
  {/* 顶部：textarea */}
  <div style={{ padding: '10px 12px 6px' }}>
    <AutoResizeTextarea ... />
  </div>

  {/* 底部工具栏：模型胶囊 + 模板胶囊 + 操作按钮 */}
  <div style={{
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '6px 8px',
    borderTop: '1px solid var(--border-subtle)',
  }}>
    {/* 模型切换胶囊 */}
    <button className="btn btn-ghost btn-xs" style={{ maxWidth: '130px' }}>
      <Cpu size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {modelName}
      </span>
    </button>

    {/* 模板切换胶囊 */}
    <button className="btn btn-ghost btn-xs" style={{ maxWidth: '90px' }}>
      <LayoutTemplate size={11} style={{ flexShrink: 0 }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {templateName}
      </span>
    </button>

    <div style={{ flex: 1 }} />

    {/* 停止/发送按钮 */}
    {busy ? (
      <button className="btn btn-sm" style={{ background: '#dc2626', color: '#fff' }} onClick={onStop}>
        <Square size={12} /> 停止
      </button>
    ) : (
      <button className="btn btn-primary btn-sm" disabled={!value.trim()} onClick={onSend}>
        <Send size={12} />
      </button>
    )}
  </div>
</div>
```

**Shift+Enter 换行**：已在 `onKeyDown` 处理（`e.shiftKey` 时不 `preventDefault`，textarea 自然换行）。

### 9.2 思考耗时折叠卡

现有代码用 `<details>` 裸标签，改为带耗时和脑图标的精美折叠卡：

```tsx
{entry.kind === 'thinking' && (
  <div style={{ marginRight: '20%', animation: 'fade-in 120ms ease-out' }}>
    <details>
      <summary style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        fontSize: 'var(--font-size-label)',
        color: 'var(--text-muted)',
        cursor: 'pointer',
        userSelect: 'none',
        listStyle: 'none',
        padding: '3px 8px',
        background: 'var(--surface-sunken)',
        borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border-subtle)',
      }}>
        {/* 脑图标（lucide Brain 或 unicode ◈） */}
        <span aria-hidden style={{ color: 'var(--color-brand-400)' }}>◈</span>
        {entry.active
          ? `正在思考 · ${entry.seconds.toFixed(1)}s`
          : `已思考 ${entry.seconds.toFixed(1)}s`}
        <ChevronDown size={11} style={{ opacity: 0.5 }} />
      </summary>
      <div style={{
        marginTop: '4px',
        padding: '8px 10px',
        background: 'var(--surface-sunken)',
        borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border-subtle)',
        borderLeft: '2px solid var(--color-brand-200)',
        maxHeight: '160px',
        overflowY: 'auto',
      }}>
        <p style={{
          fontSize: 'var(--font-size-label)',
          color: 'var(--text-secondary)',
          whiteSpace: 'pre-wrap',
          lineHeight: 1.6,
          fontStyle: 'italic',
        }}>
          {entry.text}
        </p>
      </div>
    </details>
  </div>
)}
```

**`agentTranscriptModel.ts` 需新增**：
- `thinking.active: boolean`（流式生成中为 true）
- `thinking.seconds: number`（从 `tool_start` 到当前的秒数，每 500ms 更新一次）

### 9.3 工具调用时间线卡片（完整升级）

每张 ToolCallCard 需要展示：工具名、参数摘要、状态（运行中/完成/失败/中止）、耗时、跳转到产物的直达按钮、补帧缩略图。

**新增 `jumpTo` props**：

```tsx
export type ToolEntryWithJump = ToolEntry & {
  jumpTab?: 'checklist' | 'document'; // 工具完成后展示的产物跳转
  jumpLabel?: string;                  // 按钮文字，如"查看事项"
};
```

**ToolCallCard 完整实现**：

```tsx
export function ToolCallCard({ tool, onJump }: { tool: ToolEntryWithJump; onJump?: (tab: string) => void }) {
  const running = tool.pending;
  const aborted = tool.error?.startsWith('[中止]');
  const text = toolCardText(tool.name, tool.args ?? {}, running, tool.error);
  const dataUrl = tool.image ? `data:${tool.image.mimeType};base64,${tool.image.data}` : undefined;

  const cardStyle = running
    ? { borderColor: 'oklch(78% .11 268 / .45)', background: 'var(--accent-subtle)' }
    : tool.error
    ? { borderColor: 'oklch(78% .15 24 / .4)', background: 'var(--danger-bg)' }
    : { borderColor: 'oklch(80% .10 148 / .4)', background: 'oklch(97% .025 148)' };

  const statusIcon = running ? (
    // 旋转圆环（CSS 实现）
    <span style={{
      width: '13px', height: '13px', borderRadius: '50%',
      border: '2px solid var(--accent)', borderTopColor: 'transparent',
      display: 'inline-block', flexShrink: 0,
      animation: 'spin 0.8s linear infinite',
    }} />
  ) : aborted ? (
    <CircleSlash size={13} style={{ color: '#f59e0b', flexShrink: 0 }} />
  ) : tool.error ? (
    <XCircle size={13} style={{ color: 'var(--danger)', flexShrink: 0 }} />
  ) : (
    <CheckCircle2 size={13} style={{ color: 'var(--success)', flexShrink: 0 }} />
  );

  return (
    <div
      role="listitem"
      style={{
        display: 'flex', alignItems: 'flex-start', gap: '8px',
        padding: '8px 10px', borderRadius: 'var(--radius-sm)',
        border: '1px solid',
        fontSize: 'var(--font-size-label)',
        animation: 'fade-in-up 120ms ease-out',
        ...cardStyle,
        ...(running ? { animation: 'fade-in-up 120ms ease-out, pulse-opacity 2s ease-in-out .5s infinite' } : {}),
      }}
      aria-busy={running}
    >
      {/* 状态图标 */}
      {statusIcon}

      {/* 内容 */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{tool.name}</span>
          {running && <span className="badge badge-running">进行中</span>}
          {!running && !tool.error && <span className="badge badge-success">完成</span>}
          {tool.error && !aborted && <span className="badge badge-danger">失败</span>}
          {aborted && <span className="badge badge-warning">已中止</span>}
        </div>
        <p style={{ color: 'var(--text-secondary)', marginTop: '2px', wordBreak: 'break-word' }}>
          {text}
        </p>
        {/* 结果行（仅完成时显示） */}
        {tool.result && !running && (
          <p style={{ color: 'var(--text-muted)', marginTop: '1px', fontFamily: 'monospace', fontSize: '10px' }}>
            {tool.result}
          </p>
        )}
      </div>

      {/* 右侧：缩略图 + 耗时 + 跳转按钮 */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', flexShrink: 0 }}>
        {dataUrl && (
          <img
            src={dataUrl}
            alt="抽帧截图"
            style={{
              width: '52px', height: '38px', objectFit: 'cover',
              borderRadius: '4px', border: '1px solid var(--border)', cursor: 'zoom-in',
            }}
            onClick={() => window.open(dataUrl, '_blank')}
          />
        )}
        {tool.durationMs !== undefined && (
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {tool.durationMs < 1000 ? `${tool.durationMs}ms` : `${(tool.durationMs / 1000).toFixed(1)}s`}
          </span>
        )}
        {tool.jumpTab && onJump && !running && (
          <button
            className="btn btn-xs"
            style={{ background: 'var(--accent-subtle)', color: 'var(--accent-text)' }}
            onClick={() => onJump(tool.jumpTab!)}
          >
            {tool.jumpLabel || '查看'} →
          </button>
        )}
      </div>
    </div>
  );
}
```

**`spin` 动画**（在 `src/style.css` 追加）：
```css
@keyframes spin { to { transform: rotate(360deg); } }
```

**`agentTranscriptModel.ts` 需新增 `ToolEntry` 字段**：
```typescript
durationMs?: number;   // create_item: 140ms
result?: string;       // 工具调用的简洁结果，如 "已读取 8 段语音"
jumpTab?: 'checklist' | 'document';
jumpLabel?: string;
```

在 `workbenchStream.ts` 或 `workbenchAgent.ts` 中，工具完成时计算耗时：
- `tool_start` 时记录 `startTime = Date.now()`
- `tool_done` 时 emit `durationMs: Date.now() - startTime`

特定工具的 `jumpTab` 映射：
```typescript
const TOOL_JUMP: Record<string, { tab: 'checklist' | 'document'; label: string }> = {
  'create_item':            { tab: 'checklist', label: '查看事项' },
  'replace_items':          { tab: 'checklist', label: '查看清单' },
  'create_document':        { tab: 'document',  label: '预览文档' },
  'append_document_section':{ tab: 'document',  label: '预览文档' },
};
```

### 9.4 正文完整 Markdown 渲染

现有代码直接 `{entry.text}` 输出纯文本，助手回复需要渲染 Markdown。

**使用已有的 `marked` 依赖**（package.json 中已存在）：

```typescript
// src/shared/markdownRenderer.ts（新建）
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function renderMarkdown(text: string): string {
  const html = marked.parse(text) as string;
  // DOMPurify 已在 bundle 中，直接用
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p','br','strong','em','code','pre','ul','ol','li','h1','h2','h3','h4','blockquote','a','table','thead','tbody','tr','th','td','hr'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
  });
}
```

**在 AgentTranscript 中使用**（仅对非流式的 assistant entry 渲染 Markdown）：

```tsx
{entry.kind === 'assistant' && !entry.live && (
  <div
    className="md-body"
    dangerouslySetInnerHTML={{ __html: renderMarkdown(entry.text) }}
  />
)}
{entry.kind === 'assistant' && entry.live && (
  <div className="md-body">
    {entry.text}
    <span className="stream-cursor" aria-hidden />
  </div>
)}
```

**Markdown body CSS**（在 `src/ui/components.css` 末尾追加）：

```css
/* ══════════════════════════════════════════════
   Markdown 正文渲染样式
   ══════════════════════════════════════════════ */
.md-body {
  font-size: var(--font-size-body);
  color: var(--text-primary);
  line-height: 1.65;
  word-break: break-word;
}
.md-body p { margin: 0 0 8px; }
.md-body p:last-child { margin-bottom: 0; }
.md-body strong { font-weight: 600; }
.md-body em { font-style: italic; }
.md-body h1,.md-body h2,.md-body h3,.md-body h4 {
  font-weight: 600; line-height: 1.3; margin: 12px 0 6px;
  color: var(--text-primary);
}
.md-body h1 { font-size: var(--font-size-title); }
.md-body h2 { font-size: var(--font-size-heading); }
.md-body h3,.md-body h4 { font-size: var(--font-size-ui); }
.md-body ul,.md-body ol { padding-left: 18px; margin: 6px 0; }
.md-body li { margin-bottom: 4px; }
.md-body code {
  font-family: 'JetBrains Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-sunken);
  color: var(--accent-text);
}
.md-body pre {
  position: relative;
  background: oklch(10% 0.005 265);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  overflow-x: auto;
  margin: 8px 0;
}
.md-body pre code {
  background: transparent;
  color: oklch(88% 0.012 265);
  padding: 0;
  font-size: 11px;
  line-height: 1.6;
}
/* 代码块右上角复制按钮（JS 注入） */
.md-copy-btn {
  position: absolute;
  top: 6px; right: 8px;
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  font-size: 10px;
  background: rgba(255,255,255,0.1);
  color: rgba(255,255,255,0.6);
  border: none;
  cursor: pointer;
  font-family: inherit;
  transition: background 150ms;
}
.md-copy-btn:hover { background: rgba(255,255,255,0.2); }
.md-body blockquote {
  border-left: 3px solid var(--accent);
  padding: 4px 10px;
  margin: 6px 0;
  color: var(--text-secondary);
  font-style: italic;
}
.md-body table { width: 100%; border-collapse: collapse; font-size: 11px; }
.md-body th,.md-body td {
  padding: 5px 8px;
  border: 1px solid var(--border);
  text-align: left;
}
.md-body th { background: var(--surface-sunken); font-weight: 600; }
.md-body a { color: var(--accent-text); text-decoration: underline; }
```

**代码块复制按钮**（在 AgentTranscript 组件 useEffect 中注入）：

```typescript
useEffect(() => {
  const pres = threadRef.current?.querySelectorAll('pre');
  pres?.forEach(pre => {
    if (pre.querySelector('.md-copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'md-copy-btn';
    btn.textContent = '复制';
    btn.addEventListener('click', () => {
      const code = pre.querySelector('code')?.textContent ?? '';
      void navigator.clipboard.writeText(code);
      btn.textContent = '已复制';
      setTimeout(() => { btn.textContent = '复制'; }, 1500);
    });
    pre.appendChild(btn);
  });
});
```

### 9.5 本轮变更汇总条与一键撤销

整理完成后（`stopReason === 'stop'`），在对话流末尾显示汇总条：

```tsx
{entry.kind === 'summary' && (
  <div style={{
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '10px 12px',
    background: 'var(--success-bg)',
    border: '1px solid oklch(80% .10 148 / .4)',
    borderRadius: 'var(--radius-md)',
    animation: 'fade-in-up 180ms ease-out',
  }}>
    <CheckCircle2 size={14} style={{ color: 'var(--success)', flexShrink: 0 }} />
    <p style={{ flex: 1, fontSize: 'var(--font-size-caption)', color: 'var(--success-text)', fontWeight: 500 }}>
      {entry.summaryText}
      {/* 例如："本轮新增 7 条事项 · 文档 v2 · Tier 2" */}
    </p>
    <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
      <button
        className="btn btn-xs btn-primary"
        onClick={() => setTab(entry.jumpTab ?? 'checklist')}
      >
        查看清单 →
      </button>
      {canUndo && (
        <button className="btn btn-xs btn-secondary" onClick={onUndo}>
          撤销
        </button>
      )}
    </div>
  </div>
)}
```

**`agentTranscriptModel.ts` 新增 `summary` 类型**：

```typescript
export type SummaryEntry = {
  kind: 'summary';
  key: string;
  summaryText: string;  // 格式："本轮新增 N 条事项 · 文档 v2"
  jumpTab: 'checklist' | 'document';
};
```

在 `buildTranscriptModel` 中，遍历 messages，检测 `stopReason === 'stop'` 时追加 summary entry：

```typescript
const itemCount = messages
  .flatMap(m => m.toolCalls ?? [])
  .filter(t => t.name === 'create_item' && t.status === 'done').length;
const hasDoc = messages.some(m =>
  m.toolCalls?.some(t => t.name === 'create_document' || t.name === 'append_document_section')
);
if (stopReason === 'stop' && (itemCount > 0 || hasDoc)) {
  entries.push({
    kind: 'summary',
    key: 'summary',
    summaryText: [
      itemCount > 0 && `本轮新增 ${itemCount} 条事项`,
      hasDoc && '文档已生成',
    ].filter(Boolean).join(' · '),
    jumpTab: itemCount > 0 ? 'checklist' : 'document',
  });
}
```

---

## 十、产物联动与 Tab 实时反馈规格（Phase 2 扩充）

### 10.1 Segmented Control 导航（替换 Tab Bar）

导航从线性 Tab Bar 升级为 Segmented Control，带实时角标和写入脉冲：

```tsx
function SegmentedNav({ tab, setTab, itemCount, hasDoc, agentRunning, checklistPulse, docPulse }) {
  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(4, 1fr)',
      gap: '3px',
      padding: '6px 10px',
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-sm)',
      margin: '0 10px 8px',
      border: '1px solid var(--border-subtle)',
    }}>
      {[
        { id: 'chat',      label: '对话',  badge: null,       pulse: agentRunning },
        { id: 'checklist', label: '清单',  badge: itemCount,  pulse: checklistPulse },
        { id: 'document',  label: '文档',  badge: hasDoc ? 'v' : null, pulse: docPulse },
        { id: 'timeline',  label: '时间轴', badge: null,       pulse: false },
      ].map(({ id, label, badge, pulse }) => (
        <button
          key={id}
          onClick={() => setTab(id)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '4px',
            padding: '6px 4px',
            borderRadius: 'var(--radius-sm)',
            border: 'none',
            background: tab === id ? 'var(--surface-raised)' : 'transparent',
            color: tab === id ? 'var(--text-primary)' : 'var(--text-muted)',
            fontWeight: tab === id ? 500 : 400,
            fontSize: 'var(--font-size-label)',
            cursor: 'pointer',
            boxShadow: tab === id ? 'var(--shadow-sm)' : 'none',
            transition: 'all 150ms ease-out',
            position: 'relative',
            fontFamily: 'inherit',
          }}
        >
          {/* 对话 tab：Agent 运行时蓝色脉冲圆点 */}
          {id === 'chat' && agentRunning && (
            <span style={{
              width: '6px', height: '6px', borderRadius: '50%',
              background: 'var(--accent)',
              animation: 'pulse-opacity 1s ease-in-out infinite',
              flexShrink: 0,
            }} />
          )}

          <span>{label}</span>

          {/* 角标 */}
          {badge !== null && badge !== undefined && (
            <span style={{
              padding: '1px 5px',
              borderRadius: '999px',
              fontSize: '10px',
              fontVariantNumeric: 'tabular-nums',
              fontWeight: 600,
              background: pulse ? 'var(--accent)' : 'var(--surface-sunken)',
              color: pulse ? '#fff' : 'var(--text-secondary)',
              border: `1px solid ${pulse ? 'transparent' : 'var(--border)'}`,
              animation: pulse ? 'badge-pop 0.65s ease-out' : 'none',
              transition: 'background 300ms, color 300ms',
            }}>
              {badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
```

**`badge-pop` 动画**（在 `src/style.css` 追加）：

```css
@keyframes badge-pop {
  0%   { transform: scale(1); }
  45%  { transform: scale(1.3); background: var(--accent); color: #fff; }
  100% { transform: scale(1); }
}
```

### 10.2 悬浮迷你播放器（Floating Mini-Player）

点击事项卡上的时间戳 / 原话引用时，底部弹出悬浮播放器，**不跳转到 Timeline Tab**：

```tsx
// Workbench.tsx 中管理状态
const [miniPlayer, setMiniPlayer] = useState<{ quote: string; startMs: number } | null>(null);

// 触发：在 ItemCard 中点击原话按钮
onPlayQuote={() => setMiniPlayer({ quote: item.sourceQuote?.text ?? '', startMs: item.sourceQuote?.startMs ?? 0 })}
```

**Mini Player 渲染**（绝对定位在工作台底部，z-index 高于 Tab 内容）：

```tsx
{miniPlayer && (
  <div style={{
    position: 'absolute',
    bottom: '72px', // 在输入区上方
    left: '10px',
    right: '10px',
    background: 'var(--surface-raised)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-lg)',
    padding: '10px 12px',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    zIndex: 20,
    animation: 'fade-in-up 150ms ease-out',
  }}>
    {/* 播放图标 */}
    <div style={{
      width: '28px', height: '28px', borderRadius: '50%',
      background: 'var(--accent)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      flexShrink: 0,
    }}>
      <Play size={12} style={{ color: '#fff', marginLeft: '1px' }} />
    </div>

    {/* 信息 */}
    <div style={{ flex: 1, minWidth: 0 }}>
      <p style={{ fontSize: 'var(--font-size-caption)', fontWeight: 500, color: 'var(--text-primary)' }}>
        {`播放 ${formatMs(miniPlayer.startMs)} 片段（5s）`}
      </p>
      <p style={{
        fontSize: 'var(--font-size-label)',
        color: 'var(--text-secondary)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        fontStyle: 'italic',
      }}>
        "{miniPlayer.quote}"
      </p>
    </div>

    {/* 关闭按钮 */}
    <button
      className="btn btn-ghost btn-icon btn-xs"
      onClick={() => setMiniPlayer(null)}
      aria-label="关闭播放器"
    >
      <X size={13} />
    </button>
  </div>
)}
```

### 10.3 事项卡片语义左色条

事项卡片左侧 4px 宽色条，根据 `severity` 和 `status` 显示不同颜色：

```tsx
const barColor = item.status === 'confirmed'
  ? 'var(--success)'
  : item.severity === 'Critical' ? 'var(--danger)'
  : item.severity === 'Important' ? 'var(--warning)'
  : 'var(--text-muted)';

// ItemCard 外层 div
<div
  className="card card-hover"
  style={{
    position: 'relative',
    paddingLeft: '14px', // 给色条留空间
    // 色条实现为 ::before 或 absolute 子元素
  }}
>
  {/* 语义色条 */}
  <span style={{
    position: 'absolute',
    left: 0, top: 0, bottom: 0,
    width: '4px',
    borderRadius: 'var(--radius-md) 0 0 var(--radius-md)',
    background: barColor,
    transition: 'background 300ms',
  }} />
  ...
</div>
```

### 10.4 置信度标注

低置信度事项（`confidence < 0.75`）需要在卡片上显著标注：

```tsx
{item.confidence !== undefined && item.confidence < 0.75 && (
  <span style={{
    fontSize: 'var(--font-size-label)',
    color: 'var(--warning-text)',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
  }}>
    {Math.round(item.confidence * 100)}% 置信
  </span>
)}
```

---

## 十一、工程纯净度与降级兜底规格（Phase 3 工程项）

### 11.1 移除私有域名硬编码

**文件**：`src/storage/modelProfiles.ts`

**现状**：内置预设中硬编码了私有中转域名（现已移除；`tests/presets.test.ts` 以官方域名白名单守卫断言防回归）。

**要求**：移除此预设，或将其 `baseUrl` 替换为空字符串，要求用户自行填入：

```typescript
// 删除这个预设，或者改成：
{
  id: 'custom-glm',
  profileName: 'GLM（自定义端点）',
  protocol: 'openai_compatible',
  baseUrl: '',           // ← 用户自行填入，不硬编码私有域名
  modelId: 'glm-4v-plus',
  ...
}
```

**验证方式**：`pnpm build` 后，grep 构建产物 `.output/` 确认无任何私有域名残留。

### 11.2 旧 JSON 解析报错字符串清理

**文件**：`src/background/workbench.ts` 及相关文件

**现状**：bundle 中可能还含有旧错误提示字符串 `模型返回的 JSON 没有可用内容`。

**要求**：全局搜索 `JSON 没有可用内容`，确认已不在任何 `throw new Error(...)` 或日志语句中出现。若有残留，改为更友好的降级提示。

验证命令：
```
grep -r "JSON 没有可用内容" src/ entrypoints/
```
结果应为空。

### 11.3 非工具模型降级路径兜底

在 `workbench.ts` 的非工具模型路径（Markdown 直出 / `parseChecklistFallback`），确保以下两条保证：

1. **绝不抛出 `JSON.parse` 相关异常**：所有 JSON 解析必须用 `try/catch` 包裹，失败时降级到 `parseChecklistFallback`
2. **`parseChecklistFallback` 至少返回一个 `{action: 'message', text}` 输出**，绝不返回空

```typescript
// src/ai/structuredOutput.ts 中确认存在
export function parseChecklistFallback(text: string): ModelOutput {
  // 1. 尝试 JSON 解析
  // 2. 失败则提取 markdown 列表
  // 3. 兜底：{ action: 'message', text }
  // 任何情况下都不抛错，不返回 null/undefined
}
```

### 11.4 存储自检（启动时）

在 Background SW 启动时（`entrypoints/background.ts` 的 `install`/`startup` 事件），运行 IndexedDB 自检：

```typescript
// src/background/storageHealthCheck.ts（新建）
export async function runStorageHealthCheck(): Promise<void> {
  try {
    const db = await openWalkthroughDB();
    // 确认 DB_VERSION 匹配预期（v4）
    if (db.version < 4) {
      console.warn('[wl:storage] IndexedDB 版本低于预期，可能需要迁移');
    }
    // 检查必要的 object store 是否存在
    const required = ['sessions', 'screenshots', 'mediaChunks', 'agentTranscripts'];
    for (const name of required) {
      if (!db.objectStoreNames.contains(name)) {
        console.error(`[wl:storage] 缺少 object store: ${name}`);
      }
    }
  } catch (err) {
    console.error('[wl:storage] 自检失败：', err);
    // 不 throw，SW 继续启动
  }
}
```

### 11.5 Popup 最近会话快捷入口

**文件**：`entrypoints/popup/App.tsx`

在空闲状态的高级选项 `<details>` 下方，增加「最近会话」快捷入口：

```tsx
{/* 最近会话直达（仅显示最近 1 条） */}
{recentSession && (
  <div style={{ marginTop: '8px', borderTop: '1px solid var(--border-subtle)', paddingTop: '8px' }}>
    <p style={{ fontSize: '10px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '4px' }}>
      最近会话
    </p>
    <button
      style={{
        width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '6px 8px', borderRadius: 'var(--radius-sm)',
        background: 'var(--surface-sunken)', border: '1px solid var(--border-subtle)',
        fontSize: 'var(--font-size-label)', color: 'var(--text-primary)',
        cursor: 'pointer', fontFamily: 'inherit',
        transition: 'border-color 150ms',
      }}
      onClick={() => chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'open-sidepanel', { sessionId: recentSession.id }))}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>
        {recentSession.title || '未命名会话'}
      </span>
      <span style={{ color: 'var(--text-muted)', flexShrink: 0, marginLeft: '6px', fontVariantNumeric: 'tabular-nums' }}>
        {formatElapsedMs(recentSession.durationMs)} →
      </span>
    </button>
  </div>
)}
```

**获取最近会话**（在 `PopupApp` 的 `useEffect` 中）：
```typescript
// 读取最近 1 条已完成会话
const sessions = await listSessions({ limit: 1, status: 'ready' });
setRecentSession(sessions[0] ?? null);
```

### 11.6 Popup 双模式录制入口

录制目标从单一标签页扩展为两种模式（模式卡片点击切换）：

```
┌─────────────────────┐  ┌─────────────────────┐
│ 🌐 当前标签页       │  │ 🖥️ 桌面窗口 / 全屏  │
│ 含 DOM & 源码探针   │  │ 兼容本地软件走查    │
└─────────────────────┘  └─────────────────────┘
```

实现：
```tsx
type RecordMode = 'tab' | 'screen';
const [recordMode, setRecordMode] = useState<RecordMode>('tab');

<div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
  {(['tab', 'screen'] as RecordMode[]).map(mode => (
    <button
      key={mode}
      onClick={() => setRecordMode(mode)}
      style={{
        padding: '10px',
        borderRadius: 'var(--radius-md)',
        border: `1px solid ${recordMode === mode ? 'var(--accent)' : 'var(--border)'}`,
        background: recordMode === mode ? 'var(--accent-subtle)' : 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
        fontFamily: 'inherit',
        transition: 'all 150ms',
      }}
    >
      <div style={{ fontSize: 'var(--font-size-body)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: '2px' }}>
        {mode === 'tab' ? '🌐 当前标签页' : '🖥️ 桌面窗口 / 全屏'}
      </div>
      <div style={{ fontSize: 'var(--font-size-label)', color: 'var(--text-secondary)' }}>
        {mode === 'tab' ? '含 DOM & 源码探针' : '兼容本地软件走查'}
      </div>
    </button>
  ))}
</div>
```

---

## 十二、悬浮胶囊完整规格（Phase 7 扩充）

### 12.1 胶囊控制栏完整布局

```
┌────────────────────────────────────────────────────────────────────────┐
│ ⠿ | ● 01:24 | [音波] [🎙️] | [🔖] | [✏️] | [⏸] | [✓ 完成] | | [✕] │
└────────────────────────────────────────────────────────────────────────┘
  拖拽  录制状态  音量可视化  打点  画笔  暂停  完成按钮  分隔  取消
```

**各按钮功能**：
- `⠿`（Grip）：拖拽句柄，`cursor: grab`，不响应点击
- `● 01:24`：录制指示点（1s 脉冲）+ 计时器（`font-variant-numeric: tabular-nums`）
- 音波 + 🎙️：4 根竖线音量可视化 + 静音切换（Alt+V）
- 🔖：手动打点 + 高清截帧（Alt+M），成功后 toast "✓ 已打点并高清截帧"
- ✏️：临时画笔（Alt+D），激活时按钮变红色 `bg-rose-500/20 text-rose-400`
- ⏸/▶：暂停/继续（Alt+P），暂停时胶囊边框改为 `border-dashed border-amber-400/70`
- ✓ 完成：完成录制，关闭胶囊，呼出 Side Panel
- ✕：弹出二次确认 popover，确认后清理分片并关闭

### 12.2 3-2-1 环形倒计时

录制开始前的倒计时覆盖层（在 Shadow DOM 内实现）：

```css
/* 倒计时遮罩：半透明深色背景 + 居中数字 */
.countdown-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 2147483645;
}

.countdown-num {
  width: 80px;
  height: 80px;
  border-radius: 50%;
  border: 4px solid #3b82f6;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #fff;
  background: rgba(9, 11, 16, 0.9);
  box-shadow: 0 0 24px rgba(59, 130, 246, 0.4);
}

.countdown-hint {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.7);
  text-align: center;
}
```

HTML 结构：
```html
<div class="countdown-overlay">
  <div class="countdown-num" id="countdown-digit">3</div>
  <div class="countdown-hint">准备开始录制 · 按 Space 跳过 · Esc 取消</div>
</div>
```

JS 逻辑：每 700ms 减 1，到 0 时移除遮罩并正式开始录制。按 Space/Esc 时立即移除遮罩。

---

## 十三、截图标注编辑器规格（新 Phase 8）

### 13.1 功能说明

**触发方式**：在事项卡片上点击「标注截图」图标（`PenTool` 图标），打开编辑器面板。

**实现位置**：`entrypoints/sidepanel/components/ScreenshotEditor.tsx`（已存在，可能名为 `ScreenshotEditorModal.tsx`，检查后使用实际文件名）

### 13.2 工具栏布局

```
[ 马赛克 (M) ]  [ 红框 (R) ]  [ 箭头 (A) ]  [ 画笔 (P) ]
                                                [撤销 N 步] [还原原图]
```

工具按钮激活状态：`background: var(--accent); color: #fff`

非激活：`background: var(--surface-sunken); color: var(--text-secondary)`

### 13.3 画布实现（Canvas）

画布背景色：`#0f172a`（深色，突出标注）

工具操作：
- **马赛克**：拖选区域 → 对该区域做像素块化（`block = 12px`，取区域内像素平均色填充）
- **红框**：拖选 → `ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 3; ctx.strokeRect(...)`
- **箭头**：拖拽起点到终点 → 画线 + 箭头头部（三角形）
- **画笔**：鼠标移动轨迹 → `ctx.beginPath(); moveTo → lineTo; strokeStyle = '#fb7185'`

### 13.4 底部操作栏

```tsx
<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
  <div style={{ display: 'flex', gap: '8px' }}>
    <button className="btn btn-secondary btn-sm" onClick={onUndo}>
      撤销上一笔 ({opsCount})
    </button>
    <button className="btn btn-ghost btn-sm" onClick={onReset}>
      还原原图
    </button>
  </div>
  <button className="btn btn-primary btn-sm" onClick={onSave}>
    保存标注
  </button>
</div>
```

---

## 十四、模型连接页完整规格（Options → 模型连接 Tab）

### 14.1 预设模型选择卡片矩阵

页面顶部展示 2 行 × 3 列的预设模型卡片，点击选中后下方表单自动填入：

```
┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
│ GLM-4.6V         │ │ Gemini（Google） │ │ OpenAI GPT-4o    │
│ 视频互斥·思考    │ │ 原生视频·Files   │ │ 多图·工具强      │
└──────────────────┘ └──────────────────┘ └──────────────────┘
┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
│ xAI Grok         │ │ DeepSeek         │ │ Ollama 本地      │
│ OpenAI 兼容·多图 │ │ 纯文本高推理     │ │ 零密钥离线       │
└──────────────────┘ └──────────────────┘ └──────────────────┘
```

选中卡片：`border-color: var(--accent); background: var(--accent-subtle)`

未选中：`border-color: var(--border); background: transparent`

### 14.2 表单布局

选中预设后，下方折叠区展开表单（2 列 grid）：

```
[ Base URL                          ] [ Model ID         ] [探测]
[ API Key（密码框）                 ] [ 显示名称（可选） ]
[ 单轮最大图数 slider: 0-24, =10   ] [ 最大 Token: 16384 ] [ 超时(s): 180 ]
                           [保存并设为默认连接] [测试连通性]
```

**「探测」按钮**：发送 `GET /models`（OpenAI 兼容协议），成功后 toast `连通成功 · NNN ms · 支持多图与工具调用`

**「测试连通性」按钮**：发送一条 `Hello` 消息，成功后 toast，失败则在按钮旁显示错误详情（`text-danger` 行内文字）

### 14.3 思考深度选择（Thinking Depth）

每个模型连接下方有思考深度 Segmented Control：

```
[ Default ] [ Off ] [ Low ] [ Medium ] [ High ]
```

规则：
- 只在 `modelThinking.ts` 中 `supportsThinking` 为 `true` 的模型显示
- 选中后高亮（同 Segmented Nav 样式）
- 值存入 `profile.thinkingLevel`，Background 在请求时转为对应参数

---

## 十五、Phase 实施顺序更新

原有的 7 Phase 扩展为 10 Phase：

```
Phase 1：设计 Token 体系（src/style.css + src/ui/components.css）
    ↓
Phase 2a：Segmented Control 导航 + PipelineBanner 步骤追踪器
    ↓
Phase 2b：CopilotView 多行 Composer + ToolCallCard 时间线 + Markdown 渲染
    ↓
Phase 2c：汇总条 + 迷你播放器 + 事项卡片语义色条
    ↓
Phase 3：Popup 双模式入口 + 最近会话 + 录制状态条
    ↓
Phase 4：事项清单 ItemCard 改造
    ↓
Phase 5：设置页 Options（侧边导航 + 模型连接页完整表单）
    ↓
Phase 6：交互动效统一（Markdown 代码复制按钮、角标脉冲）
    ↓
Phase 7：悬浮胶囊（Shadow DOM + 倒计时）
    ↓
Phase 8：截图标注编辑器（Canvas 工具）
    ↓
Phase 9（工程项）：私有域名清理 + 降级兜底 + 存储自检
    ↓
全量门禁：pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build
```

---

*本文档描述的所有 CSS 值、HTML 结构和数值均为直接使用的规格。配合 `redesign-demo.html` 可视化参考实现。*

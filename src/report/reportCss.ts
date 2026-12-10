/**
 * V3 杂志级“人机双可读”交互式 HTML 报告完整 CSS。
 * - 亮色纸质感 / 暗色深空石墨感
 * - 精读视图 / 研发视图 / AI 交接三态切换
 * - 非破坏性百分比定位正圆聚光标 + 高亮框 + 局部特写放大镜
 * - 无 4 层套娃边框的极简时间线 + Before/After 交互对比滑块
 * - 严格零外链字体/CDN，完全离线自包含，打印分页完美。
 */
export const REPORT_CSS = `
:root,
[data-theme="light"] {
  color-scheme: light;
  --wl-bg: #F6F8FB;
  --wl-card: #FFFFFF;
  --wl-surface-2: #F1F5F9;
  --wl-surface-3: #E2E8F0;
  --wl-border: rgba(15, 23, 42, 0.08);
  --wl-border-strong: rgba(15, 23, 42, 0.15);
  --wl-shadow: 0 1px 2px rgba(15, 23, 42, 0.04), 0 8px 24px rgba(15, 23, 42, 0.035);
  --wl-shadow-hover: 0 4px 14px rgba(15, 23, 42, 0.07), 0 12px 28px rgba(15, 23, 42, 0.05);
  --wl-brand: #2563EB;
  --wl-brand-hover: #1D4ED8;
  --wl-brand-soft: rgba(37, 99, 235, 0.08);
  --wl-brand-border: rgba(37, 99, 235, 0.24);
  --wl-text-strong: #0F172A;
  --wl-text: #1E293B;
  --wl-text-secondary: #475569;
  --wl-muted: #64748B;
  --wl-success: #10B981;
  --wl-success-text: #047857;
  --wl-success-soft: rgba(16, 185, 129, 0.09);
  --wl-success-border: rgba(16, 185, 129, 0.26);
  --wl-warning: #F59E0B;
  --wl-warning-text: #B45309;
  --wl-warning-soft: rgba(245, 158, 11, 0.1);
  --wl-warning-border: rgba(245, 158, 11, 0.28);
  --wl-danger: #EF4444;
  --wl-danger-text: #B91C1C;
  --wl-danger-soft: rgba(239, 68, 68, 0.08);
  --wl-danger-border: rgba(239, 68, 68, 0.24);
  --wl-high: #F97316;
  --wl-high-text: #C2410C;
  --wl-high-soft: rgba(249, 115, 22, 0.1);
  --wl-high-border: rgba(249, 115, 22, 0.28);
  --wl-hero-glow: radial-gradient(120% 90% at 0% 0%, rgba(37, 99, 235, 0.11) 0%, rgba(37, 99, 235, 0.02) 48%, rgba(255, 255, 255, 0) 100%);
  --wl-topbar-bg: rgba(246, 248, 251, 0.9);
  --wl-code-inline-bg: rgba(15, 23, 42, 0.06);
  --wl-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
  --wl-font-mono: "JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

[data-theme="dark"] {
  color-scheme: dark;
  --wl-bg: #0B0E14;
  --wl-card: #12161F;
  --wl-surface-2: #1A202C;
  --wl-surface-3: #242C3D;
  --wl-border: rgba(248, 250, 252, 0.09);
  --wl-border-strong: rgba(248, 250, 252, 0.17);
  --wl-shadow: 0 1px 3px rgba(0, 0, 0, 0.3), 0 10px 28px rgba(0, 0, 0, 0.24);
  --wl-shadow-hover: 0 6px 16px rgba(0, 0, 0, 0.38), 0 14px 32px rgba(0, 0, 0, 0.3);
  --wl-brand: #3B82F6;
  --wl-brand-hover: #60A5FA;
  --wl-brand-soft: rgba(59, 130, 246, 0.16);
  --wl-brand-border: rgba(59, 130, 246, 0.38);
  --wl-text-strong: #F8FAFC;
  --wl-text: #F1F5F9;
  --wl-text-secondary: #CBD5E1;
  --wl-muted: #94A3B8;
  --wl-success: #10B981;
  --wl-success-text: #34D399;
  --wl-success-soft: rgba(16, 185, 129, 0.15);
  --wl-success-border: rgba(16, 185, 129, 0.32);
  --wl-warning: #F59E0B;
  --wl-warning-text: #FBBF24;
  --wl-warning-soft: rgba(245, 158, 11, 0.15);
  --wl-warning-border: rgba(245, 158, 11, 0.34);
  --wl-danger: #EF4444;
  --wl-danger-text: #F87171;
  --wl-danger-soft: rgba(239, 68, 68, 0.15);
  --wl-danger-border: rgba(239, 68, 68, 0.34);
  --wl-high: #F97316;
  --wl-high-text: #FB923C;
  --wl-high-soft: rgba(249, 115, 22, 0.15);
  --wl-high-border: rgba(249, 115, 22, 0.34);
  --wl-hero-glow: radial-gradient(110% 95% at 0% 0%, rgba(59, 130, 246, 0.22) 0%, rgba(59, 130, 246, 0.04) 52%, rgba(18, 22, 31, 0) 100%);
  --wl-topbar-bg: rgba(11, 14, 20, 0.88);
  --wl-code-inline-bg: rgba(248, 250, 252, 0.09);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html {
  width: 100%;
  max-width: 100%;
  overflow-x: hidden;
  scroll-behavior: smooth;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

body {
  margin: 0;
  width: 100%;
  max-width: 100%;
  background: var(--wl-bg);
  color: var(--wl-text);
  font-family: var(--wl-font-sans);
  font-size: 14.5px;
  line-height: 1.7;
  overflow-x: hidden;
}

code {
  font-family: var(--wl-font-mono);
  font-size: 0.87em;
  background: var(--wl-code-inline-bg);
  padding: 0.14em 0.42em;
  border-radius: 5px;
  word-break: break-word;
}

pre code {
  background: transparent;
  padding: 0;
  border-radius: 0;
  font-size: 12.8px;
  word-break: normal;
}

.wl-ico {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  vertical-align: -2px;
}

/* ---------------- 三视图切换驱动 ---------------- */

.wl-ai-panel {
  display: none;
}

[data-audience="ai"] .wl-reading-blocks {
  display: none;
}

[data-audience="ai"] .wl-ai-panel {
  display: block;
}

[data-audience="engineer"] .wl-tech-drawer,
[data-audience="engineer"] .wl-locator-fold {
  border-color: var(--wl-brand-border);
}

.wl-audience-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border-strong);
  max-width: 100%;
}

.wl-audience-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  color: var(--wl-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.wl-audience-btn:hover {
  color: var(--wl-text-strong);
}

.wl-audience-btn.is-active,
.wl-audience-btn[aria-pressed="true"] {
  background: var(--wl-card);
  color: var(--wl-brand);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.wl-audience-btn:focus-visible {
  outline: 2px solid var(--wl-brand);
  outline-offset: 1px;
}

/* 侧栏无顶栏模式下的轻量视图切换条 */
.wl-inline-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.wl-inline-controls .wl-audience-switch {
  flex: 1;
  min-width: 0;
}

.wl-inline-controls .wl-audience-btn {
  flex: 1;
  padding: 0 6px;
  font-size: 11.5px;
}

/* ---------------- 顶部紧凑导航栏 ---------------- */

.wl-topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 46px;
  padding: 6px 14px;
  background: var(--wl-topbar-bg);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--wl-border);
  flex-wrap: wrap;
}

.wl-topbar-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--wl-text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1 1 140px;
}

.wl-topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.wl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 29px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--wl-border-strong);
  background: var(--wl-card);
  color: var(--wl-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.wl-btn:hover {
  color: var(--wl-text-strong);
  background: var(--wl-surface-2);
}

.wl-btn:focus-visible {
  outline: 2px solid var(--wl-brand);
  outline-offset: 2px;
}

.wl-btn-primary {
  background: var(--wl-brand);
  border-color: var(--wl-brand);
  color: #FFFFFF;
}

.wl-btn-primary:hover {
  background: var(--wl-brand-hover);
  border-color: var(--wl-brand-hover);
  color: #FFFFFF;
}

/* ---------------- 窄屏折叠目录 ---------------- */

.wl-mobile-toc {
  background: var(--wl-card);
  border: 1px solid var(--wl-border);
  border-radius: 12px;
  padding: 0;
  overflow: hidden;
}

.wl-mobile-toc > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 14px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wl-text-secondary);
  cursor: pointer;
  list-style: none;
  user-select: none;
}

.wl-mobile-toc > summary::-webkit-details-marker {
  display: none;
}

.wl-mobile-toc > summary::after {
  content: "展开";
  font-size: 11.5px;
  color: var(--wl-muted);
}

.wl-mobile-toc[open] > summary::after {
  content: "收起";
}

.wl-mobile-toc .wl-toc-list {
  padding: 6px 10px 10px;
  border-top: 1px solid var(--wl-border);
}

/* ---------------- 双栏响应式布局 ---------------- */

.wl-shell {
  width: 100%;
  max-width: 1160px;
  margin: 0 auto;
  padding: 14px 12px 48px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}

.wl-toc {
  display: none;
}

.wl-main {
  min-width: 0;
  width: 100%;
  max-width: 840px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.wl-reading-blocks {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

@media (min-width: 1024px) {
  .wl-topbar,
  .wl-mobile-toc,
  .wl-inline-controls {
    display: none;
  }

  .wl-shell {
    padding: 32px 28px 72px;
    grid-template-columns: 248px minmax(0, 840px);
    justify-content: center;
    align-items: start;
    gap: 32px;
  }

  .wl-toc {
    display: flex;
    flex-direction: column;
    gap: 12px;
    position: sticky;
    top: 24px;
    max-height: calc(100vh - 48px);
    overflow-y: auto;
    padding-right: 4px;
  }

  .wl-main,
  .wl-reading-blocks {
    margin: 0;
    gap: 22px;
  }
}

.wl-toc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--wl-border);
}

.wl-toc-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--wl-muted);
}

.wl-toc-audience {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  width: 100%;
}

.wl-toc-audience .wl-audience-btn {
  padding: 0 4px;
  font-size: 11.5px;
}

.wl-toc-tools {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--wl-border);
}

.wl-toc-tools .wl-btn {
  width: 100%;
  justify-content: flex-start;
  height: 31px;
}

.wl-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wl-toc-link {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border-radius: 8px;
  border-left: 2px solid transparent;
  font-size: 12.8px;
  line-height: 1.4;
  color: var(--wl-muted);
  text-decoration: none;
  transition: color 140ms ease, background 140ms ease, border-color 140ms ease;
}

.wl-toc-link-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.wl-toc-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--wl-border-strong);
}

.wl-toc-dot[data-status="ok"] { background: var(--wl-success); }
.wl-toc-dot[data-status="warn"] { background: var(--wl-warning); }
.wl-toc-dot[data-status="fail"] { background: var(--wl-danger); }
.wl-toc-dot[data-status="neutral"] { background: var(--wl-muted); }

.wl-toc-link:hover {
  color: var(--wl-text-strong);
  background: var(--wl-surface-2);
}

.wl-toc-link.is-active {
  color: var(--wl-brand);
  font-weight: 600;
  background: var(--wl-brand-soft);
  border-left-color: var(--wl-brand);
}

/* ---------------- 公共区块与富文本 ---------------- */

.wl-block {
  scroll-margin-top: 64px;
  min-width: 0;
  max-width: 100%;
  transition: box-shadow 220ms ease;
}

@keyframes wlPulseGlow {
  0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.45); }
  50% { box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.16); }
  100% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0); }
}

.wl-pulse-highlight {
  animation: wlPulseGlow 1.2s ease-out;
  border-color: var(--wl-brand) !important;
}

.wl-card,
.wl-hero,
.wl-callout,
.wl-issue,
.wl-quote-card,
.wl-code-card,
.wl-figure,
.wl-shot-btn {
  min-width: 0;
  max-width: 100%;
}

.wl-card {
  background: var(--wl-card);
  border: 1px solid var(--wl-border);
  border-radius: 14px;
  box-shadow: var(--wl-shadow);
  padding: 16px;
}

@media (min-width: 640px) {
  .wl-card {
    padding: 24px;
  }
}

.wl-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.wl-section-head .wl-section-heading {
  margin: 0;
}

.wl-section-heading {
  margin: 0 0 14px;
  font-size: 16.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--wl-text-strong);
  display: flex;
  align-items: center;
  gap: 8px;
}

.wl-section-intro {
  margin: -6px 0 16px;
  font-size: 14px;
  color: var(--wl-text-secondary);
}

.wl-rich-p {
  margin: 0 0 10px;
}

.wl-rich-p:last-child {
  margin-bottom: 0;
}

.wl-rich-list {
  margin: 8px 0 10px;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wl-rich-list:last-child {
  margin-bottom: 0;
}

.wl-rich-link {
  color: var(--wl-brand);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.wl-rich-link:hover {
  color: var(--wl-brand-hover);
}

.wl-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  border: 1px solid transparent;
}

.wl-badge[data-tone="brand"] {
  background: var(--wl-brand-soft);
  color: var(--wl-brand);
  border-color: var(--wl-brand-border);
}

.wl-badge[data-tone="success"] {
  background: var(--wl-success-soft);
  color: var(--wl-success-text);
  border-color: var(--wl-success-border);
}

.wl-badge[data-tone="warning"] {
  background: var(--wl-warning-soft);
  color: var(--wl-warning-text);
  border-color: var(--wl-warning-border);
}

.wl-badge[data-tone="danger"] {
  background: var(--wl-danger-soft);
  color: var(--wl-danger-text);
  border-color: var(--wl-danger-border);
}

.wl-badge[data-tone="neutral"] {
  background: var(--wl-surface-2);
  color: var(--wl-text-secondary);
  border-color: var(--wl-border-strong);
}

/* ---------------- 1. Hero 封面头 ---------------- */

.wl-hero {
  position: relative;
  overflow: hidden;
  background: var(--wl-hero-glow), var(--wl-card);
  border: 1px solid var(--wl-border);
  border-radius: 16px;
  box-shadow: var(--wl-shadow);
  padding: 20px 18px;
}

@media (min-width: 640px) {
  .wl-hero {
    padding: 28px;
  }
}

.wl-hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.wl-hero-brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--wl-muted);
}

.wl-hero-title {
  margin: 0;
  font-size: clamp(21px, 3vw, 28px);
  font-weight: 800;
  line-height: 1.26;
  letter-spacing: -0.025em;
  color: var(--wl-text-strong);
}

.wl-hero-subtitle {
  margin: 10px 0 0;
  font-size: 15px;
  line-height: 1.68;
  color: var(--wl-text-secondary);
  max-width: 68ch;
}

.wl-hero-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--wl-border);
}

.wl-meta-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border);
  font-size: 12px;
  max-width: 100%;
}

.wl-meta-key {
  color: var(--wl-muted);
  flex-shrink: 0;
}

.wl-meta-val {
  color: var(--wl-text-strong);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------------- 11. Visual Flow 全局视觉路径总览条 ---------------- */

.wl-flow-track {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(136px, 1fr));
  gap: 10px;
  align-items: stretch;
}

@media (min-width: 720px) {
  .wl-flow-track {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    gap: 8px;
  }

  .wl-flow-item {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 132px;
    min-width: 0;
  }
}

.wl-flow-item {
  display: flex;
  align-items: stretch;
  min-width: 0;
}

.wl-flow-arrow {
  display: none;
  color: var(--wl-muted);
  flex-shrink: 0;
  opacity: 0.7;
}

@media (min-width: 720px) {
  .wl-flow-arrow {
    display: inline-flex;
    align-items: center;
  }
}

.wl-flow-node {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px solid var(--wl-border);
  background: var(--wl-surface-2);
  color: var(--wl-text);
  font-family: inherit;
  cursor: default;
  transition: border-color 140ms ease, transform 140ms ease, background 140ms ease;
}

button.wl-flow-node {
  cursor: pointer;
}

button.wl-flow-node:hover {
  border-color: var(--wl-brand);
  background: var(--wl-card);
  transform: translateY(-1px);
}

button.wl-flow-node:focus-visible {
  outline: 2px solid var(--wl-brand);
  outline-offset: 2px;
}

.wl-flow-node[data-status="fail"] {
  border-color: var(--wl-danger-border);
  background: var(--wl-danger-soft);
}

.wl-flow-node[data-status="warn"] {
  border-color: var(--wl-warning-border);
  background: var(--wl-warning-soft);
}

.wl-flow-node-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.wl-flow-status-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.wl-flow-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--wl-muted);
}

.wl-flow-dot[data-status="ok"] { background: #10B981; }
.wl-flow-dot[data-status="warn"] { background: #F59E0B; }
.wl-flow-dot[data-status="fail"] { background: #EF4444; }
.wl-flow-dot[data-status="neutral"] { background: var(--wl-muted); }

.wl-flow-idx {
  font-family: var(--wl-font-mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--wl-muted);
}

.wl-flow-time {
  font-family: var(--wl-font-mono);
  font-size: 10.5px;
  color: var(--wl-muted);
}

.wl-flow-label {
  font-size: 12.8px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--wl-text-strong);
  overflow-wrap: anywhere;
}

.wl-flow-caption {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--wl-text-secondary);
}

.wl-flow-thumb {
  width: 100%;
  height: 52px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--wl-border);
  margin-top: auto;
  display: block;
}

/* ---------------- 12. Narrative 正文概述块 ---------------- */

.wl-narrative-body {
  font-size: 14.5px;
  line-height: 1.75;
  color: var(--wl-text);
}

/* ---------------- 2. Summary Cards 指标卡行 ---------------- */

.wl-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(156px, 1fr));
  gap: 12px;
}

.wl-metric-card {
  position: relative;
  overflow: hidden;
  background: var(--wl-card);
  border: 1px solid var(--wl-border);
  border-radius: 12px;
  box-shadow: var(--wl-shadow);
  padding: 15px 16px 14px;
}

.wl-metric-card::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: var(--wl-brand);
}

.wl-metric-card[data-tone="success"]::before { background: var(--wl-success); }
.wl-metric-card[data-tone="warning"]::before { background: var(--wl-warning); }
.wl-metric-card[data-tone="danger"]::before { background: var(--wl-danger); }
.wl-metric-card[data-tone="neutral"]::before { background: var(--wl-muted); }

.wl-metric-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--wl-muted);
  margin-bottom: 5px;
}

.wl-metric-value {
  font-family: var(--wl-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 21px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--wl-text-strong);
  letter-spacing: -0.02em;
}

.wl-metric-note {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--wl-text-secondary);
}

/* ---------------- 3. Callout 语义高亮结论盒 ---------------- */

.wl-callout {
  border-radius: 12px;
  border: 1px solid var(--wl-brand-border);
  border-left: 4px solid var(--wl-brand);
  background: var(--wl-brand-soft);
  padding: 15px 18px;
}

.wl-callout[data-tone="success"] {
  border-color: var(--wl-success-border);
  border-left-color: var(--wl-success);
  background: var(--wl-success-soft);
}

.wl-callout[data-tone="warning"] {
  border-color: var(--wl-warning-border);
  border-left-color: var(--wl-warning);
  background: var(--wl-warning-soft);
}

.wl-callout[data-tone="danger"] {
  border-color: var(--wl-danger-border);
  border-left-color: var(--wl-danger);
  background: var(--wl-danger-soft);
}

.wl-callout-title {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 700;
  color: var(--wl-text-strong);
  display: flex;
  align-items: center;
  gap: 8px;
}

.wl-callout-icon {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--wl-brand);
  color: #FFFFFF;
}

.wl-callout-icon .wl-ico {
  width: 13px;
  height: 13px;
}

.wl-callout[data-tone="success"] .wl-callout-icon { background: var(--wl-success); }
.wl-callout[data-tone="warning"] .wl-callout-icon { background: var(--wl-warning); color: #0F172A; }
.wl-callout[data-tone="danger"] .wl-callout-icon { background: var(--wl-danger); }

.wl-callout-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--wl-text);
}

/* ---------------- 4. Step Timeline（极简无套娃边框版） ---------------- */

.wl-timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.wl-step {
  position: relative;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 12px;
}

@media (min-width: 640px) {
  .wl-step {
    gap: 16px;
  }
}

.wl-step:not(:last-child)::before {
  content: "";
  position: absolute;
  left: 13px;
  top: 32px;
  bottom: -24px;
  width: 2px;
  background: var(--wl-border);
}

.wl-step-num {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--wl-brand);
  color: #FFFFFF;
  font-family: var(--wl-font-mono);
  font-size: 12.5px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 0 0 4px var(--wl-card);
  position: relative;
  z-index: 1;
}

.wl-step[data-status="fail"] .wl-step-num { background: var(--wl-danger); }
.wl-step[data-status="warn"] .wl-step-num { background: var(--wl-warning); color: #0F172A; }
.wl-step[data-status="ok"] .wl-step-num { background: var(--wl-brand); }

.wl-step-content {
  min-width: 0;
  padding: 2px 0 18px;
  border-bottom: 1px solid var(--wl-border);
}

.wl-step:last-child .wl-step-content {
  padding-bottom: 0;
  border-bottom: none;
}

.wl-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.wl-step-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}

.wl-action-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
  background: var(--wl-brand-soft);
  color: var(--wl-brand);
}

.wl-action-tag .wl-ico {
  width: 12px;
  height: 12px;
}

.wl-action-tag[data-action-type="input"] {
  background: rgba(139, 92, 246, 0.12);
  color: #7C3AED;
}
[data-theme="dark"] .wl-action-tag[data-action-type="input"] { color: #C4B5FD; }

.wl-action-tag[data-action-type="navigate"] {
  background: var(--wl-surface-2);
  color: var(--wl-text-secondary);
}

.wl-action-tag[data-action-type="error"] {
  background: var(--wl-danger-soft);
  color: var(--wl-danger-text);
}

.wl-action-tag[data-action-type="verify"] {
  background: var(--wl-success-soft);
  color: var(--wl-success-text);
}

.wl-step-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--wl-text-strong);
  line-height: 1.35;
}

.wl-time-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border-strong);
  font-family: var(--wl-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--wl-muted);
  flex-shrink: 0;
}

button.wl-time-pill {
  cursor: pointer;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;
}

button.wl-time-pill:hover {
  border-color: var(--wl-brand);
  color: var(--wl-brand);
  background: var(--wl-brand-soft);
}

.wl-step-desc {
  margin: 7px 0 0;
  font-size: 14px;
  color: var(--wl-text);
}

.wl-step-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}

.wl-step-expected {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--wl-success-soft);
  border: 1px solid var(--wl-success-border);
  font-size: 13px;
  color: var(--wl-text);
}

.wl-step-expected strong {
  color: var(--wl-success-text);
}

.wl-step-actual {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--wl-danger-soft);
  border: 1px solid var(--wl-danger-border);
  font-size: 13px;
  color: var(--wl-text);
}

.wl-step-actual strong {
  color: var(--wl-danger-text);
}

.wl-locator-fold {
  margin-top: 10px;
  border-radius: 8px;
}

.wl-locator-fold summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border-strong);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--wl-muted);
  cursor: pointer;
  list-style: none;
}

.wl-locator-fold summary::-webkit-details-marker {
  display: none;
}

.wl-locator-code {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border);
  font-family: var(--wl-font-mono);
  font-size: 12px;
  overflow-x: auto;
  color: var(--wl-text-strong);
}

/* ---------------- 截图容器、声明式正圆聚光与特写放大镜 ---------------- */

.wl-figure {
  margin: 12px 0 0;
}

.wl-shot-stage {
  display: block;
  min-width: 0;
}

@media (min-width: 640px) {
  .wl-shot-stage.has-loupe {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 196px;
    gap: 12px;
    align-items: start;
  }
}

.wl-shot-btn {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 0;
  border: 1px solid var(--wl-border-strong);
  border-radius: 11px;
  overflow: hidden;
  background: var(--wl-surface-2);
  cursor: zoom-in;
  transition: box-shadow 160ms ease, border-color 160ms ease;
}

.wl-shot-btn:hover {
  border-color: var(--wl-brand);
  box-shadow: var(--wl-shadow-hover);
}

.wl-shot-btn:focus-visible {
  outline: 2px solid var(--wl-brand);
  outline-offset: 2px;
}

/* 紧贴图片实际像素区域的画布，确保百分比定位 100% 精准零偏移 */
.wl-shot-canvas {
  position: relative;
  display: inline-block;
  max-width: 100%;
  line-height: 0;
}

.wl-shot-canvas img {
  display: block;
  max-width: 100%;
  width: auto;
  height: auto;
  max-height: 540px;
}

.wl-focus-rect {
  position: absolute;
  border: 2px solid #E11D48;
  background: rgba(225, 29, 72, 0.08);
  border-radius: 7px;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 0 5px rgba(225, 29, 72, 0.22);
  pointer-events: none;
  z-index: 2;
  transition: opacity 150ms ease;
}

.wl-focus-pin {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 3;
  transition: opacity 150ms ease;
}

.wl-focus-pulse {
  position: absolute;
  inset: -4px;
  border-radius: 999px;
  background: rgba(225, 29, 72, 0.24);
  border: 1.5px solid rgba(225, 29, 72, 0.55);
}

.wl-focus-dot {
  position: relative;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: #E11D48;
  color: #FFFFFF;
  border: 2px solid #FFFFFF;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.4);
  font-family: var(--wl-font-mono);
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.wl-shot-zoom-hint {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.76);
  color: #F8FAFC;
  font-size: 11px;
  font-weight: 500;
  opacity: 0.88;
  transition: opacity 140ms ease, transform 140ms ease;
  pointer-events: none;
}

.wl-shot-zoom-hint .wl-ico {
  width: 12px;
  height: 12px;
}

.wl-shot-btn:hover .wl-shot-zoom-hint {
  opacity: 1;
  transform: scale(1.03);
}

/* 局部特写放大镜（窄屏 < 560px 自动隐藏，桌面端清晰并排） */
.wl-zoom-loupe {
  display: none;
  flex-direction: column;
  gap: 6px;
  padding: 9px;
  border-radius: 11px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border-strong);
  box-shadow: var(--wl-shadow);
}

@media (min-width: 560px) {
  .wl-zoom-loupe {
    display: flex;
    margin-top: 10px;
  }
}

@media (min-width: 640px) {
  .wl-shot-stage.has-loupe .wl-zoom-loupe {
    margin-top: 0;
  }
}

.wl-loupe-tag {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--wl-brand);
}

.wl-loupe-window {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border-radius: 7px;
  border: 1px solid var(--wl-brand-border);
  background: var(--wl-card);
}

.wl-loupe-window img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.wl-loupe-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--wl-text-strong);
  line-height: 1.35;
}

.wl-figcaption {
  margin-top: 7px;
  font-size: 12.2px;
  color: var(--wl-muted);
}

/* ---------------- 5. Issue Card 问题诊断卡 ---------------- */

.wl-issue {
  position: relative;
  overflow: hidden;
  background: var(--wl-card);
  border: 1px solid var(--wl-border);
  border-left: 4px solid var(--wl-danger);
  border-radius: 14px;
  box-shadow: var(--wl-shadow);
  padding: 18px 20px;
}

.wl-issue[data-severity="blocker"] { border-left-color: var(--wl-danger); }
.wl-issue[data-severity="high"] { border-left-color: var(--wl-high); }
.wl-issue[data-severity="medium"] { border-left-color: var(--wl-warning); }
.wl-issue[data-severity="low"] { border-left-color: var(--wl-brand); }

.wl-issue-head {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.wl-severity-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.wl-severity-pill[data-severity="blocker"] {
  background: var(--wl-danger-soft);
  color: var(--wl-danger-text);
  border: 1px solid var(--wl-danger-border);
}

.wl-severity-pill[data-severity="high"] {
  background: var(--wl-high-soft);
  color: var(--wl-high-text);
  border: 1px solid var(--wl-high-border);
}

.wl-severity-pill[data-severity="medium"] {
  background: var(--wl-warning-soft);
  color: var(--wl-warning-text);
  border: 1px solid var(--wl-warning-border);
}

.wl-severity-pill[data-severity="low"] {
  background: var(--wl-brand-soft);
  color: var(--wl-brand);
  border: 1px solid var(--wl-brand-border);
}

.wl-issue-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--wl-text-strong);
  flex: 1;
  min-width: 160px;
}

.wl-issue-summary {
  margin: 10px 0 0;
  font-size: 14px;
  color: var(--wl-text);
}

.wl-issue-impact {
  margin-top: 10px;
  padding: 9px 13px;
  border-radius: 9px;
  background: var(--wl-warning-soft);
  border: 1px solid var(--wl-warning-border);
  font-size: 13.2px;
  color: var(--wl-text);
}

.wl-issue-impact strong {
  color: var(--wl-warning-text);
}

.wl-issue-repro {
  margin-top: 12px;
  padding: 11px 14px;
  border-radius: 10px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border);
}

.wl-issue-repro-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--wl-muted);
  margin-bottom: 6px;
}

.wl-issue-repro ol {
  margin: 0;
  padding-left: 18px;
  font-size: 13.2px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wl-issue-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.wl-issue-gallery .wl-figure {
  margin: 0;
}

.wl-ea-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
  margin-top: 12px;
}

.wl-ea-box {
  border-radius: 10px;
  padding: 11px 13px;
  font-size: 13.5px;
}

.wl-ea-box[data-kind="expected"] {
  background: var(--wl-success-soft);
  border: 1px solid var(--wl-success-border);
}

.wl-ea-box[data-kind="actual"] {
  background: var(--wl-danger-soft);
  border: 1px solid var(--wl-danger-border);
}

.wl-ea-label {
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.03em;
  margin-bottom: 4px;
}

.wl-ea-box[data-kind="expected"] .wl-ea-label { color: var(--wl-success-text); }
.wl-ea-box[data-kind="actual"] .wl-ea-label { color: var(--wl-danger-text); }

.wl-issue-suggestion {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--wl-brand-soft);
  border: 1px solid var(--wl-brand-border);
  font-size: 13.5px;
}

.wl-issue-suggestion strong {
  color: var(--wl-brand);
}

.wl-issue-quote {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--wl-surface-2);
  border-left: 3px solid var(--wl-muted);
  font-size: 13.5px;
  color: var(--wl-text-secondary);
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

/* 技术线索默认折叠抽屉 */
.wl-tech-drawer {
  margin-top: 14px;
  border: 1px solid var(--wl-border);
  border-radius: 10px;
  background: var(--wl-surface-2);
  overflow: hidden;
}

.wl-tech-drawer > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 14px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wl-text-secondary);
  cursor: pointer;
  list-style: none;
  user-select: none;
}

.wl-tech-drawer > summary::-webkit-details-marker {
  display: none;
}

.wl-tech-drawer > summary::after {
  content: "展开";
  font-size: 11.5px;
  font-weight: 500;
  color: var(--wl-muted);
}

.wl-tech-drawer[open] > summary::after {
  content: "收起";
}

.wl-tech-body {
  padding: 12px 14px 14px;
  border-top: 1px solid var(--wl-border);
  display: grid;
  gap: 8px;
}

.wl-tech-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  font-size: 12.5px;
  align-items: baseline;
}

@media (min-width: 520px) {
  .wl-tech-row {
    grid-template-columns: 88px minmax(0, 1fr);
    gap: 8px;
  }
}

.wl-tech-key {
  color: var(--wl-muted);
  font-weight: 600;
}

.wl-tech-val {
  font-family: var(--wl-font-mono);
  font-size: 12px;
  color: var(--wl-text-strong);
  word-break: break-all;
}

/* ---------------- 6. Before / After 双态对比 + 交互滑块 ---------------- */

.wl-compare-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 14px;
}

.wl-compare-panel {
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border);
  border-radius: 12px;
  padding: 14px;
  min-width: 0;
}

.wl-compare-label {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--wl-card);
  border: 1px solid var(--wl-border-strong);
  font-size: 12px;
  font-weight: 700;
  color: var(--wl-text-strong);
  margin-bottom: 8px;
}

.wl-compare-desc {
  margin: 0;
  font-size: 13.5px;
  color: var(--wl-text-secondary);
}

.wl-ba-slider-wrap {
  display: none;
}

[data-ba-mode="slider"] .wl-compare-grid {
  display: none;
}

[data-ba-mode="slider"] .wl-ba-slider-wrap {
  display: block;
}

.wl-ba-slider {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--wl-border-strong);
  background: var(--wl-surface-2);
  user-select: none;
}

.wl-ba-base,
.wl-ba-overlay img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 520px;
  object-fit: contain;
}

.wl-ba-overlay {
  position: absolute;
  inset: 0;
  clip-path: inset(0 calc(100% - var(--pos, 50%)) 0 0);
}

.wl-ba-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  left: var(--pos, 50%);
  width: 2px;
  background: #FFFFFF;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.35), 0 0 12px rgba(15, 23, 42, 0.45);
  pointer-events: none;
}

.wl-ba-handle {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 30px;
  height: 30px;
  border-radius: 999px;
  background: var(--wl-brand);
  color: #FFFFFF;
  border: 2px solid #FFFFFF;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.4);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
}

.wl-ba-tag {
  position: absolute;
  bottom: 10px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(4px);
  color: #F8FAFC;
  font-size: 11px;
  font-weight: 600;
  pointer-events: none;
}

.wl-ba-tag-left { left: 10px; }
.wl-ba-tag-right { right: 10px; }

.wl-ba-range {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: ew-resize;
}

.wl-ba-captions {
  margin-top: 10px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 8px;
  font-size: 12.5px;
  color: var(--wl-text-secondary);
}

/* ---------------- 7. Comparison Table 现代规格对比表 ---------------- */

.wl-table-wrap {
  overflow-x: auto;
  max-inline-size: 100%;
  border: 1px solid var(--wl-border);
  border-radius: 10px;
}

.wl-table-wrap:focus-visible {
  outline: 2px solid var(--wl-brand);
  outline-offset: 2px;
}

.wl-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  text-align: left;
}

.wl-table th {
  background: var(--wl-surface-2);
  color: var(--wl-text-strong);
  font-weight: 700;
  font-size: 12.5px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--wl-border-strong);
  white-space: nowrap;
}

.wl-table td {
  padding: 10px 14px;
  border-bottom: 1px solid var(--wl-border);
  color: var(--wl-text);
  vertical-align: top;
}

.wl-table tbody tr:last-child td {
  border-bottom: none;
}

.wl-table tbody tr:hover td {
  background: var(--wl-surface-2);
}

/* ---------------- 8. Code Evidence 深色等宽代码证据卡 ---------------- */

.wl-code-card {
  background: #0D1117;
  color: #E6EDF3;
  border: 1px solid rgba(248, 250, 252, 0.12);
  border-radius: 14px;
  box-shadow: var(--wl-shadow);
  overflow: hidden;
}

.wl-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: #161B22;
  border-bottom: 1px solid rgba(248, 250, 252, 0.08);
}

.wl-code-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.wl-code-lang {
  display: inline-flex;
  padding: 1px 7px;
  border-radius: 5px;
  background: rgba(59, 130, 246, 0.2);
  color: #93C5FD;
  font-family: var(--wl-font-mono);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  flex-shrink: 0;
}

.wl-code-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #F1F5F9;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wl-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(248, 250, 252, 0.16);
  background: rgba(248, 250, 252, 0.06);
  color: #CBD5E1;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 140ms ease, color 140ms ease;
}

.wl-copy-btn:hover {
  background: rgba(248, 250, 252, 0.14);
  color: #FFFFFF;
}

.wl-code-pre {
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  font-family: var(--wl-font-mono);
  font-size: 12.8px;
  line-height: 1.6;
  color: #E6EDF3;
}

/* ---------------- 9. Quote Highlight 原话引用块 ---------------- */

.wl-quote-card {
  position: relative;
  background: var(--wl-card);
  border: 1px solid var(--wl-border);
  border-left: 4px solid var(--wl-brand);
  border-radius: 14px;
  box-shadow: var(--wl-shadow);
  padding: 18px 20px;
}

.wl-quote-text {
  margin: 0;
  font-size: 15.2px;
  font-weight: 500;
  line-height: 1.7;
  color: var(--wl-text-strong);
}

.wl-quote-foot {
  margin-top: 10px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--wl-text-secondary);
}

/* ---------------- 10. Action Checklist 可勾选行动清单 ---------------- */

.wl-checklist-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.wl-checklist-head .wl-section-heading {
  margin: 0;
}

.wl-checklist-progress {
  font-family: var(--wl-font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--wl-muted);
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--wl-surface-2);
}

.wl-progress-track {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: var(--wl-surface-2);
  overflow: hidden;
  margin-bottom: 12px;
}

.wl-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: var(--wl-brand);
  transition: width 200ms ease;
}

.wl-checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wl-check-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--wl-surface-2);
  border: 1px solid var(--wl-border);
  cursor: pointer;
  transition: background 140ms ease, opacity 140ms ease;
}

.wl-check-item:hover {
  border-color: var(--wl-border-strong);
}

.wl-check-item input[type="checkbox"] {
  margin-top: 3px;
  width: 16px;
  height: 16px;
  accent-color: var(--wl-brand);
  cursor: pointer;
  flex-shrink: 0;
}

.wl-check-content {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
  min-width: 0;
}

.wl-check-text {
  font-size: 13.8px;
  color: var(--wl-text);
  transition: color 140ms ease;
}

.wl-check-item.is-checked {
  opacity: 0.65;
}

.wl-check-item.is-checked .wl-check-text {
  text-decoration: line-through;
  color: var(--wl-muted);
}

.wl-priority {
  display: inline-flex;
  padding: 1px 7px;
  border-radius: 5px;
  font-family: var(--wl-font-mono);
  font-size: 11px;
  font-weight: 700;
}

.wl-priority[data-priority="P0"] {
  background: var(--wl-danger-soft);
  color: var(--wl-danger-text);
  border: 1px solid var(--wl-danger-border);
}

.wl-priority[data-priority="P1"] {
  background: var(--wl-warning-soft);
  color: var(--wl-warning-text);
  border: 1px solid var(--wl-warning-border);
}

.wl-priority[data-priority="P2"] {
  background: var(--wl-brand-soft);
  color: var(--wl-brand);
  border: 1px solid var(--wl-brand-border);
}

.wl-owner {
  display: inline-flex;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--wl-card);
  border: 1px solid var(--wl-border-strong);
  font-size: 11px;
  font-weight: 500;
  color: var(--wl-text-secondary);
}

/* ---------------- AI 编程 / 测试交接提示词面板 ---------------- */

.wl-ai-card {
  background: var(--wl-card);
  border: 1px solid var(--wl-brand-border);
  border-radius: 16px;
  box-shadow: var(--wl-shadow);
  overflow: hidden;
}

.wl-ai-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 16px 20px;
  background: var(--wl-hero-glow), var(--wl-card);
  border-bottom: 1px solid var(--wl-border);
}

.wl-ai-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.wl-ai-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--wl-text-strong);
  display: flex;
  align-items: center;
  gap: 7px;
}

.wl-ai-stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--wl-font-mono);
  font-size: 11.5px;
  color: var(--wl-muted);
}

.wl-ai-pre {
  margin: 0;
  padding: 18px 20px;
  max-height: 68vh;
  overflow: auto;
  background: var(--wl-surface-2);
  color: var(--wl-text);
  font-family: var(--wl-font-mono);
  font-size: 12.6px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.wl-ai-footer {
  padding: 12px 20px;
  border-top: 1px solid var(--wl-border);
  font-size: 12.2px;
  color: var(--wl-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

/* ---------------- 可选原始截图附录 ---------------- */

.wl-raw-appendix {
  border: 1px solid var(--wl-border);
  border-radius: 14px;
  background: var(--wl-card);
  padding: 14px 18px;
}

.wl-raw-appendix > summary {
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--wl-text-secondary);
}

.wl-raw-grid {
  margin-top: 14px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

/* ---------------- 升级高清灯箱 Modal ---------------- */

dialog#screenshot-lightbox {
  padding: 0;
  border: 1px solid rgba(248, 250, 252, 0.16);
  border-radius: 16px;
  background: #0B1120;
  color: #F8FAFC;
  max-width: min(95vw, 1280px);
  max-height: 92vh;
  width: min(94vw, 1120px);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6);
}

dialog#screenshot-lightbox:modal {
  overscroll-behavior: contain;
}

dialog#screenshot-lightbox::backdrop {
  background: rgba(8, 11, 18, 0.86);
  backdrop-filter: blur(6px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.wl-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(248, 250, 252, 0.1);
}

.wl-lightbox-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.wl-lightbox-counter {
  font-family: var(--wl-font-mono);
  font-size: 11.5px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.2);
  color: #93C5FD;
  flex-shrink: 0;
}

.wl-lightbox-caption {
  font-size: 13px;
  color: #E2E8F0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wl-lightbox-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.wl-lightbox-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgba(248, 250, 252, 0.18);
  background: rgba(248, 250, 252, 0.08);
  color: #F8FAFC;
  border-radius: 8px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.wl-lightbox-btn:hover {
  background: rgba(248, 250, 252, 0.16);
}

.wl-lightbox-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.wl-lightbox-stage {
  padding: 16px;
  max-height: calc(92vh - 56px);
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
}

.wl-lightbox-canvas {
  position: relative;
  display: inline-block;
  line-height: 0;
}

.wl-lightbox-stage img {
  display: block;
  max-width: 100%;
  max-height: 76vh;
  width: auto;
  height: auto;
  border-radius: 8px;
}

dialog#screenshot-lightbox[data-zoom="actual"] .wl-lightbox-stage {
  align-items: flex-start;
  justify-content: flex-start;
}

dialog#screenshot-lightbox[data-zoom="actual"] .wl-lightbox-stage img {
  max-width: none;
  max-height: none;
}

dialog#screenshot-lightbox[data-hide-annotations="true"] .wl-focus-pin,
dialog#screenshot-lightbox[data-hide-annotations="true"] .wl-focus-rect {
  opacity: 0;
}

.wl-footer {
  margin-top: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--wl-border);
  font-size: 12px;
  color: var(--wl-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

/* ---------------- 打印 / 导出 PDF 优化 ---------------- */

@media print {
  :root,
  [data-theme="dark"],
  [data-theme="light"] {
    --wl-bg: #FFFFFF;
    --wl-card: #FFFFFF;
    --wl-surface-2: #F8FAFC;
    --wl-text-strong: #0F172A;
    --wl-text: #1E293B;
    --wl-text-secondary: #475569;
    --wl-muted: #64748B;
    --wl-border: #CBD5E1;
    --wl-border-strong: #94A3B8;
    --wl-shadow: none;
  }

  .wl-topbar,
  .wl-mobile-toc,
  .wl-inline-controls,
  .wl-toc,
  .wl-shot-zoom-hint,
  .wl-copy-btn,
  .wl-ba-mode-btn,
  dialog#screenshot-lightbox {
    display: none !important;
  }

  .wl-shell {
    display: block;
    padding: 0;
    max-width: 100%;
  }

  .wl-main {
    max-width: 100%;
  }

  /* 仅对单个原子卡片防跨页撕裂，绝不对整个 step_timeline 设置 break-inside: avoid */
  .wl-hero,
  .wl-step,
  .wl-issue,
  .wl-callout,
  .wl-metric-card,
  .wl-figure,
  .wl-quote-card,
  .wl-flow-node {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .wl-code-card,
  .wl-code-header,
  .wl-code-pre {
    background: #F8FAFC !important;
    color: #0F172A !important;
    border-color: #CBD5E1 !important;
  }

  .wl-code-title {
    color: #0F172A !important;
  }

  .wl-code-lang {
    background: #E2E8F0 !important;
    color: #1E293B !important;
  }
}
`;

import { escapeReportHtml as escapeHtml } from '../shared/reportMarkdown';
import type { ScreenshotVisualAnchor } from '../storage/db';
import { REPORT_CSS } from './reportCss';
import {
  collectReportScreenshotIds,
  getHeroBlock,
  type ActionChecklistBlock,
  type BeforeAfterBlock,
  type CalloutBlock,
  type CodeEvidenceBlock,
  type ComparisonTableBlock,
  type HeroBlock,
  type IssueCardBlock,
  type NarrativeBlock,
  type QuoteHighlightBlock,
  type ReportBlock,
  type ReportDocument,
  type ScreenshotFocus,
  type StepTimelineBlock,
  type SummaryCardsBlock,
  type VisualFlowBlock,
} from './schema';
import { buildAiHandoffMarkdown } from './toAiHandoff';

export interface ReportScreenshotAsset {
  id: string;
  aliases?: string[];
  fileName?: string;
  timestampMs?: number;
  width?: number;
  height?: number;
  dataUrl: string;
  visualAnchor?: ScreenshotVisualAnchor;
}

export interface ReportSessionMeta {
  url?: string;
  viewport?: string;
  framework?: string;
  durationLabel?: string;
}

export interface RenderHtmlReportOptions {
  report: ReportDocument;
  screenshots: ReportScreenshotAsset[];
  sessionMeta?: ReportSessionMeta;
  aiHandoffMarkdown?: string;
  initialTheme?: 'light' | 'dark';
  initialAudience?: 'reader' | 'engineer' | 'ai';
  /** 侧边栏 iframe 预览时设为 true，隐藏 iframe 内重复顶栏 */
  hideTopbar?: boolean;
  /** 仅当整份报告 0 张配图且用户显式勾选时，在底部加入默认折叠的原始截图附录。 */
  includeAllRawScreenshots?: boolean;
  /** 默认 true（单文件离线下载内置交互脚本）；扩展内 iframe 渲染设为 false 并由 reportRuntime.ts 绑定。 */
  includeScript?: boolean;
}

const TRUSTED_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

const SEVERITY_LABELS: Record<IssueCardBlock['severity'], string> = {
  blocker: '阻断 Blocker',
  high: '严重 High',
  medium: '中等 Medium',
  low: '建议 Low',
};

const ACTION_TYPE_META: Record<
  NonNullable<StepTimelineBlock['steps'][number]['actionType']>,
  { label: string; icon: keyof typeof ICONS }
> = {
  click: { label: '点击', icon: 'click' },
  input: { label: '输入', icon: 'keyboard' },
  navigate: { label: '跳转', icon: 'globe' },
  error: { label: '异常', icon: 'alert' },
  verify: { label: '核验', icon: 'check' },
};

const svgIcon = (body: string) =>
  `<svg class="wl-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  info: svgIcon('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
  check: svgIcon('<path d="M20 6 9 17l-5-5"/>'),
  alert: svgIcon('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>'),
  xCircle: svgIcon('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
  zoomIn: svgIcon('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/>'),
  copy: svgIcon('<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>'),
  sun: svgIcon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>'),
  moon: svgIcon('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
  code: svgIcon('<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>'),
  sparkles: svgIcon('<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/>'),
  printer: svgIcon('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/>'),
  click: svgIcon('<path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>'),
  keyboard: svgIcon('<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.001"/><path d="M10 8h.001"/><path d="M14 8h.001"/><path d="M18 8h.001"/><path d="M8 12h.001"/><path d="M12 12h.001"/><path d="M16 12h.001"/><path d="M7 16h10"/>'),
  globe: svgIcon('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>'),
  chevronLeft: svgIcon('<path d="m15 18-6-6 6-6"/>'),
  chevronRight: svgIcon('<path d="m9 18 6-6-6-6"/>'),
  eye: svgIcon('<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>'),
} as const;

const CALLOUT_ICONS: Record<CalloutBlock['tone'], string> = {
  info: ICONS.info,
  success: ICONS.check,
  warning: ICONS.alert,
  danger: ICONS.xCircle,
};

/** 行内安全 Markdown：代码、粗体、斜体、白名单 http(s) 链接，先严格转义 HTML 防 XSS。 */
function renderInlineText(raw: string): string {
  const escaped = escapeHtml(raw);
  const tokens: string[] = [];
  const stash = (html: string) => {
    const token = `\u0000TOK${tokens.length}\u0000`;
    tokens.push(html);
    return token;
  };

  let text = escaped.replace(/`([^`\n]+)`/g, (_match, code: string) => stash(`<code>${code}</code>`));

  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, url: string) => {
      if (/^https?:\/\//i.test(url)) {
        return stash(
          `<a class="wl-rich-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`,
        );
      }
      return label;
    },
  );

  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  const restored = text.replace(
    // eslint-disable-next-line no-control-regex
    /\u0000TOK(\d+)\u0000/g,
    (_match, index: string) => tokens[Number(index)] ?? '',
  );
  return restored.replace(/\r?\n/g, '<br>');
}

/** 块级 + 行内安全 Markdown 渲染器（支持段落、无序列表、有序列表及行内语法）。 */
export function renderRichText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const chunks = trimmed.split(/\r?\n\s*\r?\n/);
  return chunks
    .map((chunk) => {
      const lines = chunk
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length === 0) return '';
      if (lines.every((line) => /^[-*]\s+/.test(line))) {
        const items = lines
          .map((line) => `<li>${renderInlineText(line.replace(/^[-*]\s+/, ''))}</li>`)
          .join('');
        return `<ul class="wl-rich-list">${items}</ul>`;
      }
      if (lines.every((line) => /^\d+\.\s+/.test(line))) {
        const items = lines
          .map((line) => `<li>${renderInlineText(line.replace(/^\d+\.\s+/, ''))}</li>`)
          .join('');
        return `<ol class="wl-rich-list">${items}</ol>`;
      }
      return `<p class="wl-rich-p">${renderInlineText(lines.join('\n'))}</p>`;
    })
    .filter(Boolean)
    .join('');
}

function buildScreenshotLookup(
  screenshots: ReportScreenshotAsset[],
): Map<string, ReportScreenshotAsset> {
  const lookup = new Map<string, ReportScreenshotAsset>();
  for (const shot of screenshots) {
    if (!TRUSTED_DATA_IMAGE_RE.test(shot.dataUrl)) continue;
    lookup.set(shot.id, shot);
    for (const alias of shot.aliases ?? []) {
      if (!lookup.has(alias)) lookup.set(alias, shot);
    }
  }
  return lookup;
}

function clampPct(value: number): string {
  const pct = Math.min(100, Math.max(0, value * 100));
  return `${pct.toFixed(2)}%`;
}

function resolveEffectiveFocus(
  explicitFocus: ScreenshotFocus | undefined,
  shot: ReportScreenshotAsset,
  defaultPinNumber?: number,
): ScreenshotFocus | undefined {
  if (explicitFocus) {
    return {
      ...explicitFocus,
      pinNumber: explicitFocus.pinNumber ?? defaultPinNumber,
      pinLabel: explicitFocus.pinLabel ?? shot.visualAnchor?.label,
    };
  }
  if (shot.visualAnchor) {
    return {
      nx: shot.visualAnchor.nx,
      ny: shot.visualAnchor.ny,
      box: shot.visualAnchor.box,
      pinNumber: defaultPinNumber,
      pinLabel: shot.visualAnchor.label,
    };
  }
  return undefined;
}

interface RenderContext {
  lookup: Map<string, ReportScreenshotAsset>;
  renderedCount: { value: number };
  lightboxIndex: { value: number };
  blockIdToAnchor: Map<string, string>;
  engineerOpenAttr: string;
}

function renderFocusOverlayHtml(focus: ScreenshotFocus | undefined): string {
  if (!focus) return '';
  const rectHtml = focus.box
    ? `<span class="wl-focus-rect" style="left:${clampPct(focus.box.x)};top:${clampPct(focus.box.y)};width:${clampPct(focus.box.w)};height:${clampPct(focus.box.h)};" aria-hidden="true"></span>`
    : '';
  const pinContent = focus.pinNumber !== undefined ? String(focus.pinNumber) : '•';
  const pinHtml = `<span class="wl-focus-pin" style="left:${clampPct(focus.nx)};top:${clampPct(focus.ny)};" aria-hidden="true"><span class="wl-focus-pulse"></span><span class="wl-focus-dot">${escapeHtml(pinContent)}</span></span>`;
  return `${rectHtml}${pinHtml}`;
}

function renderFigure(
  screenshotId: string | undefined,
  caption: string | undefined,
  fallbackAlt: string,
  ctx: RenderContext,
  options?: { focus?: ScreenshotFocus; defaultPinNumber?: number },
): string {
  if (!screenshotId) return '';
  const shot = ctx.lookup.get(screenshotId);
  if (!shot) return '';
  ctx.renderedCount.value += 1;
  const lbIndex = ctx.lightboxIndex.value++;
  const focus = resolveEffectiveFocus(options?.focus, shot, options?.defaultPinNumber);
  const alt = caption || focus?.pinLabel || fallbackAlt;
  const sizeAttrs =
    shot.width && shot.height
      ? ` width="${Number(shot.width)}" height="${Number(shot.height)}"`
      : '';
  const overlayHtml = renderFocusOverlayHtml(focus);
  const focusAttr = focus ? ` data-lightbox-focus="${escapeHtml(JSON.stringify(focus))}"` : '';

  // 局部特写放大镜：仅当 focus.box 存在且 box.w < 0.28 && box.h < 0.28 时渲染
  const showLoupe = Boolean(
    focus?.box &&
      focus.box.w > 0 &&
      focus.box.h > 0 &&
      focus.box.w < 0.28 &&
      focus.box.h < 0.28,
  );
  let loupeHtml = '';
  if (showLoupe && focus?.box) {
    const scale = 2.6;
    const cx = Math.min(95, Math.max(5, (focus.box.x + focus.box.w / 2) * 100));
    const cy = Math.min(95, Math.max(5, (focus.box.y + focus.box.h / 2) * 100));
    const minOffset = (1 - scale) * 100;
    const tx = Math.min(0, Math.max(minOffset, 50 - scale * cx));
    const ty = Math.min(0, Math.max(minOffset, 50 - scale * cy));
    const loupeLabel = focus.pinLabel || caption || '关键交互部位';
    loupeHtml = `<div class="wl-zoom-loupe" aria-label="操作部位局部特写">
      <span class="wl-loupe-tag">操作区域放大</span>
      <div class="wl-loupe-window">
        <img src="${escapeHtml(shot.dataUrl)}" alt="" style="transform-origin:0 0;transform:translate(${tx.toFixed(1)}%,${ty.toFixed(1)}%) scale(${scale});" loading="lazy">
      </div>
      <span class="wl-loupe-label">${escapeHtml(loupeLabel)}</span>
    </div>`;
  }

  return `<figure class="wl-figure" data-has-focus="${focus ? 'true' : 'false'}">
    <div class="wl-shot-stage${showLoupe ? ' has-loupe' : ''}">
      <button type="button" class="wl-shot-btn" data-lightbox-index="${lbIndex}" data-lightbox-src="${escapeHtml(shot.dataUrl)}" data-lightbox-alt="${escapeHtml(alt)}"${focusAttr} aria-label="放大查看：${escapeHtml(alt)}">
        <span class="wl-shot-canvas">
          <img src="${escapeHtml(shot.dataUrl)}" alt="${escapeHtml(alt)}"${sizeAttrs} loading="lazy">
          ${overlayHtml}
        </span>
        <span class="wl-shot-zoom-hint" aria-hidden="true">${ICONS.zoomIn}<span>放大查看</span></span>
      </button>
      ${loupeHtml}
    </div>
    ${caption ? `<figcaption class="wl-figcaption">${escapeHtml(caption)}</figcaption>` : ''}
  </figure>`;
}

function renderHero(block: HeroBlock, anchorId: string): string {
  const badge = block.badge
    ? `<span class="wl-badge" data-tone="${escapeHtml(block.badge.tone)}">${escapeHtml(block.badge.text)}</span>`
    : '';
  const metaHtml = block.meta.length
    ? `<div class="wl-hero-meta">${block.meta
        .map(
          (item) =>
            `<span class="wl-meta-pill"><span class="wl-meta-key">${escapeHtml(item.label)}</span><span class="wl-meta-val">${escapeHtml(item.value)}</span></span>`,
        )
        .join('')}</div>`
    : '';
  return `<header id="${anchorId}" class="wl-block wl-hero" data-block-type="hero">
    <div class="wl-hero-top">
      <span class="wl-hero-brand">${ICONS.sparkles}<span>Walkthrough Lens</span></span>
      ${badge}
    </div>
    <h1 class="wl-hero-title">${escapeHtml(block.title)}</h1>
    <p class="wl-hero-subtitle">${renderInlineText(block.subtitle)}</p>
    ${metaHtml}
  </header>`;
}

function renderVisualFlow(block: VisualFlowBlock, anchorId: string, ctx: RenderContext): string {
  const heading = block.heading
    ? `<h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>`
    : '';
  const nodesHtml = block.nodes
    .map((node, index) => {
      const targetAnchor = node.targetBlockId
        ? ctx.blockIdToAnchor.get(node.targetBlockId)
        : undefined;
      const shot = node.screenshotId ? ctx.lookup.get(node.screenshotId) : undefined;
      if (shot) ctx.renderedCount.value += 1;
      const thumbHtml = shot
        ? `<img class="wl-flow-thumb" src="${escapeHtml(shot.dataUrl)}" alt="" loading="lazy">`
        : '';
      const timeHtml = node.timestampLabel
        ? `<span class="wl-flow-time">${escapeHtml(node.timestampLabel)}</span>`
        : '';
      const captionHtml = node.caption
        ? `<span class="wl-flow-caption">${escapeHtml(node.caption)}</span>`
        : '';
      const inner = `<span class="wl-flow-node-head">
          <span class="wl-flow-status-wrap">
            <span class="wl-flow-dot" data-status="${escapeHtml(node.status)}"></span>
            <span class="wl-flow-idx">0${index + 1}</span>
          </span>
          ${timeHtml}
        </span>
        <span class="wl-flow-label">${escapeHtml(node.label)}</span>
        ${captionHtml}
        ${thumbHtml}`;
      const nodeEl = targetAnchor
        ? `<button type="button" class="wl-flow-node" data-status="${escapeHtml(node.status)}" data-flow-target="${escapeHtml(targetAnchor)}">${inner}</button>`
        : `<div class="wl-flow-node" data-status="${escapeHtml(node.status)}">${inner}</div>`;
      const arrow =
        index < block.nodes.length - 1
          ? `<span class="wl-flow-arrow" aria-hidden="true">${ICONS.chevronRight}</span>`
          : '';
      return `<div class="wl-flow-item">${nodeEl}${arrow}</div>`;
    })
    .join('');

  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="visual_flow">
    ${heading}
    <div class="wl-flow-track">${nodesHtml}</div>
  </section>`;
}

function renderNarrative(block: NarrativeBlock, anchorId: string): string {
  const heading = block.heading
    ? `<h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>`
    : '';
  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="narrative">
    ${heading}
    <div class="wl-narrative-body">${renderRichText(block.body)}</div>
  </section>`;
}

function renderSummaryCards(block: SummaryCardsBlock, anchorId: string): string {
  const heading = block.heading
    ? `<h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>`
    : '';
  const cards = block.cards
    .map(
      (card) => `<div class="wl-metric-card" data-tone="${escapeHtml(card.tone ?? 'brand')}">
        <div class="wl-metric-label">${escapeHtml(card.label)}</div>
        <div class="wl-metric-value">${escapeHtml(card.value)}</div>
        ${card.note ? `<div class="wl-metric-note">${renderInlineText(card.note)}</div>` : ''}
      </div>`,
    )
    .join('');
  return `<section id="${anchorId}" class="wl-block" data-block-type="summary_cards">
    ${heading}
    <div class="wl-summary-grid">${cards}</div>
  </section>`;
}

function renderCallout(block: CalloutBlock, anchorId: string): string {
  return `<section id="${anchorId}" class="wl-block wl-callout" data-block-type="callout" data-tone="${escapeHtml(block.tone)}">
    <h2 class="wl-callout-title"><span class="wl-callout-icon" aria-hidden="true">${CALLOUT_ICONS[block.tone]}</span><span>${escapeHtml(block.title)}</span></h2>
    <div class="wl-callout-body">${renderRichText(block.body)}</div>
  </section>`;
}

function renderStepTimeline(block: StepTimelineBlock, anchorId: string, ctx: RenderContext): string {
  const intro = block.intro
    ? `<p class="wl-section-intro">${renderInlineText(block.intro)}</p>`
    : '';
  const steps = block.steps
    .map((step) => {
      const actionMeta = step.actionType ? ACTION_TYPE_META[step.actionType] : undefined;
      const actionTag = actionMeta
        ? `<span class="wl-action-tag" data-action-type="${escapeHtml(step.actionType!)}">${ICONS[actionMeta.icon]}<span>${actionMeta.label}</span></span>`
        : '';
      let timeHtml = '';
      if (step.timestampMs !== undefined) {
        const label =
          step.timestampLabel ||
          `${String(Math.floor(step.timestampMs / 60000)).padStart(2, '0')}:${String(Math.floor((step.timestampMs % 60000) / 1000)).padStart(2, '0')}`;
        timeHtml = `<button type="button" class="wl-time-pill" data-seek-ms="${Number(step.timestampMs)}" title="跳转至录屏 ${escapeHtml(label)}">${escapeHtml(label)}</button>`;
      } else if (step.timestampLabel) {
        timeHtml = `<span class="wl-time-pill">${escapeHtml(step.timestampLabel)}</span>`;
      }
      const resultParts: string[] = [];
      if (step.expectedResult) {
        resultParts.push(
          `<div class="wl-step-expected"><strong>预期结果：</strong>${renderInlineText(step.expectedResult)}</div>`,
        );
      }
      if (step.actualResult) {
        resultParts.push(
          `<div class="wl-step-actual"><strong>实际结果：</strong>${renderInlineText(step.actualResult)}</div>`,
        );
      }
      const resultsHtml = resultParts.length
        ? `<div class="wl-step-results">${resultParts.join('')}</div>`
        : '';
      const locator = step.locator
        ? `<details class="wl-locator-fold"${ctx.engineerOpenAttr}><summary>${ICONS.code}<span>元素定位器</span></summary><div class="wl-locator-code">${escapeHtml(step.locator)}</div></details>`
        : '';
      const figure = renderFigure(
        step.screenshotId,
        step.screenshotCaption,
        `步骤 ${step.stepNumber}：${step.title}`,
        ctx,
        { focus: step.focus, defaultPinNumber: step.stepNumber },
      );
      const statusAttr = step.status ? ` data-status="${escapeHtml(step.status)}"` : '';
      return `<li class="wl-step"${statusAttr}>
        <div class="wl-step-num" aria-hidden="true">${Number(step.stepNumber)}</div>
        <div class="wl-step-content">
          <div class="wl-step-head">
            <div class="wl-step-title-group">
              ${actionTag}
              <h3 class="wl-step-title">${escapeHtml(step.title)}</h3>
            </div>
            ${timeHtml}
          </div>
          <div class="wl-step-desc">${renderRichText(step.description)}</div>
          ${resultsHtml}
          ${figure}
          ${locator}
        </div>
      </li>`;
    })
    .join('');

  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="step_timeline">
    <h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>
    ${intro}
    <ol class="wl-timeline">${steps}</ol>
  </section>`;
}

function renderIssueCard(block: IssueCardBlock, anchorId: string, ctx: RenderContext): string {
  const impactHtml = block.userImpact
    ? `<div class="wl-issue-impact"><strong>用户影响：</strong>${renderInlineText(block.userImpact)}</div>`
    : '';

  const eaBoxes: string[] = [];
  if (block.expected) {
    eaBoxes.push(
      `<div class="wl-ea-box" data-kind="expected"><div class="wl-ea-label">期望表现</div><div>${renderInlineText(block.expected)}</div></div>`,
    );
  }
  if (block.actual) {
    eaBoxes.push(
      `<div class="wl-ea-box" data-kind="actual"><div class="wl-ea-label">实际观察</div><div>${renderInlineText(block.actual)}</div></div>`,
    );
  }
  const eaHtml = eaBoxes.length ? `<div class="wl-ea-grid">${eaBoxes.join('')}</div>` : '';

  const reproHtml = block.reproSteps?.length
    ? `<div class="wl-issue-repro"><div class="wl-issue-repro-title">最短复现路径</div><ol>${block.reproSteps
        .map((step) => `<li>${renderInlineText(step)}</li>`)
        .join('')}</ol></div>`
    : '';

  const suggestionHtml = block.suggestion
    ? `<div class="wl-issue-suggestion"><strong>改进建议：</strong>${renderInlineText(block.suggestion)}</div>`
    : '';

  const quoteHtml = block.quote
    ? `<div class="wl-issue-quote"><span class="wl-time-pill">${escapeHtml(block.quote.timestampLabel)}</span><span>“${escapeHtml(block.quote.text)}”</span></div>`
    : '';

  const shotList: Array<{ id: string; caption?: string; focus?: ScreenshotFocus }> = [];
  const seenShotIds = new Set<string>();
  if (block.screenshotId) {
    seenShotIds.add(block.screenshotId);
    shotList.push({ id: block.screenshotId, focus: block.focus });
  }
  for (const s of block.screenshots ?? []) {
    if (seenShotIds.has(s.screenshotId)) continue;
    seenShotIds.add(s.screenshotId);
    shotList.push({ id: s.screenshotId, caption: s.caption, focus: s.focus });
  }

  let figuresHtml = '';
  if (shotList.length === 1) {
    const single = shotList[0]!;
    figuresHtml = renderFigure(single.id, single.caption, block.title, ctx, { focus: single.focus });
  } else if (shotList.length > 1) {
    const rendered = shotList
      .map((item, idx) =>
        renderFigure(item.id, item.caption, `${block.title}（画面 ${idx + 1}）`, ctx, {
          focus: item.focus,
          defaultPinNumber: idx + 1,
        }),
      )
      .filter(Boolean)
      .join('');
    if (rendered) figuresHtml = `<div class="wl-issue-gallery">${rendered}</div>`;
  }

  const techRows: string[] = [];
  const tech = block.techDetails;
  if (tech?.sourceLabel) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">证据来源</span><span><span class="wl-badge" data-tone="${tech.sourceLabel === '探针实测' ? 'success' : 'neutral'}">${escapeHtml(tech.sourceLabel)}</span></span></div>`,
    );
  }
  if (tech?.filePath) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">源码路径</span><span class="wl-tech-val">${escapeHtml(tech.filePath)}</span></div>`,
    );
  }
  if (tech?.componentStack) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">组件链路</span><span class="wl-tech-val">${escapeHtml(tech.componentStack)}</span></div>`,
    );
  }
  if (tech?.apiEndpoint) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">相关接口</span><span class="wl-tech-val">${escapeHtml(tech.apiEndpoint)}</span></div>`,
    );
  }
  if (tech?.errorMessage) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">异常信息</span><span class="wl-tech-val">${escapeHtml(tech.errorMessage)}</span></div>`,
    );
  }
  if (tech?.locator) {
    techRows.push(
      `<div class="wl-tech-row"><span class="wl-tech-key">元素定位器</span><span class="wl-tech-val">${escapeHtml(tech.locator)}</span></div>`,
    );
  }
  const techDrawer = techRows.length
    ? `<details class="wl-tech-drawer"${ctx.engineerOpenAttr}><summary><span>${ICONS.code} 查看技术线索（研发 / 测试参考）</span></summary><div class="wl-tech-body">${techRows.join('')}</div></details>`
    : '';

  const timePill =
    block.timestampMs !== undefined
      ? `<button type="button" class="wl-time-pill" data-seek-ms="${Number(block.timestampMs)}">${String(Math.floor(block.timestampMs / 60000)).padStart(2, '0')}:${String(Math.floor((block.timestampMs % 60000) / 1000)).padStart(2, '0')}</button>`
      : '';

  return `<article id="${anchorId}" class="wl-block wl-issue" data-block-type="issue_card" data-severity="${escapeHtml(block.severity)}">
    <div class="wl-issue-head">
      <span class="wl-severity-pill" data-severity="${escapeHtml(block.severity)}">${escapeHtml(SEVERITY_LABELS[block.severity])}</span>
      <h2 class="wl-issue-title">${escapeHtml(block.title)}</h2>
      ${timePill}
    </div>
    <div class="wl-issue-summary">${renderRichText(block.summary)}</div>
    ${impactHtml}
    ${eaHtml}
    ${reproHtml}
    ${suggestionHtml}
    ${quoteHtml}
    ${figuresHtml}
    ${techDrawer}
  </article>`;
}

function renderBeforeAfter(block: BeforeAfterBlock, anchorId: string, ctx: RenderContext): string {
  const leftShot = block.left.screenshotId ? ctx.lookup.get(block.left.screenshotId) : undefined;
  const rightShot = block.right.screenshotId ? ctx.lookup.get(block.right.screenshotId) : undefined;
  const canSlide = Boolean(leftShot && rightShot);
  const initialMode = canSlide && block.mode === 'slider' ? 'slider' : 'side_by_side';

  const renderSide = (side: BeforeAfterBlock['left']) => `<div class="wl-compare-panel">
    <div class="wl-compare-label">${escapeHtml(side.label)}</div>
    ${side.description ? `<p class="wl-compare-desc">${renderInlineText(side.description)}</p>` : ''}
    ${renderFigure(side.screenshotId, undefined, side.label, ctx, { focus: side.focus })}
  </div>`;

  const modeBtn = canSlide
    ? `<button type="button" class="wl-btn wl-ba-mode-btn" data-action="toggle-ba-mode">${initialMode === 'slider' ? '切换并排对比' : '切换滑动对比'}</button>`
    : '';

  const sliderHtml =
    canSlide && leftShot && rightShot
      ? `<div class="wl-ba-slider-wrap">
          <div class="wl-ba-slider" style="--pos: 50%;">
            <img class="wl-ba-base" src="${escapeHtml(rightShot.dataUrl)}" alt="${escapeHtml(block.right.label)}" loading="lazy">
            <div class="wl-ba-overlay">
              <img src="${escapeHtml(leftShot.dataUrl)}" alt="${escapeHtml(block.left.label)}" loading="lazy">
            </div>
            <div class="wl-ba-divider" aria-hidden="true"><span class="wl-ba-handle">⇄</span></div>
            <span class="wl-ba-tag wl-ba-tag-left">${escapeHtml(block.left.label)}</span>
            <span class="wl-ba-tag wl-ba-tag-right">${escapeHtml(block.right.label)}</span>
            <input type="range" class="wl-ba-range" min="0" max="100" value="50" aria-label="拖动滑块对比前后画面" data-ba-slider>
          </div>
          ${
            block.left.description || block.right.description
              ? `<div class="wl-ba-captions">
                  <div><strong>${escapeHtml(block.left.label)}：</strong>${escapeHtml(block.left.description ?? '')}</div>
                  <div><strong>${escapeHtml(block.right.label)}：</strong>${escapeHtml(block.right.description ?? '')}</div>
                </div>`
              : ''
          }
        </div>`
      : '';

  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="before_after" data-ba-mode="${initialMode}">
    <div class="wl-section-head">
      <h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>
      ${modeBtn}
    </div>
    <div class="wl-compare-grid">
      ${renderSide(block.left)}
      ${renderSide(block.right)}
    </div>
    ${sliderHtml}
  </section>`;
}

function renderComparisonTable(block: ComparisonTableBlock, anchorId: string): string {
  const headingId = `${anchorId}-heading`;
  const thead = block.columns
    .map((col) => `<th scope="col">${escapeHtml(col)}</th>`)
    .join('');
  const tbody = block.rows
    .map((row) => {
      const cells = block.columns
        .map((_col, index) => `<td>${renderInlineText(row[index] ?? '')}</td>`)
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="comparison_table">
    <h2 id="${headingId}" class="wl-section-heading">${escapeHtml(block.heading)}</h2>
    <div tabindex="0" role="region" aria-labelledby="${headingId}" class="wl-table-wrap">
      <table class="wl-table">
        <thead><tr>${thead}</tr></thead>
        <tbody>${tbody}</tbody>
      </table>
    </div>
  </section>`;
}

function renderCodeEvidence(block: CodeEvidenceBlock, anchorId: string): string {
  const lang = block.language
    ? `<span class="wl-code-lang">${escapeHtml(block.language)}</span>`
    : '';
  return `<section id="${anchorId}" class="wl-block wl-code-card" data-block-type="code_evidence">
    <div class="wl-code-header">
      <div class="wl-code-meta">
        ${lang}
        <h2 class="wl-code-title">${escapeHtml(block.title)}</h2>
      </div>
      <button type="button" class="wl-copy-btn" data-action="copy-code">${ICONS.copy}<span>复制代码</span></button>
    </div>
    <pre class="wl-code-pre"><code>${escapeHtml(block.code)}</code></pre>
  </section>`;
}

function renderQuoteHighlight(block: QuoteHighlightBlock, anchorId: string): string {
  const time = block.timestampLabel
    ? `<span class="wl-time-pill">${escapeHtml(block.timestampLabel)}</span>`
    : '';
  const interp = block.interpretation
    ? `<span>${renderInlineText(block.interpretation)}</span>`
    : '';
  return `<section id="${anchorId}" class="wl-block wl-quote-card" data-block-type="quote_highlight">
    <blockquote class="wl-quote-text">“${escapeHtml(block.quote)}”</blockquote>
    ${time || interp ? `<div class="wl-quote-foot">${time}${interp}</div>` : ''}
  </section>`;
}

function renderActionChecklist(block: ActionChecklistBlock, anchorId: string): string {
  const total = block.items.length;
  const items = block.items
    .map((item, idx) => {
      const priority = item.priority
        ? `<span class="wl-priority" data-priority="${escapeHtml(item.priority)}">${escapeHtml(item.priority)}</span>`
        : '';
      const owner = item.ownerHint
        ? `<span class="wl-owner">${escapeHtml(item.ownerHint)}</span>`
        : '';
      return `<li>
        <label class="wl-check-item">
          <input type="checkbox" data-checklist-item="${escapeHtml(anchorId)}-${idx}">
          <span class="wl-check-content">
            ${priority}
            ${owner}
            <span class="wl-check-text">${renderInlineText(item.text)}</span>
          </span>
        </label>
      </li>`;
    })
    .join('');
  return `<section id="${anchorId}" class="wl-block wl-card" data-block-type="action_checklist">
    <div class="wl-checklist-head">
      <h2 class="wl-section-heading">${escapeHtml(block.heading)}</h2>
      <span class="wl-checklist-progress" data-checklist-progress="0/${total}">已完成 0 / ${total} (0%)</span>
    </div>
    <div class="wl-progress-track" aria-hidden="true"><div class="wl-progress-fill" data-checklist-bar></div></div>
    <ul class="wl-checklist">${items}</ul>
  </section>`;
}

function tocInfoForBlock(
  block: ReportBlock,
): { label: string; status?: 'ok' | 'warn' | 'fail' | 'neutral' } | undefined {
  switch (block.type) {
    case 'hero':
      return { label: '报告概览', status: 'neutral' };
    case 'visual_flow': {
      const status = block.nodes.some((n) => n.status === 'fail')
        ? 'fail'
        : block.nodes.some((n) => n.status === 'warn')
          ? 'warn'
          : 'ok';
      return { label: block.heading ?? '全局操作路径', status };
    }
    case 'narrative':
      return block.heading ? { label: block.heading, status: 'neutral' } : undefined;
    case 'summary_cards':
      return block.heading ? { label: block.heading, status: 'neutral' } : undefined;
    case 'callout': {
      const status =
        block.tone === 'danger'
          ? 'fail'
          : block.tone === 'warning'
            ? 'warn'
            : block.tone === 'success'
              ? 'ok'
              : 'neutral';
      return { label: block.title, status };
    }
    case 'step_timeline': {
      const status = block.steps.some((s) => s.status === 'fail')
        ? 'fail'
        : block.steps.some((s) => s.status === 'warn')
          ? 'warn'
          : 'ok';
      return { label: block.heading, status };
    }
    case 'issue_card': {
      const status =
        block.severity === 'blocker' || block.severity === 'high'
          ? 'fail'
          : block.severity === 'medium'
            ? 'warn'
            : 'neutral';
      return { label: block.title, status };
    }
    case 'before_after':
      return { label: block.heading, status: 'neutral' };
    case 'comparison_table':
      return { label: block.heading, status: 'neutral' };
    case 'code_evidence':
      return { label: block.title, status: 'neutral' };
    case 'quote_highlight':
      return undefined;
    case 'action_checklist':
      return { label: block.heading, status: 'ok' };
  }
}

function computeReportHash(report: ReportDocument): string {
  const seed = `${report.title}|${report.generatedAt}|${report.blocks.length}`;
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) + hash + seed.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function renderAudienceButtonsHtml(extraClass = ''): string {
  return `<div class="wl-audience-switch${extraClass ? ` ${extraClass}` : ''}" role="group" aria-label="切换阅读视角">
    <button type="button" class="wl-audience-btn" data-audience-btn="reader">精读视图</button>
    <button type="button" class="wl-audience-btn" data-audience-btn="engineer">研发视图</button>
    <button type="button" class="wl-audience-btn" data-audience-btn="ai">AI 交接</button>
  </div>`;
}

/** 离线单文件 HTML 内联交互脚本，与 src/report/reportRuntime.ts 保持 100% 功能一致。 */
const REPORT_SCRIPT = `
(() => {
  const root = document.documentElement;
  const copyText = async (text) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fallback below */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  };

  // 1. 三态阅读视图切换（精读 / 研发 / AI 交接）
  const audienceButtons = [...document.querySelectorAll('[data-audience-btn]')];
  const techDrawers = [...document.querySelectorAll('details.wl-tech-drawer, details.wl-locator-fold')];
  const applyAudience = (mode) => {
    root.dataset.audience = mode;
    for (const btn of audienceButtons) {
      const active = btn.getAttribute('data-audience-btn') === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (mode === 'engineer') {
      for (const drawer of techDrawers) drawer.open = true;
    } else if (mode === 'reader') {
      for (const drawer of techDrawers) drawer.open = false;
    }
  };
  applyAudience(root.dataset.audience || 'reader');
  for (const btn of audienceButtons) {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-audience-btn') || 'reader';
      applyAudience(mode);
    });
  }

  for (const aiCopyBtn of document.querySelectorAll('[data-action="copy-ai-handoff"]')) {
    aiCopyBtn.addEventListener('click', async () => {
      const text = document.getElementById('wl-ai-handoff-text')?.textContent ?? '';
      const ok = await copyText(text);
      const labelEl = aiCopyBtn.querySelector('span') || aiCopyBtn;
      const prev = labelEl.textContent;
      labelEl.textContent = ok ? '已复制完整提示词' : '复制失败';
      window.setTimeout(() => { labelEl.textContent = prev || '一键复制给 AI'; }, 2000);
    });
  }

  // 2. 亮 / 暗主题切换
  const themeButtons = [...document.querySelectorAll('[data-action="toggle-theme"]')];
  const syncThemeUi = () => {
    const isDark = root.dataset.theme === 'dark';
    for (const btn of themeButtons) {
      const labelEl = btn.querySelector('span');
      if (labelEl) labelEl.textContent = isDark ? '切换亮色' : '切换暗色';
      else btn.textContent = isDark ? '切换亮色' : '切换暗色';
      btn.setAttribute('aria-pressed', String(isDark));
    }
  };
  syncThemeUi();
  for (const btn of themeButtons) {
    btn.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      syncThemeUi();
    });
  }

  // 3. 打印按钮
  for (const printBtn of document.querySelectorAll('[data-action="print-report"]')) {
    printBtn.addEventListener('click', () => window.print());
  }

  // 4. 视觉路径节点点击滚动并高亮
  const scrollToSection = (targetId, onHighlight) => {
    if (!targetId) return;
    if (root.dataset.audience === 'ai') applyAudience('reader');
    const target = document.getElementById(targetId);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (onHighlight) onHighlight(targetId);
    target.classList.remove('wl-pulse-highlight');
    void target.offsetWidth;
    target.classList.add('wl-pulse-highlight');
    window.setTimeout(() => target.classList.remove('wl-pulse-highlight'), 1200);
  };

  for (const nodeBtn of document.querySelectorAll('[data-flow-target]')) {
    nodeBtn.addEventListener('click', () => {
      scrollToSection(nodeBtn.getAttribute('data-flow-target'));
    });
  }

  // 5. 时间戳点击通知宿主跳转视频进度
  for (const seekBtn of document.querySelectorAll('[data-seek-ms]')) {
    seekBtn.addEventListener('click', () => {
      const timestampMs = Number(seekBtn.getAttribute('data-seek-ms'));
      if (!Number.isFinite(timestampMs)) return;
      try {
        window.parent.postMessage({ type: 'wl-report-seek', timestampMs }, '*');
      } catch { /* ignore */ }
    });
  }

  // 6. 目录点击拦截平滑滚动 + 滚动高亮 + 窄屏目录自动折叠
  const mobileToc = document.querySelector('details.wl-mobile-toc');
  const allTocLinks = [...document.querySelectorAll('.wl-toc-link')];
  const tocLinks = [...document.querySelectorAll('.wl-toc .wl-toc-link')];
  const linksById = new Map();
  for (const link of allTocLinks) {
    const id = link.getAttribute('href')?.replace(/^#/, '');
    if (!id) continue;
    const list = linksById.get(id) || [];
    list.push(link);
    linksById.set(id, list);
  }
  const setActive = (id) => {
    for (const link of allTocLinks) link.classList.remove('is-active');
    for (const link of linksById.get(id) || []) link.classList.add('is-active');
  };
  for (const link of allTocLinks) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const id = link.getAttribute('href')?.replace(/^#/, '');
      if (mobileToc && link.closest('details.wl-mobile-toc')) mobileToc.open = false;
      scrollToSection(id, setActive);
    });
  }
  if (tocLinks.length > 0 && 'IntersectionObserver' in window) {
    setActive(tocLinks[0]?.getAttribute('href')?.replace(/^#/, ''));
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActive(visible[0].target.id);
      },
      { rootMargin: '-12% 0px -70% 0px', threshold: 0.05 },
    );
    for (const id of linksById.keys()) {
      const target = id ? document.getElementById(id) : null;
      if (target) observer.observe(target);
    }
  }

  // 7. Before / After 滑块对比
  for (const section of document.querySelectorAll('[data-block-type="before_after"]')) {
    const toggleBtn = section.querySelector('[data-action="toggle-ba-mode"]');
    const slider = section.querySelector('.wl-ba-slider');
    const range = section.querySelector('[data-ba-slider]');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const next = section.getAttribute('data-ba-mode') === 'slider' ? 'side_by_side' : 'slider';
        section.setAttribute('data-ba-mode', next);
        toggleBtn.textContent = next === 'slider' ? '切换并排对比' : '切换滑动对比';
      });
    }
    if (slider && range) {
      range.addEventListener('input', () => {
        slider.style.setProperty('--pos', range.value + '%');
      });
    }
  }

  // 8. 升级高清截图灯箱（左右切图 / 计数 / 100%缩放 / 标注显隐）
  const lightbox = document.getElementById('screenshot-lightbox');
  const lightboxImg = lightbox?.querySelector('.wl-lightbox-stage img');
  const lightboxOverlay = lightbox?.querySelector('.wl-lightbox-overlay');
  const lightboxCaption = lightbox?.querySelector('.wl-lightbox-caption');
  const lightboxCounter = lightbox?.querySelector('.wl-lightbox-counter');
  const prevBtn = lightbox?.querySelector('[data-lightbox-nav="prev"]');
  const nextBtn = lightbox?.querySelector('[data-lightbox-nav="next"]');
  const zoomBtn = lightbox?.querySelector('[data-lightbox-action="zoom"]');
  const annoBtn = lightbox?.querySelector('[data-lightbox-action="annotations"]');
  const triggers = [...document.querySelectorAll('[data-lightbox-src]')];
  let currentIndex = 0;

  const renderLightboxOverlay = (focusJson) => {
    if (!lightboxOverlay) return;
    lightboxOverlay.textContent = '';
    if (!focusJson) return;
    try {
      const focus = JSON.parse(focusJson);
      if (focus.box) {
        const rect = document.createElement('span');
        rect.className = 'wl-focus-rect';
        rect.style.left = (focus.box.x * 100).toFixed(2) + '%';
        rect.style.top = (focus.box.y * 100).toFixed(2) + '%';
        rect.style.width = (focus.box.w * 100).toFixed(2) + '%';
        rect.style.height = (focus.box.h * 100).toFixed(2) + '%';
        lightboxOverlay.appendChild(rect);
      }
      if (typeof focus.nx === 'number' && typeof focus.ny === 'number') {
        const pin = document.createElement('span');
        pin.className = 'wl-focus-pin';
        pin.style.left = (focus.nx * 100).toFixed(2) + '%';
        pin.style.top = (focus.ny * 100).toFixed(2) + '%';
        const pulse = document.createElement('span');
        pulse.className = 'wl-focus-pulse';
        const dot = document.createElement('span');
        dot.className = 'wl-focus-dot';
        dot.textContent = focus.pinNumber !== undefined ? String(focus.pinNumber) : '•';
        pin.appendChild(pulse);
        pin.appendChild(dot);
        lightboxOverlay.appendChild(pin);
      }
    } catch { /* ignore */ }
  };

  const showLightboxAt = (idx) => {
    if (!lightbox || !lightboxImg || triggers.length === 0) return;
    currentIndex = (idx + triggers.length) % triggers.length;
    const trigger = triggers[currentIndex];
    const src = trigger.getAttribute('data-lightbox-src') || '';
    const alt = trigger.getAttribute('data-lightbox-alt') || '';
    const focusJson = trigger.getAttribute('data-lightbox-focus') || '';
    lightboxImg.src = src;
    lightboxImg.alt = alt;
    if (lightboxCaption) lightboxCaption.textContent = alt;
    if (lightboxCounter) lightboxCounter.textContent = (currentIndex + 1) + ' / ' + triggers.length;
    if (prevBtn) prevBtn.disabled = triggers.length <= 1;
    if (nextBtn) nextBtn.disabled = triggers.length <= 1;
    if (annoBtn) annoBtn.hidden = !focusJson;
    renderLightboxOverlay(focusJson);
  };

  triggers.forEach((trigger, index) => {
    trigger.addEventListener('click', () => {
      if (!lightbox) return;
      showLightboxAt(index);
      if (!lightbox.open) lightbox.showModal();
    });
  });

  if (lightbox) {
    prevBtn?.addEventListener('click', () => showLightboxAt(currentIndex - 1));
    nextBtn?.addEventListener('click', () => showLightboxAt(currentIndex + 1));
    zoomBtn?.addEventListener('click', () => {
      const next = lightbox.dataset.zoom === 'actual' ? 'fit' : 'actual';
      lightbox.dataset.zoom = next;
      zoomBtn.textContent = next === 'actual' ? '适应窗口' : '原始 100%';
    });
    annoBtn?.addEventListener('click', () => {
      const hidden = lightbox.dataset.hideAnnotations === 'true';
      lightbox.dataset.hideAnnotations = hidden ? 'false' : 'true';
      annoBtn.textContent = hidden ? '隐藏标注' : '显示标注';
    });
    lightbox.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); showLightboxAt(currentIndex - 1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); showLightboxAt(currentIndex + 1); }
    });
    lightbox.addEventListener('close', () => {
      if (lightboxImg) lightboxImg.removeAttribute('src');
      if (lightboxOverlay) lightboxOverlay.textContent = '';
      lightbox.dataset.zoom = 'fit';
      if (zoomBtn) zoomBtn.textContent = '原始 100%';
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (event) => {
        const rect = lightbox.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      };
      let downOutside = false;
      lightbox.addEventListener('pointerdown', (event) => { downOutside = outside(event); });
      lightbox.addEventListener('pointerup', (event) => {
        if (downOutside && outside(event)) lightbox.close();
      });
    }
  }

  // 9. 代码块复制
  for (const copyBtn of document.querySelectorAll('[data-action="copy-code"]')) {
    copyBtn.addEventListener('click', async () => {
      const card = copyBtn.closest('.wl-code-card');
      const text = card?.querySelector('pre code')?.textContent ?? '';
      const ok = await copyText(text);
      const labelEl = copyBtn.querySelector('span') || copyBtn;
      const prev = labelEl.textContent;
      labelEl.textContent = ok ? '已复制' : '复制失败';
      window.setTimeout(() => { labelEl.textContent = prev || '复制代码'; }, 1800);
    });
  }

  // 10. Checklist 持久化 + 百分比进度条
  const storageKey = 'wl-report-checks-' + (root.dataset.reportHash || 'default');
  let savedChecks = {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) savedChecks = JSON.parse(raw) || {};
  } catch { savedChecks = {}; }

  const persistChecks = () => {
    try { window.localStorage.setItem(storageKey, JSON.stringify(savedChecks)); } catch { /* ignore */ }
  };

  for (const section of document.querySelectorAll('[data-block-type="action_checklist"]')) {
    const boxes = [...section.querySelectorAll('input[type="checkbox"]')];
    const badge = section.querySelector('[data-checklist-progress]');
    const bar = section.querySelector('[data-checklist-bar]');
    const updateProgress = () => {
      const checkedCount = boxes.filter((box) => box.checked).length;
      const pct = boxes.length > 0 ? Math.round((checkedCount / boxes.length) * 100) : 0;
      if (badge) badge.textContent = '已完成 ' + checkedCount + ' / ' + boxes.length + ' (' + pct + '%)';
      if (bar) bar.style.width = pct + '%';
    };
    for (const box of boxes) {
      const key = box.dataset.checklistItem || '';
      if (key && savedChecks[key] === true) {
        box.checked = true;
        box.closest('.wl-check-item')?.classList.add('is-checked');
      }
      box.addEventListener('change', () => {
        if (key) { savedChecks[key] = box.checked; persistChecks(); }
        box.closest('.wl-check-item')?.classList.toggle('is-checked', box.checked);
        updateProgress();
      });
    }
    updateProgress();
  }
})();
`;

export function renderHtmlReport(options: RenderHtmlReportOptions): string {
  const {
    report,
    screenshots,
    sessionMeta,
    aiHandoffMarkdown,
    initialTheme = 'light',
    initialAudience = 'reader',
    hideTopbar = false,
    includeAllRawScreenshots = false,
    includeScript = true,
  } = options;

  const lookup = buildScreenshotLookup(screenshots);
  const hero = getHeroBlock(report);
  const blockIdToAnchor = new Map<string, string>();
  report.blocks.forEach((block, index) => {
    blockIdToAnchor.set(block.id, `wl-section-${index + 1}`);
  });

  const ctx: RenderContext = {
    lookup,
    renderedCount: { value: 0 },
    lightboxIndex: { value: 0 },
    blockIdToAnchor,
    engineerOpenAttr: initialAudience === 'engineer' ? ' open' : '',
  };

  const tocItems: Array<{ anchorId: string; label: string; status?: string }> = [];

  const renderedBlocks = report.blocks.map((block, index) => {
    const anchorId = `wl-section-${index + 1}`;
    const tocInfo = tocInfoForBlock(block);
    if (tocInfo) tocItems.push({ anchorId, label: tocInfo.label, status: tocInfo.status });

    switch (block.type) {
      case 'hero':
        return renderHero(block, anchorId);
      case 'visual_flow':
        return renderVisualFlow(block, anchorId, ctx);
      case 'narrative':
        return renderNarrative(block, anchorId);
      case 'summary_cards':
        return renderSummaryCards(block, anchorId);
      case 'callout':
        return renderCallout(block, anchorId);
      case 'step_timeline':
        return renderStepTimeline(block, anchorId, ctx);
      case 'issue_card':
        return renderIssueCard(block, anchorId, ctx);
      case 'before_after':
        return renderBeforeAfter(block, anchorId, ctx);
      case 'comparison_table':
        return renderComparisonTable(block, anchorId);
      case 'code_evidence':
        return renderCodeEvidence(block, anchorId);
      case 'quote_highlight':
        return renderQuoteHighlight(block, anchorId);
      case 'action_checklist':
        return renderActionChecklist(block, anchorId);
    }
  });

  // 严格防堆砌规则：仅当整份报告 0 张配图且用户显式勾选「附带全部原始截图」时才放入底部默认折叠附录
  const referencedCount = collectReportScreenshotIds(report).length;
  const validRawShots = screenshots.filter((shot) => TRUSTED_DATA_IMAGE_RE.test(shot.dataUrl));
  let rawAppendixHtml = '';
  if (
    ctx.renderedCount.value === 0 &&
    referencedCount === 0 &&
    includeAllRawScreenshots &&
    validRawShots.length > 0
  ) {
    const appendixCtx: RenderContext = { ...ctx, renderedCount: { value: 0 } };
    const items = validRawShots
      .map((shot, idx) => renderFigure(shot.id, `原始截图 ${idx + 1}`, `原始截图 ${idx + 1}`, appendixCtx))
      .join('');
    rawAppendixHtml = `<details class="wl-raw-appendix">
      <summary>原始关键帧附录（共 ${validRawShots.length} 张，默认折叠）</summary>
      <div class="wl-raw-grid">${items}</div>
    </details>`;
  }

  const effectiveAiHandoff =
    aiHandoffMarkdown?.trim() ||
    buildAiHandoffMarkdown({
      report,
      screenshots,
      linkMode: 'clipboard',
    });
  const aiChars = effectiveAiHandoff.length;
  const estTokens = Math.max(1, Math.round(aiChars / 2.2));

  const aiPanelHtml = `<section class="wl-ai-panel" aria-label="AI 编程与测试交接提示词包">
    <div class="wl-ai-card">
      <div class="wl-ai-header">
        <div class="wl-ai-title-wrap">
          <h2 class="wl-ai-title">${ICONS.sparkles}<span>AI 编程 / 测试交接提示词包</span></h2>
          <span class="wl-ai-stats">${aiChars.toLocaleString()} 字符 · 约 ${estTokens.toLocaleString()} tokens</span>
        </div>
        <button type="button" class="wl-btn wl-btn-primary" data-action="copy-ai-handoff">${ICONS.copy}<span>一键复制给 AI</span></button>
      </div>
      <pre class="wl-ai-pre"><code id="wl-ai-handoff-text">${escapeHtml(effectiveAiHandoff)}</code></pre>
      <div class="wl-ai-footer">
        <span>可直接粘贴到 Cursor / Claude Code / Codex / Antigravity 直接执行修复或编写自动化测试。</span>
        <span>结构化 JSON 已内嵌于 <code>#wl-report-data</code></span>
      </div>
    </div>
  </section>`;

  const tocHtml = tocItems
    .map(
      (item, index) =>
        `<li><a class="wl-toc-link${index === 0 ? ' is-active' : ''}" href="#${item.anchorId}"><span class="wl-toc-dot" data-status="${escapeHtml(item.status ?? 'neutral')}"></span><span class="wl-toc-link-text">${escapeHtml(item.label)}</span></a></li>`,
    )
    .join('');

  const topbarHtml = hideTopbar
    ? ''
    : `<div class="wl-topbar">
  <span class="wl-topbar-title">${escapeHtml(hero.title)}</span>
  <div class="wl-topbar-actions">
    ${renderAudienceButtonsHtml()}
    <button type="button" class="wl-btn" data-action="toggle-theme">${initialTheme === 'dark' ? ICONS.sun : ICONS.moon}<span>${initialTheme === 'dark' ? '切换亮色' : '切换暗色'}</span></button>
    <button type="button" class="wl-btn" data-action="print-report">${ICONS.printer}<span>打印</span></button>
  </div>
</div>`;

  const inlineControlsHtml = hideTopbar
    ? `<div class="wl-inline-controls">${renderAudienceButtonsHtml()}</div>`
    : '';

  const mobileTocHtml =
    tocItems.length > 2
      ? `<details class="wl-mobile-toc"><summary>章节目录（${tocItems.length} 节）</summary><nav aria-label="章节快速跳转"><ul class="wl-toc-list">${tocHtml}</ul></nav></details>`
      : '';

  const generatedTime = new Date(report.generatedAt).toLocaleString('zh-CN');
  const reportHash = computeReportHash(report);
  const safeJson = JSON.stringify({
    schemaVersion: 3,
    report,
    sessionMeta: sessionMeta ?? null,
    aiHandoffMarkdown: effectiveAiHandoff,
  }).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="zh-CN" data-theme="${escapeHtml(initialTheme)}" data-audience="${escapeHtml(initialAudience)}" data-report-hash="${escapeHtml(reportHash)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>${escapeHtml(hero.title)}</title>
<style>${REPORT_CSS}</style>
</head>
<body>
${topbarHtml}
<div class="wl-shell">
  <aside class="wl-toc" aria-label="报告章节目录">
    <div class="wl-toc-header">
      <span class="wl-toc-label">阅读视图</span>
    </div>
    ${renderAudienceButtonsHtml('wl-toc-audience')}
    <div class="wl-toc-header">
      <span class="wl-toc-label">目录导航</span>
    </div>
    <nav>
      <ul class="wl-toc-list">${tocHtml}</ul>
    </nav>
    <div class="wl-toc-tools">
      <button type="button" class="wl-btn" data-action="toggle-theme">${initialTheme === 'dark' ? ICONS.sun : ICONS.moon}<span>${initialTheme === 'dark' ? '切换亮色' : '切换暗色'}</span></button>
      <button type="button" class="wl-btn" data-action="print-report">${ICONS.printer}<span>打印 / 导出 PDF</span></button>
    </div>
  </aside>
  <main class="wl-main">
    ${inlineControlsHtml}
    ${mobileTocHtml}
    <div class="wl-reading-blocks">
      ${renderedBlocks.join('\n')}
      ${rawAppendixHtml}
    </div>
    ${aiPanelHtml}
    <footer class="wl-footer">
      <span>由 Walkthrough Lens 本地离线生成</span>
      <span>${escapeHtml(generatedTime)}</span>
    </footer>
  </main>
</div>
<dialog id="screenshot-lightbox" closedby="any" data-zoom="fit" data-hide-annotations="false" aria-label="截图放大预览">
  <div class="wl-lightbox-bar">
    <div class="wl-lightbox-meta">
      <span class="wl-lightbox-counter">1 / 1</span>
      <span class="wl-lightbox-caption"></span>
    </div>
    <div class="wl-lightbox-controls">
      <button type="button" class="wl-lightbox-btn" data-lightbox-nav="prev" aria-label="上一张">${ICONS.chevronLeft}</button>
      <button type="button" class="wl-lightbox-btn" data-lightbox-nav="next" aria-label="下一张">${ICONS.chevronRight}</button>
      <button type="button" class="wl-lightbox-btn" data-lightbox-action="zoom">原始 100%</button>
      <button type="button" class="wl-lightbox-btn" data-lightbox-action="annotations">${ICONS.eye}<span>隐藏标注</span></button>
      <form method="dialog"><button class="wl-lightbox-btn" autofocus>关闭 (Esc)</button></form>
    </div>
  </div>
  <div class="wl-lightbox-stage">
    <div class="wl-lightbox-canvas">
      <img alt="">
      <div class="wl-lightbox-overlay" aria-hidden="true"></div>
    </div>
  </div>
</dialog>
<script type="application/json" id="wl-report-data">${safeJson}</script>
${includeScript ? `<script>${REPORT_SCRIPT}</script>` : ''}
</body>
</html>`;
}

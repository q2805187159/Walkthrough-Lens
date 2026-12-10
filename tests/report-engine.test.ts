import { describe, expect, it } from 'vitest';
import {
  ReportDocumentSchema,
  collectReportScreenshotIds,
  parseReportDocument,
  type ReportDocument,
} from '../src/report/schema';
import { renderHtmlReport, type ReportScreenshotAsset } from '../src/report/renderHtmlReport';
import { markdownToReportDocument } from '../src/report/fromLegacy';
import { buildAiHandoffMarkdown } from '../src/report/toAiHandoff';
import { reportToMarkdown, type ReportMarkdownScreenshot } from '../src/report/toMarkdown';

const FRAME_1 = '00000000-0000-4000-8000-000000000011';
const FRAME_2 = '00000000-0000-4000-8000-000000000012';
const FRAME_UNUSED = '00000000-0000-4000-8000-000000000013';

const screenshots: Array<ReportScreenshotAsset & ReportMarkdownScreenshot> = [
  {
    id: FRAME_1,
    aliases: ['alias-frame-1'],
    fileName: 'IMG_01.png',
    timestampMs: 8_000,
    width: 1280,
    height: 720,
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=',
  },
  {
    id: FRAME_2,
    fileName: 'IMG_02.png',
    timestampMs: 14_000,
    width: 1280,
    height: 720,
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  },
  {
    id: FRAME_UNUSED,
    fileName: 'IMG_03.png',
    timestampMs: 18_000,
    width: 1280,
    height: 720,
    dataUrl: 'data:image/png;base64,VU5VU0VEX1NDUkVFTlNIT1Q=',
  },
];

function makeFullReport(): ReportDocument {
  return {
    version: 2,
    title: '结账提交按钮 500 故障走查',
    skillId: 'builtin:bug-diagnosis',
    generatedAt: 1_765_000_000_000,
    blocks: [
      {
        id: 'hero-1',
        type: 'hero',
        title: '结账提交按钮 500 故障走查',
        subtitle: '点击「立即支付」后接口返回 500，页面无错误提示且按钮保持禁用状态。',
        badge: { text: 'Bug 诊断', tone: 'danger' },
        meta: [
          { label: '录屏时长', value: '00:18' },
          { label: '目标页面', value: 'example.test/checkout' },
          { label: '录制模式', value: '当前标签页' },
          { label: '日期', value: '2026-12-06' },
        ],
      },
      {
        id: 'cards-1',
        type: 'summary_cards',
        heading: '核心结论一览',
        cards: [
          { label: '阻断问题', value: '1 项', note: '支付接口 500 未兜底', tone: 'danger' },
          { label: '复现步骤', value: '2 步', note: '100% 稳定复现', tone: 'brand' },
          { label: '影响范围', value: '下单主链路', note: '所有待付款订单', tone: 'warning' },
        ],
      },
      {
        id: 'callout-1',
        type: 'callout',
        tone: 'warning',
        title: '前置条件与风险提醒',
        body: '需先登录测试账号并确保购物车非空；调用 **`POST /api/orders`** 时若缺少 `couponId` 字段会触发服务端空指针。',
      },
      {
        id: 'steps-1',
        type: 'step_timeline',
        heading: '精简复现路径',
        intro: '以下 2 步可稳定复现支付失败状态：',
        steps: [
          {
            stepNumber: 1,
            title: '核对购物车并点击「立即支付」',
            description: '在结账页确认默认收货地址后，直接点击右下角蓝色提交按钮。',
            timestampLabel: '00:08',
            expectedResult: '进入支付确认弹窗或跳转订单详情页。',
            screenshotId: 'alias-frame-1',
            screenshotCaption: '点击立即支付前的结账页状态',
            locator: 'getByRole("button", { name: "立即支付" })',
          },
          {
            stepNumber: 2,
            title: '观察接口返回与按钮状态',
            description: '约 600ms 后网络请求返回 500，界面未弹出错误 Toast，按钮一直处于加载锁死。',
            timestampLabel: '00:14',
            expectedResult: '弹出明确错误提示并恢复按钮可点击。',
            screenshotId: FRAME_2,
            screenshotCaption: '报错后按钮保持禁用状态',
          },
        ],
      },
      {
        id: 'issue-1',
        type: 'issue_card',
        severity: 'blocker',
        title: '支付提交接口返回 500 且前端未恢复按钮状态',
        summary: '用户点击支付后没有任何失败反馈，只能刷新页面重试，极易造成重复下单或流失。',
        expected: '后端校验空优惠券字段；前端捕获异常并展示可读错误提示，解除 loading。',
        actual: 'POST /api/orders 返回 HTTP 500，CheckoutForm 的 submitting 状态永远为 true。',
        suggestion: '在提交逻辑外层补齐 try/finally 重置按钮状态，并与后端对齐 couponId 可选契约。',
        quote: { timestampLabel: '00:11', text: '点完支付就卡死了，什么提示都没有。' },
        screenshotId: FRAME_2,
        techDetails: {
          sourceLabel: '探针实测',
          filePath: 'src/pages/CheckoutForm.tsx:88',
          componentStack: 'App > CheckoutPage > CheckoutForm',
          apiEndpoint: 'POST /api/orders (HTTP 500)',
          errorMessage: 'TypeError: Cannot read properties of undefined (reading "code")',
          locator: 'getByRole("button", { name: "立即支付" })',
        },
      },
      {
        id: 'compare-1',
        type: 'before_after',
        heading: '操作前后界面对比',
        left: {
          label: '提交前',
          description: '金额与地址完整显示，按钮高亮可点击。',
          screenshotId: FRAME_1,
        },
        right: {
          label: '报错后',
          description: '按钮持续禁用，页面无任何异常提示。',
          screenshotId: FRAME_2,
        },
      },
      {
        id: 'table-1',
        type: 'comparison_table',
        heading: '关键状态核对表',
        columns: ['检查项', '期望状态', '实际观察'],
        rows: [
          ['接口状态码', 'HTTP 200', 'HTTP 500'],
          ['错误 Toast', '清晰中文提示', '未弹出'],
          ['按钮交互', '失败后恢复可点', '永久禁用'],
        ],
      },
      {
        id: 'code-1',
        type: 'code_evidence',
        title: '控制台报错与请求快照',
        language: 'console',
        code: 'POST https://example.test/api/orders 500 (Internal Server Error)\nTypeError: Cannot read properties of undefined (reading "code")',
      },
      {
        id: 'quote-1',
        type: 'quote_highlight',
        timestampLabel: '00:11',
        quote: '点完支付就卡死了，什么提示都没有，普通用户肯定直接关页面了。',
        interpretation: '用户最在意异常时的可预期反馈与重试能力，而不是底层错误码。',
      },
      {
        id: 'actions-1',
        type: 'action_checklist',
        heading: '后续修复行动清单',
        items: [
          { text: '前端在 submitOrder 中添加 try/finally 解除 loading 并弹出错误 Toast', priority: 'P0', ownerHint: '前端' },
          { text: '后端允许 couponId 为空或返回 400 业务错误码', priority: 'P0', ownerHint: '后端' },
          { text: '补充无优惠券场景的结账 E2E 回归测试', priority: 'P1', ownerHint: '测试' },
        ],
      },
    ],
  };
}

describe('ReportDocumentSchema', () => {
  it('validates all 10 report block types and extracts referenced screenshot ids', () => {
    const report = makeFullReport();
    const parsed = ReportDocumentSchema.parse(report);
    expect(parsed.blocks).toHaveLength(10);

    const ids = collectReportScreenshotIds(parsed);
    expect(ids).toContain('alias-frame-1');
    expect(ids).toContain(FRAME_1);
    expect(ids).toContain(FRAME_2);
    expect(ids).not.toContain(FRAME_UNUSED);

    const roundTripped = parseReportDocument(JSON.stringify(parsed));
    expect(roundTripped?.title).toBe(report.title);
  });

  it('requires exactly one hero block at index 0 and enforces cardinality bounds', () => {
    const report = makeFullReport();

    // Missing hero
    expect(
      ReportDocumentSchema.safeParse({
        ...report,
        blocks: report.blocks.slice(1),
      }).success,
    ).toBe(false);

    // Two heroes
    expect(
      ReportDocumentSchema.safeParse({
        ...report,
        blocks: [...report.blocks, { ...report.blocks[0]!, id: 'hero-2' }],
      }).success,
    ).toBe(false);

    // summary_cards allows 1..4 cards (V3 cheap-model friendly), rejects 0 or >4
    expect(
      ReportDocumentSchema.safeParse({
        ...report,
        blocks: [
          report.blocks[0]!,
          {
            id: 'cards-one',
            type: 'summary_cards',
            cards: [{ label: 'Only one', value: '1' }],
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      ReportDocumentSchema.safeParse({
        ...report,
        blocks: [
          report.blocks[0]!,
          {
            id: 'cards-empty',
            type: 'summary_cards',
            cards: [],
          },
        ],
      }).success,
    ).toBe(false);

    // comparison_table > 5 columns
    expect(
      ReportDocumentSchema.safeParse({
        ...report,
        blocks: [
          report.blocks[0]!,
          {
            id: 'table-bad',
            type: 'comparison_table',
            columns: ['A', 'B', 'C', 'D', 'E', 'F'],
            rows: [['1', '2', '3', '4', '5', '6']],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('renderHtmlReport', () => {
  it('renders all 10 visual blocks, TOC, theme toggle, lightbox, copy button, checkable items, and collapsed tech drawer', () => {
    const html = renderHtmlReport({
      report: makeFullReport(),
      screenshots,
    });

    // Strict offline CSP and zero external asset URLs
    expect(html).toContain(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';",
    );
    expect(html).not.toMatch(/<(?:link|script)\b[^>]+https?:\/\//i);
    expect(html).not.toMatch(/@import\s+url\(/i);

    // Dual-column layout, TOC, 3-view audience switcher, theme toggle, lightbox, print CSS
    expect(html).toContain('class="wl-toc"');
    expect(html).toContain('data-action="toggle-theme"');
    expect(html).toContain('data-audience-btn="reader"');
    expect(html).toContain('data-audience-btn="engineer"');
    expect(html).toContain('data-audience-btn="ai"');
    expect(html).toContain('id="screenshot-lightbox"');
    expect(html).toContain('@media print');
    expect(html).not.toContain('ℹ');

    // All 10 component types rendered
    expect(html).toContain('data-block-type="hero"');
    expect(html).toContain('data-block-type="summary_cards"');
    expect(html).toContain('data-block-type="callout"');
    expect(html).toContain('data-block-type="step_timeline"');
    expect(html).toContain('data-block-type="issue_card"');
    expect(html).toContain('data-block-type="before_after"');
    expect(html).toContain('data-block-type="comparison_table"');
    expect(html).toContain('data-block-type="code_evidence"');
    expect(html).toContain('data-block-type="quote_highlight"');
    expect(html).toContain('data-block-type="action_checklist"');

    // Callout inline formatting
    expect(html).toContain('<strong><code>POST /api/orders</code></strong>');
    expect(html).toContain('<code>couponId</code>');

    // Technical details drawer is collapsed by default (no open attribute)
    expect(html).toMatch(/<details class="wl-tech-drawer">/);
    expect(html).not.toMatch(/<details class="wl-tech-drawer"[^>]*\bopen\b/);
    expect(html).toContain('探针实测');
    expect(html).toContain('src/pages/CheckoutForm.tsx:88');

    // Code copy button and interactive checklist checkboxes
    expect(html).toContain('data-action="copy-code"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('P0');
    expect(html).toContain('前端');

    // Resolves screenshot aliases and embeds trusted data URLs
    expect(html).toContain(screenshots[0]!.dataUrl);
    expect(html).toContain(screenshots[1]!.dataUrl);

    // Strictly NO legacy triple-duplication or unreferenced screenshot dumping
    expect(html).not.toContain('id="status-filter"');
    expect(html).not.toContain('结构化事项');
    expect(html).not.toContain(screenshots[2]!.dataUrl);
  });

  it('strictly escapes XSS payloads across all user/model text fields', () => {
    const xss = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const report: ReportDocument = {
      version: 2,
      title: `Title ${xss}`,
      generatedAt: 1,
      blocks: [
        {
          id: 'hero-xss',
          type: 'hero',
          title: `Hero ${xss}`,
          subtitle: `Sub ${xss}`,
          badge: { text: xss, tone: 'danger' },
          meta: [{ label: xss, value: xss }],
        },
        {
          id: 'callout-xss',
          type: 'callout',
          tone: 'info',
          title: `Callout ${xss}`,
          body: `Body ${xss} with \`${xss}\` and **${xss}**`,
        },
        {
          id: 'code-xss',
          type: 'code_evidence',
          title: `Code ${xss}`,
          language: `ts"${xss}`,
          code: `const x = "${xss}";`,
        },
      ],
    };

    const html = renderHtmlReport({ report, screenshots: [] });
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  });

  it('includes a collapsed raw screenshots appendix ONLY when report has 0 images AND includeAllRawScreenshots is true', () => {
    const noImageReport: ReportDocument = {
      version: 2,
      title: '纯文本精炼报告',
      generatedAt: 1,
      blocks: [
        {
          id: 'hero-1',
          type: 'hero',
          title: '纯文本精炼报告',
          subtitle: '简短走查，无配图。',
          meta: [],
        },
        {
          id: 'callout-1',
          type: 'callout',
          tone: 'info',
          title: '核心结论',
          body: '功能正常。',
        },
      ],
    };

    const htmlDefault = renderHtmlReport({
      report: noImageReport,
      screenshots,
    });
    expect(htmlDefault).toContain('<script>');
    expect(htmlDefault).not.toContain('<details class="wl-raw-appendix">');

    const htmlNoScript = renderHtmlReport({
      report: noImageReport,
      screenshots: [],
      includeScript: false,
    });
    expect(htmlNoScript).not.toContain('<script>');
    expect(htmlDefault).not.toContain(screenshots[0]!.dataUrl);

    const htmlWithOptIn = renderHtmlReport({
      report: noImageReport,
      screenshots,
      includeAllRawScreenshots: true,
    });
    expect(htmlWithOptIn).toContain('<details class="wl-raw-appendix">');
    expect(htmlWithOptIn).toContain(screenshots[0]!.dataUrl);
  });
});

describe('reportToMarkdown', () => {
  it('renders clean Markdown for all 10 blocks without duplicating content or dumping unreferenced images', () => {
    const md = reportToMarkdown(makeFullReport(), screenshots, 'files');

    expect(md).toContain('# 结账提交按钮 500 故障走查');
    expect(md).toContain('## 核心结论一览');
    expect(md).toContain('## 精简复现路径');
    expect(md).toContain('![点击立即支付前的结账页状态](./screenshots/IMG_01.png)');
    expect(md).toContain('![报错后按钮保持禁用状态](./screenshots/IMG_02.png)');
    expect(md).toContain('| 检查项 | 期望状态 | 实际观察 |');
    expect(md).toContain('```console');
    expect(md).toContain('- [ ] **[P0]**（前端）');
    expect(md).not.toContain('IMG_03.png');
    expect(md).not.toContain('data:image/');
  });

  it('supports handoff links with MM:SS timestamps and strips accidental inline data URLs', () => {
    const report = makeFullReport();
    report.blocks[2] = {
      id: 'callout-inject',
      type: 'callout',
      tone: 'info',
      title: '测试',
      body: '内嵌图 data:image/png;base64,SECRET123 不应泄露',
    };

    const md = reportToMarkdown(report, screenshots, 'handoff');
    expect(md).toContain('> 📷 画面 @ 00:08：');
    expect(md).not.toContain('./screenshots/');
    expect(md).not.toContain('SECRET123');
    expect(md).not.toMatch(/data:image/i);
  });

  it('renders V3 visual_flow, narrative, userImpact, reproSteps, and multi-screenshot issue cards', () => {
    const v3Report: ReportDocument = {
      version: 3,
      title: '数据中心走查报告',
      skillId: 'builtin:auto-smart',
      generatedAt: 1_765_000_000_000,
      blocks: [
        {
          id: 'hero-1',
          type: 'hero',
          title: '数据中心走查报告',
          subtitle: '完成从数据中心到详情页的链路验证。',
          meta: [{ label: '时长', value: '00:18' }],
        },
        {
          id: 'flow-1',
          type: 'visual_flow',
          heading: '全局操作路径',
          nodes: [
            { label: '进入数据中心', status: 'ok', screenshotId: FRAME_1, timestampLabel: '00:08' },
            { label: '切换数据表', status: 'warn', screenshotId: FRAME_2, timestampLabel: '00:14' },
            { label: '核验标签页', status: 'fail' },
          ],
        },
        {
          id: 'nar-1',
          type: 'narrative',
          heading: '核心概述',
          body: '整体流程清晰，仅在切换标签页时出现一次接口超时。',
        },
        {
          id: 'issue-multi',
          type: 'issue_card',
          severity: 'high',
          title: '切换标签页加载超时',
          summary: '切换至统计视图后请求超过 5 秒未返回。',
          userImpact: '运营人员无法在 3 秒内看到当日报表。',
          reproSteps: ['进入数据中心', '点击统计标签页'],
          screenshots: [
            { screenshotId: FRAME_1, caption: '切换前列表' },
            { screenshotId: FRAME_2, caption: '切换后超时状态' },
          ],
        },
      ],
    };

    const parsed = ReportDocumentSchema.parse(v3Report);
    expect(parsed.version).toBe(3);
    expect(collectReportScreenshotIds(parsed)).toEqual([FRAME_1, FRAME_2]);

    const mdFiles = reportToMarkdown(parsed, screenshots, 'files');
    expect(mdFiles).toContain('① 进入数据中心 → ② 切换数据表 → ③ 核验标签页');
    expect(mdFiles).toContain('整体流程清晰，仅在切换标签页时出现一次接口超时。');
    expect(mdFiles).toContain('运营人员无法在 3 秒内看到当日报表。');
    expect(mdFiles).toContain('1. 进入数据中心');
    expect(mdFiles).toContain('![切换前列表](./screenshots/IMG_01.png)');
    expect(mdFiles).toContain('![切换后超时状态](./screenshots/IMG_02.png)');

    const mdHandoff = reportToMarkdown(parsed, screenshots, 'handoff');
    expect(mdHandoff).not.toContain('./screenshots/');
    expect(mdHandoff).toContain('> 📷 画面 @ 00:08：切换前列表');
  });
});

describe('V3 HTML visual engine, AI handoff, and legacy markdown migration', () => {
  it('renders V3 blocks, focus pins, conditional zoom loupe, embedded lossless JSON, block markdown, slider, and hideTopbar', () => {
    const v3Report: ReportDocument = {
      version: 3,
      title: '结账主链路走查 V3',
      skillId: 'builtin:bug-diagnosis',
      generatedAt: 1_765_000_000_000,
      blocks: [
        {
          id: 'hero-1',
          type: 'hero',
          title: '结账主链路走查 V3',
          subtitle: '点击支付按钮触发 500，用户无反馈。',
          badge: { text: 'Bug 诊断', tone: 'danger' },
          meta: [{ label: '时长', value: '00:18' }],
        },
        {
          id: 'flow-1',
          type: 'visual_flow',
          heading: '操作路径总览',
          nodes: [
            { label: '打开结账页', status: 'ok', screenshotId: FRAME_1, timestampLabel: '00:08', targetBlockId: 'steps-1' },
            { label: '点击支付报错', status: 'fail', screenshotId: FRAME_2, timestampLabel: '00:14', targetBlockId: 'issue-1' },
          ],
        },
        {
          id: 'nar-1',
          type: 'narrative',
          heading: '背景与发现',
          body: '第一段包含 **加粗**、*斜体*、`POST /api/orders` 与 [排查手册](https://example.test/docs) 以及 [危险链接](javascript:alert(1))。\n\n- 列表项一\n- 列表项二\n\n1. 有序项一\n2. 有序项二',
        },
        {
          id: 'steps-1',
          type: 'step_timeline',
          heading: '复现步骤',
          steps: [
            {
              stepNumber: 1,
              title: '点击立即支付',
              description: '点击右下角提交订单按钮。',
              actionType: 'click',
              status: 'ok',
              timestampLabel: '00:08',
              timestampMs: 8000,
              expectedResult: '进入支付确认',
              actualResult: '按钮卡死在加载中',
              screenshotId: FRAME_1,
              screenshotCaption: '点击提交订单按钮瞬间',
              focus: {
                nx: 0.64,
                ny: 0.28,
                box: { x: 0.58, y: 0.24, w: 0.14, h: 0.08 },
                pinNumber: 1,
                pinLabel: '提交订单',
              },
            },
            {
              stepNumber: 2,
              title: '检查全屏列表区域',
              description: '大面积区域不触发局部放大镜。',
              actionType: 'verify',
              status: 'warn',
              timestampLabel: '00:14',
              timestampMs: 14000,
              screenshotId: FRAME_2,
              focus: {
                nx: 0.5,
                ny: 0.5,
                box: { x: 0.1, y: 0.1, w: 0.8, h: 0.6 },
                pinNumber: 2,
              },
            },
          ],
        },
        {
          id: 'compare-1',
          type: 'before_after',
          heading: '报错前后对比',
          mode: 'slider',
          left: { label: '提交前', screenshotId: FRAME_1 },
          right: { label: '提交后', screenshotId: FRAME_2 },
        },
      ],
    };

    const aiMarkdown = '# AI Handoff </script><script>alert(1)</script>';
    const html = renderHtmlReport({
      report: v3Report,
      screenshots,
      sessionMeta: {
        url: 'https://example.test/checkout',
        viewport: '1440x900',
        framework: 'react19',
        durationLabel: '00:18',
      },
      aiHandoffMarkdown: aiMarkdown,
    });

    // 3-view switcher + AI view panel
    expect(html).toContain('data-audience="reader"');
    expect(html).toContain('data-audience-btn="reader"');
    expect(html).toContain('data-audience-btn="engineer"');
    expect(html).toContain('data-audience-btn="ai"');
    expect(html).toContain('data-action="copy-ai-handoff"');

    // Declarative focus pin + rect + conditional zoom loupe (only 1 loupe for small box, not for 0.8x0.6 box)
    expect(html).toContain('class="wl-focus-pin"');
    expect(html).toContain('class="wl-focus-rect"');
    expect(html.match(/class="wl-zoom-loupe"/g)).toHaveLength(1);
    expect(html).toContain('提交订单');

    // Seekable timestamp button
    expect(html).toContain('data-seek-ms="8000"');

    // Block-level markdown & safe links (blocks javascript:)
    expect(html).toContain('<ul class="wl-rich-list"><li>列表项一</li><li>列表项二</li></ul>');
    expect(html).toContain('<ol class="wl-rich-list"><li>有序项一</li><li>有序项二</li></ol>');
    expect(html).toContain('<em>斜体</em>');
    expect(html).toContain('href="https://example.test/docs"');
    expect(html).not.toContain('href="javascript:');

    // Visual flow & slider
    expect(html).toContain('data-block-type="visual_flow"');
    expect(html).toContain('data-ba-slider');

    // Embedded lossless JSON with < escaped as \u003c
    const dataMatch = /<script type="application\/json" id="wl-report-data">([\s\S]*?)<\/script>/.exec(html);
    expect(dataMatch).not.toBeNull();
    expect(dataMatch![1]).not.toContain('</script>');
    const embedded = JSON.parse(dataMatch![1]!) as {
      schemaVersion: number;
      report: ReportDocument;
      sessionMeta?: { framework?: string };
      aiHandoffMarkdown?: string;
    };
    expect(embedded.schemaVersion).toBe(3);
    expect(embedded.report.title).toBe('结账主链路走查 V3');
    expect(embedded.sessionMeta?.framework).toBe('react19');
    expect(embedded.aiHandoffMarkdown).toBe(aiMarkdown);

    // hideTopbar omits .wl-topbar
    const embeddedHtml = renderHtmlReport({
      report: v3Report,
      screenshots,
      hideTopbar: true,
    });
    expect(embeddedHtml).not.toContain('<div class="wl-topbar"');
  });

  it('builds structured AI handoff Markdown with YAML header, probe appendix, source distinction, and zero dead links in clipboard mode', () => {
    const report = makeFullReport();
    report.blocks.splice(1, 0, {
      id: 'flow-ai',
      type: 'visual_flow',
      heading: '全局操作路径',
      nodes: [
        { label: '打开结账页', status: 'ok', screenshotId: FRAME_1, timestampLabel: '00:08' },
        { label: '支付返回 500', status: 'fail', screenshotId: FRAME_2, timestampLabel: '00:14' },
      ],
    });
    const sessionId = '00000000-0000-4000-8000-000000000099';
    const handoffClipboard = buildAiHandoffMarkdown({
      report,
      session: {
        id: sessionId,
        title: '结账走查',
        mode: 'tab',
        durationMs: 18_000,
        userGoalPrompt: '排查支付按钮报错',
        pageContext: {
          url: 'https://example.test/checkout',
          title: '结账页',
          viewport: { width: 1440, height: 900 },
          userAgent: 'Chrome',
          frameworkDetected: 'react19',
        },
      },
      screenshots,
      events: [
        {
          id: '00000000-0000-4000-8000-000000000101',
          sessionId,
          timestampMs: 14_000,
          kind: 'network_error',
          errorDetail: {
            requestUrl: 'https://example.test/api/orders',
            httpStatus: 500,
            message: 'Internal Server Error',
          },
        },
        {
          id: '00000000-0000-4000-8000-000000000102',
          sessionId,
          timestampMs: 14_100,
          kind: 'console_error',
          errorDetail: {
            message: 'TypeError: Cannot read properties of undefined',
          },
          target: {
            tag: 'button',
            playwrightLocator: 'getByRole("button", { name: "立即支付" })',
          },
          sourceHint: {
            framework: 'react19',
            filePath: 'src/pages/CheckoutForm.tsx',
            line: 88,
            componentStack: ['App', 'CheckoutPage', 'CheckoutForm'],
            resolutionMethod: 'debugStack_sourcemap',
          },
        },
      ],
      linkMode: 'clipboard',
    });

    expect(handoffClipboard).toContain('page_url: https://example.test/checkout');
    expect(handoffClipboard).toContain('viewport: 1440x900');
    expect(handoffClipboard).toContain('framework: react19');
    expect(handoffClipboard).toContain('[探针实测]');
    expect(handoffClipboard).toContain('[AI 推理]');
    expect(handoffClipboard).toContain('https://example.test/api/orders');
    expect(handoffClipboard).toContain('500');
    expect(handoffClipboard).toContain('src/pages/CheckoutForm.tsx:88');
    expect(handoffClipboard).toContain('- [ ] [P0]');
    expect(handoffClipboard).not.toContain('./screenshots/');
    expect(handoffClipboard).toContain('（对应画面：时间 00:08');

    const handoffArchive = buildAiHandoffMarkdown({
      report,
      screenshots,
      linkMode: 'archive',
    });
    expect(handoffArchive).toContain('./screenshots/IMG_01.png');
  });

  it('converts legacy plain prose into narrative (not callout), checklists into action_checklist, quotes into quote_highlight, and truncates step titles cleanly', () => {
    const doc = markdownToReportDocument({
      fallbackTitle: '兜底标题',
      markdown: [
        '# 支付走查记录',
        '',
        '本次走查覆盖完整下单流程。',
        '',
        '## 整体说明',
        '用户在结账页点击提交后未能看到任何反馈，导致误以为按钮失效。',
        '',
        '## 关键原话',
        '> 点完之后页面完全没动静。',
        '',
        '## 操作步骤',
        '1. 在结账页面核对默认收货地址并点击右下角立即支付按钮；随后等待服务端响应返回结果',
        '',
        '## 行动清单',
        '- [ ] 补充支付失败后的错误提示弹窗',
        '- [x] 已确认后端接口返回 500 状态码',
      ].join('\n'),
    });

    const narrative = doc.blocks.find((b) => b.type === 'narrative');
    expect(narrative).toBeDefined();
    expect(doc.blocks.some((b) => b.type === 'callout')).toBe(false);

    const quote = doc.blocks.find((b) => b.type === 'quote_highlight');
    expect(quote).toBeDefined();

    const checklist = doc.blocks.find((b) => b.type === 'action_checklist');
    expect(checklist).toBeDefined();
    if (checklist?.type === 'action_checklist') {
      expect(checklist.items).toHaveLength(2);
    }

    const timeline = doc.blocks.find((b) => b.type === 'step_timeline');
    expect(timeline).toBeDefined();
    if (timeline?.type === 'step_timeline') {
      expect(timeline.steps[0]!.title.length).toBeLessThanOrEqual(32);
      expect(timeline.steps[0]!.title).not.toContain('随后等待');
    }
  });
});

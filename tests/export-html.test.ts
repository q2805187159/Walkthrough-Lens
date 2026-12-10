import { describe, expect, it } from 'vitest';
import { createStandaloneHtml, resolveDocumentVersion } from '../src/export/htmlReport';
import { buildAiHandoffMarkdown } from '../src/report/toAiHandoff';
import type { SessionExportData } from '../src/export/types';
import type { ReportDocument } from '../src/report/schema';

const sessionId = '00000000-0000-4000-8000-000000000002';
const frame1 = '00000000-0000-4000-8000-000000000006';
const frameUnused = '00000000-0000-4000-8000-000000000007';

const baseInput: SessionExportData = {
  session: {
    id: sessionId,
    title: 'Review <script>alert(1)</script>',
    mode: 'screen',
    outputTemplateId: 'builtin:auto-smart',
    userGoalPrompt: '',
    pageContext: {
      url: 'https://example.test',
      title: 'Example',
      viewport: { width: 1280, height: 720 },
      userAgent: '',
      frameworkDetected: 'unknown',
    },
    startedAt: 1,
    durationMs: 18_000,
    status: 'ready',
  },
  events: [],
  transcripts: [],
  items: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      sessionId,
      index: 1,
      kind: 'bug',
      title: '<img src=x onerror=alert(1)>',
      summary: 'Confirmed issue',
      steps: [],
      screenshotIds: [],
      confidence: 0.8,
      reviewStatus: 'confirmed',
    },
    {
      id: '00000000-0000-4000-8000-000000000004',
      sessionId,
      index: 2,
      kind: 'note',
      title: 'Pending issue',
      summary: '',
      steps: [],
      screenshotIds: [],
      confidence: 0.5,
      reviewStatus: 'pending',
    },
  ],
  document: {
    id: '00000000-0000-4000-8000-000000000005',
    sessionId,
    title: 'Full doc',
    markdown: `# Guide\n\n<script>alert(1)</script>\n\n![frame](screenshot:${frame1})`,
    currentVersion: 1,
    versions: [],
    updatedAt: 1,
  },
  screenshots: [
    {
      id: frame1,
      fileName: 'frame_01.png',
      timestampMs: 2_000,
      width: 32,
      height: 24,
      blob: new Blob(['png'], { type: 'image/png' }),
      dataUrl: 'data:image/png;base64,cG5n',
    },
    {
      id: frameUnused,
      fileName: 'frame_02.png',
      timestampMs: 12_000,
      width: 32,
      height: 24,
      blob: new Blob(['unused'], { type: 'image/png' }),
      dataUrl: 'data:image/png;base64,dW51c2Vk',
    },
  ],
};

describe('createStandaloneHtml', () => {
  it('renders structured ReportDocument from document.reportJson without duplicating items or dumping unused screenshots', () => {
    const report: ReportDocument = {
      version: 2,
      title: '短录屏精炼报告',
      generatedAt: 1_765_000_000_000,
      blocks: [
        {
          id: 'hero-1',
          type: 'hero',
          title: '短录屏精炼报告',
          subtitle: '按钮点击无响应问题定位。',
          meta: [{ label: '时长', value: '00:18' }],
        },
        {
          id: 'issue-1',
          type: 'issue_card',
          severity: 'high',
          title: '提交无反应',
          summary: '点击保存后未发起请求。',
          screenshotId: frame1,
          techDetails: { sourceLabel: '探针实测', filePath: 'src/Save.tsx:12' },
        },
      ],
    };

    const html = createStandaloneHtml({
      ...baseInput,
      document: {
        ...baseInput.document!,
        reportJson: JSON.stringify(report),
      },
    });

    expect(html).toContain('短录屏精炼报告');
    expect(html).toContain('data:image/png;base64,cG5n');
    expect(html).not.toContain('data:image/png;base64,dW51c2Vk');
    expect(html).not.toContain('Confirmed issue');
    expect(html).not.toContain('id="status-filter"');
    expect(html).not.toContain('结构化事项');
    expect(html).toMatch(/<details class="wl-tech-drawer">/);
  });

  it('renders GFM tables from legacy markdown and equips screenshots with an offline lightbox', () => {
    const html = createStandaloneHtml({
      ...baseInput,
      document: {
        ...baseInput.document!,
        markdown:
          baseInput.document!.markdown + '\n\n| 操作 | 结果 |\n| --- | --- |\n| 提交 | **成功** |',
      },
    });
    expect(html).toContain('<table class="wl-table">');
    expect(html).toContain('<strong>成功</strong>');
    expect(html).toContain('id="screenshot-lightbox"');
    expect(html).toContain('showModal()');
  });

  it('does not fetch model-supplied external images or open javascript: links', () => {
    const html = createStandaloneHtml({
      ...baseInput,
      document: {
        ...baseInput.document!,
        markdown:
          '![External](https://example.test/track.png)\n\n[Bad link](javascript:alert%281%29)',
      },
    });
    expect(html).not.toContain('src="https://example.test/track.png"');
    expect(html).not.toContain('href="javascript:');
  });

  it('escapes user content and never renders supplied HTML as active elements', () => {
    const html = createStandaloneHtml(baseInput);

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
  });

  it('keeps exactly one h1 heading in the report', () => {
    const html = createStandaloneHtml(baseInput);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
  });

  it('only renders trusted screenshot data URLs as image attributes', () => {
    const html = createStandaloneHtml({
      ...baseInput,
      document: {
        ...baseInput.document!,
        markdown: '![Unsafe](data:image/png;base64,AAAA" onerror="alert(1)")',
      },
    });

    expect(html).not.toContain('onerror="alert');
  });

  it('converts legacy items-only sessions cleanly without duplicating steps', () => {
    const html = createStandaloneHtml({
      ...baseInput,
      document: undefined,
      items: [
        { ...baseInput.items[0]!, steps: [{ stepNumber: 1, action: 'Open checkout' }] },
      ],
    });

    expect(html).toContain('data-block-type="issue_card"');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Open checkout');
  });

  it('keeps unreferenced screenshots out of HTML unless explicitly opted in on a 0-image report', () => {
    const withoutOptIn = createStandaloneHtml({
      ...baseInput,
      document: undefined,
      items: [],
    });
    expect(withoutOptIn).not.toContain('data:image/png;base64,cG5n');

    const withOptIn = createStandaloneHtml({
      ...baseInput,
      document: undefined,
      items: [],
      includeAllRawScreenshots: true,
    });
    expect(withOptIn).toContain('<details class="wl-raw-appendix">');
    expect(withOptIn).toContain('data:image/png;base64,cG5n');
  });

  it('embeds sessionMeta and AI handoff markdown in standalone HTML JSON payload', () => {
    const html = createStandaloneHtml(baseInput);
    const match = /<script type="application\/json" id="wl-report-data">([\s\S]*?)<\/script>/.exec(
      html,
    );
    expect(match).not.toBeNull();
    const payload = JSON.parse(match![1]!) as {
      schemaVersion: number;
      sessionMeta?: { url?: string; viewport?: string; durationLabel?: string };
      aiHandoffMarkdown?: string;
    };
    expect(payload.schemaVersion).toBe(3);
    expect(payload.sessionMeta?.url).toBe('https://example.test');
    expect(payload.sessionMeta?.viewport).toBe('1280x720');
    expect(payload.sessionMeta?.durationLabel).toBe('00:18');
    expect(payload.aiHandoffMarkdown).toContain('page_url: https://example.test');
  });

  it('exports the explicitly selected historical v1 version instead of latest v2, and builds AI handoff accurately', () => {
    const reportV1: ReportDocument = {
      version: 3,
      title: '历史版本 V1 报告',
      generatedAt: 1000,
      blocks: [
        { id: 'h1', type: 'hero', title: '历史版本 V1 报告', subtitle: '第一版诊断结论', meta: [] },
      ],
    };
    const reportV2: ReportDocument = {
      version: 3,
      title: '最新版本 V2 报告',
      generatedAt: 2000,
      blocks: [
        { id: 'h2', type: 'hero', title: '最新版本 V2 报告', subtitle: '第二版改写结论', meta: [] },
      ],
    };
    const multiDoc = {
      ...baseInput.document!,
      title: '最新版本 V2 报告',
      markdown: '# 最新版本 V2 报告',
      reportJson: JSON.stringify(reportV2),
      currentVersion: 2,
      versions: [
        { version: 1, markdown: '# 历史版本 V1 报告', reportJson: JSON.stringify(reportV1), createdAt: 1000, summary: '初版' },
        { version: 2, markdown: '# 最新版本 V2 报告', reportJson: JSON.stringify(reportV2), createdAt: 2000, summary: '二版' },
      ],
    };

    const resolvedV1 = resolveDocumentVersion(multiDoc, 1);
    expect(resolvedV1?.currentVersion).toBe(1);
    const htmlV1 = createStandaloneHtml({ ...baseInput, document: resolvedV1 });
    expect(htmlV1).toContain('历史版本 V1 报告');
    expect(htmlV1).not.toContain('最新版本 V2 报告');

    const aiMd = buildAiHandoffMarkdown({
      report: reportV1,
      session: baseInput.session,
      screenshots: baseInput.screenshots,
      events: baseInput.events,
      linkMode: 'clipboard',
    });
    expect(aiMd).toContain('历史版本 V1 报告');
    expect(aiMd).toContain('page_url: https://example.test');
    expect(aiMd).not.toContain('./screenshots/');
  });
});

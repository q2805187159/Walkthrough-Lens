import { describe, expect, it } from 'vitest';
import { createChecklistMarkdown, createDocumentMarkdown } from '../src/export/markdown';
import type { ExportScreenshot } from '../src/export/types';
import type { GeneratedDocument, StructuredItem } from '../src/types/schema';

const screenshot: ExportScreenshot = {
  id: '00000000-0000-4000-8000-000000000001',
  fileName: 'frame_01.png',
  timestampMs: 12_000,
  width: 1280,
  height: 720,
  blob: new Blob(['png'], { type: 'image/png' }),
  dataUrl: 'data:image/png;base64,cG5n',
};

function item(overrides: Partial<StructuredItem>): StructuredItem {
  return {
    id: crypto.randomUUID(),
    sessionId: '00000000-0000-4000-8000-000000000002',
    index: 1,
    kind: 'bug',
    source: 'probe',
    title: '提交按钮失败',
    summary: '点击后返回 500',
    steps: [
      {
        stepNumber: 1,
        action: '点击提交',
        locator: 'getByRole("button", { name: "提交" })',
        expectedResult: '保存成功',
      },
    ],
    suspectedCodeLocations: [
      {
        filePath: 'src/Checkout.tsx',
        line: 42,
        reason: '运行时探针实测',
        confidence: 0.92,
      },
    ],
    screenshotIds: [screenshot.id],
    confidence: 0.92,
    reviewStatus: 'confirmed',
    ...overrides,
  };
}

describe('createChecklistMarkdown', () => {
  it('exports confirmed, edited and never-reviewed items; only rejected ones are dropped', () => {
    const markdown = createChecklistMarkdown(
      [
        item({ reviewStatus: 'confirmed' }),
        item({
          index: 2,
          title: '推测的布局问题',
          source: 'inferred',
          reviewStatus: 'edited',
        }),
        item({ index: 3, title: '旧会话未审核', reviewStatus: 'pending' }),
        item({ index: 4, title: '已忽略', reviewStatus: 'rejected' }),
      ],
      [screenshot],
      'files',
    );

    expect(markdown).toContain('提交按钮失败');
    expect(markdown).toContain('推测的布局问题');
    // Legacy sessions stored pending items before organize stopped requiring review; keep them.
    expect(markdown).toContain('旧会话未审核');
    expect(markdown).not.toContain('已忽略');
    expect(markdown).toContain('探针实测');
    expect(markdown).toContain('AI 推理');
    expect(markdown).toContain('src/Checkout.tsx:42');
    expect(markdown).toContain('![截图 1](./screenshots/frame_01.png)');
    expect(markdown).toContain('getByRole("button", { name: "提交" })');
  });

  it('keeps missing screenshot references identifiable without creating a broken file link', () => {
    const markdown = createChecklistMarkdown(
      [item({ screenshotIds: ['missing'] })],
      [],
      'files',
    );

    expect(markdown).toContain('截图缺失');
    expect(markdown).not.toContain('./screenshots/undefined');
  });

  it('attaches screenshot evidence to the reproduction step through an annotation alias', () => {
    const markdown = createChecklistMarkdown(
      [
        item({
          screenshotIds: [],
          steps: [{ stepNumber: 1, action: '点击提交', screenshotId: 'original-frame' }],
        }),
      ],
      [{ ...screenshot, aliases: ['original-frame'] }],
      'files',
    );

    expect(markdown).toContain(
      '1. 点击提交\n   ![步骤 1 截图](./screenshots/frame_01.png)',
    );
  });
});

describe('createDocumentMarkdown', () => {
  const document: GeneratedDocument = {
    id: '00000000-0000-4000-8000-000000000003',
    sessionId: '00000000-0000-4000-8000-000000000002',
    title: '操作指南',
    markdown: '# 操作指南\n\n![界面](screenshot:00000000-0000-4000-8000-000000000001)',
    currentVersion: 1,
    versions: [],
    updatedAt: 1,
  };

  it('keeps all document text, resolves internal images, and appends unreferenced screenshots', () => {
    const markdown = createDocumentMarkdown(document, [screenshot], 'files');

    expect(markdown).toContain('# 操作指南');
    expect(markdown).toContain('![界面](./screenshots/frame_01.png)');
    expect(markdown.match(/\.\/screenshots\/frame_01\.png/g)).toHaveLength(1);
  });

  it('embeds screenshots in clipboard Markdown and preserves all document content', () => {
    const markdown = createDocumentMarkdown(document, [screenshot], 'data');

    expect(markdown).toContain('![界面](data:image/png;base64,cG5n)');
    expect(markdown).toContain('操作指南');
  });

  it('copies timestamped relative links and strips supplied inline image bytes in handoff mode', () => {
    const markdown = createDocumentMarkdown(
      { ...document, markdown: document.markdown + '\n\n![注入](data:image/jpeg;base64,AA11)\n\n<img src="data:image/png;base64,AAAA">' },
      [{ ...screenshot, fileName: 'IMG_01.png', timestampMs: 13_000 }],
      'handoff',
    );
    expect(markdown).toContain('[截图 IMG_01 · 00:13](./screenshots/IMG_01.png)');
    expect(markdown).not.toMatch(/data:image/i);
  });

  it('delegates to reportToMarkdown when document.reportJson is present and omits unreferenced screenshots', () => {
    const unusedShot: ExportScreenshot = {
      ...screenshot,
      id: '00000000-0000-4000-8000-000000000099',
      fileName: 'IMG_99.png',
    };
    const reportDoc: GeneratedDocument = {
      ...document,
      reportJson: JSON.stringify({
        version: 2,
        title: '精简操作指南',
        generatedAt: 1,
        blocks: [
          { id: 'h1', type: 'hero', title: '精简操作指南', subtitle: '三步完成配置。', meta: [] },
          {
            id: 's1',
            type: 'step_timeline',
            heading: '操作步骤',
            steps: [
              { stepNumber: 1, title: '打开设置', description: '点击右上角齿轮图标。', screenshotId: screenshot.id },
            ],
          },
        ],
      }),
    };
    const markdown = createDocumentMarkdown(reportDoc, [screenshot, unusedShot], 'files');
    expect(markdown).toContain('# 精简操作指南');
    expect(markdown).toContain('./screenshots/frame_01.png');
    expect(markdown).not.toContain('IMG_99.png');

    const handoffMd = createDocumentMarkdown(reportDoc, [screenshot, unusedShot], 'handoff');
    expect(handoffMd).toContain('> 📷 画面 @ 00:12：');
    expect(handoffMd).not.toContain('./screenshots/');
  });
});

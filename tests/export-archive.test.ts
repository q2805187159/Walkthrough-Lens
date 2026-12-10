import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { createSessionArchive } from '../src/export/archive';
import type { ExportScreenshot, SessionExportData } from '../src/export/types';

const screenshot: ExportScreenshot = {
  id: '00000000-0000-4000-8000-000000000001',
  fileName: 'frame_01.png',
  timestampMs: 4_200,
  width: 32,
  height: 24,
  blob: new Blob(['png-bytes'], { type: 'image/png' }),
  dataUrl: 'data:image/png;base64,cG5n',
};

const sessionId = '00000000-0000-4000-8000-000000000002';
const input: SessionExportData = {
  session: {
    id: sessionId,
    title: '结账走查',
    mode: 'tab',
    outputTemplateId: 'builtin:walkthrough-review',
    userGoalPrompt: '',
    pageContext: {
      url: 'https://example.test/checkout',
      title: 'Checkout',
      viewport: { width: 1280, height: 720 },
      userAgent: 'test',
      frameworkDetected: 'react19',
    },
    startedAt: 1_000,
    endedAt: 5_000,
    durationMs: 4_000,
    status: 'ready',
  },
  events: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      sessionId,
      timestampMs: 4_200,
      kind: 'click',
      target: { tag: 'button', playwrightLocator: 'getByRole("button")' },
    },
  ],
  transcripts: [
    {
      id: '00000000-0000-4000-8000-000000000004',
      sessionId,
      startMs: 4_100,
      endMs: 4_900,
      text: '保存失败',
      provider: 'fixture',
    },
  ],
  items: [
    {
      id: '00000000-0000-4000-8000-000000000005',
      sessionId,
      index: 1,
      kind: 'bug',
      title: '保存失败',
      summary: '返回 500',
      steps: [],
      suspectedCodeLocations: [
        { filePath: 'src/Checkout.tsx', line: 22, reason: 'probe', confidence: 0.8 },
      ],
      screenshotIds: [screenshot.id],
      confidence: 0.8,
      reviewStatus: 'confirmed',
    },
  ],
  document: undefined,
  screenshots: [screenshot],
};

describe('createSessionArchive', () => {
  it('excludes stale inline image bytes from both archive text representations', async () => {
    const archive = await createSessionArchive({
      ...input,
      document: {
        id: 'doc',
        sessionId,
        title: 'Archived report',
        markdown: `![old raw image](data:image/png;base64,T0xEU0VDUkVU)\n![sanitized](screenshot:${screenshot.id})`,
        currentVersion: 1,
        versions: [],
        updatedAt: 1,
      },
    });
    const zip = await JSZip.loadAsync(archive);
    expect(await zip.file('REPORT.md')?.async('string')).not.toContain('T0xEU0VDUkVU');
    expect(await zip.file('data.json')?.async('string')).not.toContain('T0xEU0VDUkVU');
    expect(await zip.file('screenshots/frame_01.png')?.async('string')).toBe('png-bytes');
  });

  it('creates a generic ZIP whose Markdown references every included PNG and whose JSON retains the timeline', async () => {
    const archive = await createSessionArchive(input);
    const zip = await JSZip.loadAsync(archive);
    const markdown = await zip.file('REPORT.md')?.async('string');
    const json = await zip.file('data.json')?.async('string');
    const data = JSON.parse(json ?? 'null') as {
      timeline?: Array<{ timestampMs: number }>;
      events?: unknown[];
      items?: Array<{ reviewStatus: string; suspectedCodeLocations?: unknown[] }>;
    };

    expect(markdown).toContain('./screenshots/frame_01.png');
    expect(await zip.file('REPORT.html')?.async('string')).toContain('data-block-type="hero"');
    expect(await zip.file('screenshots/frame_01.png')?.async('string')).toBe('png-bytes');
    expect(data.timeline?.map((entry) => entry.timestampMs)).toEqual([4_100, 4_200]);
    expect(data.events).toHaveLength(1);
    expect(data.items?.[0]).toMatchObject({ reviewStatus: 'confirmed' });
    expect(data.items?.[0]?.suspectedCodeLocations).toHaveLength(1);
  });

  it('fills empty screenshot dataUrl from blob so REPORT.html inside ZIP never has 0 images, includes AI_HANDOFF.md, uses DEFLATE, and writes clean v3 data.json', async () => {
    const pngBytes = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    ]);
    const shotWithoutDataUrl: ExportScreenshot = {
      ...screenshot,
      fileName: 'IMG_01.png',
      blob: new Blob([pngBytes], { type: 'image/png' }),
      dataUrl: '',
    };

    const archive = await createSessionArchive({
      ...input,
      document: {
        id: 'doc-v3',
        sessionId,
        title: '结账走查报告',
        markdown: '# 结账走查报告',
        reportJson: JSON.stringify({
          version: 3,
          title: '结账走查报告',
          generatedAt: 1_765_000_000_000,
          blocks: [
            {
              id: 'hero-1',
              type: 'hero',
              title: '结账走查报告',
              subtitle: '提交按钮返回 500。',
              meta: [],
            },
            {
              id: 'issue-1',
              type: 'issue_card',
              severity: 'high',
              title: '保存失败',
              summary: '点击保存后返回 500。',
              screenshotId: shotWithoutDataUrl.id,
            },
          ],
        }),
        currentVersion: 1,
        versions: [],
        updatedAt: 1_765_000_000_000,
      },
      screenshots: [shotWithoutDataUrl],
    });

    const zip = await JSZip.loadAsync(archive);
    const html = await zip.file('REPORT.html')?.async('string');
    expect(html).toContain('<img src="data:image/png;base64,');

    const aiHandoff = await zip.file('AI_HANDOFF.md')?.async('string');
    expect(aiHandoff).toBeDefined();
    expect(aiHandoff).toContain('page_url: https://example.test/checkout');
    expect(aiHandoff).toContain('./screenshots/IMG_01.png');

    // Verify DEFLATE compression (archive smaller than raw HTML + JSON)
    const rawTotalBytes =
      (html?.length ?? 0) +
      ((await zip.file('data.json')?.async('string'))?.length ?? 0) +
      ((await zip.file('REPORT.md')?.async('string'))?.length ?? 0);
    expect(archive.size).toBeLessThan(rawTotalBytes);

    // Verify v3 data.json drops redundant document.reportJson / document.markdown duplication
    const data = JSON.parse((await zip.file('data.json')?.async('string')) ?? 'null') as {
      version: number;
      report?: { title: string };
      aiHandoffMarkdown?: string;
      document?: { reportJson?: string; markdown?: string } | null;
    };
    expect(data.version).toBe(3);
    expect(data.report?.title).toBe('结账走查报告');
    expect(data.aiHandoffMarkdown).toContain('page_url: https://example.test/checkout');
    expect(data.document?.reportJson).toBeUndefined();
    expect(data.document?.markdown).toBeUndefined();
  });
});

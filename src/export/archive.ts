import JSZip from 'jszip';
import { resolveSessionReport } from '../report/fromLegacy';
import { buildAiHandoffMarkdown } from '../report/toAiHandoff';
import { reportToMarkdown } from '../report/toMarkdown';
import { createStandaloneHtml } from './htmlReport';
import { blobToDataUrl } from './images';
import { stripInlineImageData } from './markdown';
import type { ExportScreenshot, SessionExportData } from './types';

function makeTimeline(input: SessionExportData) {
  return [
    ...input.events.map((event) => ({
      type: 'event' as const,
      timestampMs: event.timestampMs,
      event,
    })),
    ...input.transcripts.map((transcript) => ({
      type: 'transcript' as const,
      timestampMs: transcript.startMs,
      transcript,
    })),
  ].sort(
    (left, right) =>
      left.timestampMs - right.timestampMs || left.type.localeCompare(right.type),
  );
}

export function createMachineReadableData(input: SessionExportData) {
  const report = resolveSessionReport(input);
  const aiHandoffMarkdown = buildAiHandoffMarkdown({
    report,
    session: input.session,
    screenshots: input.screenshots,
    events: input.events,
    linkMode: 'archive',
  });
  const compactDocument = input.document
    ? {
        id: input.document.id,
        sessionId: input.document.sessionId,
        title: input.document.title,
        currentVersion: input.document.currentVersion,
        updatedAt: input.document.updatedAt,
        versionCount: input.document.versions.length,
      }
    : null;

  return {
    format: 'walkthrough-lens-session-export',
    version: 3,
    session: input.session,
    report,
    aiHandoffMarkdown,
    timeline: makeTimeline(input),
    events: input.events,
    transcripts: input.transcripts,
    items: input.items,
    document: compactDocument,
    messages: input.messages ?? [],
    screenshots: input.screenshots.map(
      ({ blob, dataUrl: _dataUrl, ...metadata }) => ({
        ...metadata,
        mimeType: blob.type || 'image/png',
      }),
    ),
  };
}

async function hydrateScreenshotDataUrls(
  screenshots: ExportScreenshot[],
): Promise<ExportScreenshot[]> {
  const hydrated: ExportScreenshot[] = [];
  for (const shot of screenshots) {
    if (shot.dataUrl && shot.dataUrl.startsWith('data:image/')) {
      hydrated.push(shot);
    } else {
      hydrated.push({
        ...shot,
        dataUrl: await blobToDataUrl(shot.blob),
      });
    }
  }
  return hydrated;
}

export async function createSessionArchive(input: SessionExportData): Promise<Blob> {
  const archive = new JSZip();
  const report = resolveSessionReport(input);
  const hydratedScreenshots = await hydrateScreenshotDataUrls(input.screenshots);
  const enrichedInput: SessionExportData = {
    ...input,
    report,
    screenshots: hydratedScreenshots,
  };

  const aiHandoff = buildAiHandoffMarkdown({
    report,
    session: input.session,
    screenshots: hydratedScreenshots,
    events: input.events,
    linkMode: 'archive',
  });

  archive.file(
    'REPORT.md',
    stripInlineImageData(reportToMarkdown(report, hydratedScreenshots, 'files')),
  );
  archive.file('AI_HANDOFF.md', stripInlineImageData(aiHandoff));
  archive.file('REPORT.html', createStandaloneHtml(enrichedInput));
  archive.file(
    'data.json',
    JSON.stringify(
      createMachineReadableData(enrichedInput),
      (_key, value: unknown) => (typeof value === 'string' ? stripInlineImageData(value) : value),
      2,
    ),
  );
  for (const screenshot of hydratedScreenshots) {
    archive.file(`screenshots/${screenshot.fileName}`, screenshot.blob);
  }
  return archive.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

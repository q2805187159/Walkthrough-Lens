import { getPresentationBlob, resolveScreenshotPresentation } from '../shared/screenshotPresentation';
import type { ScreenshotRecord } from '../storage/db';
import type { ExportScreenshot, ExportScreenshotMetadata } from './types';

async function reencodeBlob(
  blob: Blob,
  targetMime: 'image/png' | 'image/webp',
  quality?: number,
): Promise<Blob> {
  if (blob.type === targetMime) return blob;
  if (typeof createImageBitmap !== 'function') {
    if (targetMime === 'image/webp') return blob;
    throw new Error('当前浏览器无法读取截图以生成 PNG');
  }

  const bitmap = await createImageBitmap(blob);
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法创建截图 Canvas');
      context.drawImage(bitmap, 0, 0);
      return await canvas.convertToBlob({ type: targetMime, quality });
    }

    const canvas = globalThis.document?.createElement('canvas');
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      if (targetMime === 'image/webp') return blob;
      throw new Error('当前浏览器无法创建截图 Canvas');
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('截图编码失败'))),
        targetMime,
        quality,
      );
    });
  } finally {
    bitmap.close();
  }
}

async function encodePng(blob: Blob): Promise<Blob> {
  return reencodeBlob(blob, 'image/png');
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const mime =
    blob.type === 'image/webp' || blob.type === 'image/jpeg' || blob.type === 'image/png'
      ? blob.type
      : 'image/png';
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 0x8000)));
  }
  return `data:${mime};base64,${btoa(chunks.join(''))}`;
}

export async function blobToPngDataUrl(blob: Blob): Promise<string> {
  const png = await encodePng(blob);
  return blobToDataUrl(png);
}

function exportEntries(records: ScreenshotRecord[], extension: 'png' | 'webp' = 'png') {
  return resolveScreenshotPresentation(records).map(({ record, aliases }, index) => ({
    record,
    metadata: {
      id: record.id,
      ...(aliases.length > 0 ? { aliases } : {}),
      fileName: `IMG_${String(index + 1).padStart(2, '0')}.${extension}`,
      timestampMs: record.timestampMs,
      width: record.width,
      height: record.height,
      ...(record.visualAnchor ? { visualAnchor: record.visualAnchor } : {}),
    },
  }));
}

export function describeScreenshots(records: ScreenshotRecord[]): ExportScreenshotMetadata[] {
  return exportEntries(records, 'png').map(({ metadata }) => metadata);
}

export async function prepareReportScreenshots(
  records: ScreenshotRecord[],
  options?: { format?: 'webp' | 'png'; includeDataUrl?: boolean },
): Promise<ExportScreenshot[]> {
  const format = options?.format ?? 'webp';
  const includeDataUrl = options?.includeDataUrl ?? true;
  const assets: ExportScreenshot[] = [];

  for (const { record, metadata } of exportEntries(records, format)) {
    const source = getPresentationBlob(record);
    const blob =
      format === 'png'
        ? await encodePng(source)
        : source.type === 'image/webp'
          ? source
          : await reencodeBlob(source, 'image/webp', 0.86);
    const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
    const fileName = metadata.fileName.replace(/\.(?:png|webp|jpe?g)$/i, `.${ext}`);
    assets.push({
      ...metadata,
      fileName,
      blob,
      dataUrl: includeDataUrl ? await blobToDataUrl(blob) : '',
    });
  }
  return assets;
}

export async function preparePngScreenshots(
  records: ScreenshotRecord[],
  includeDataUrl = true,
): Promise<ExportScreenshot[]> {
  return prepareReportScreenshots(records, { format: 'png', includeDataUrl });
}

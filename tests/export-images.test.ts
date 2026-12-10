import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeScreenshots, preparePngScreenshots, prepareReportScreenshots } from '../src/export/images';
import type { ScreenshotRecord } from '../src/storage/db';

const original = new Blob(['original'], { type: 'image/png' });
const modelPreview = new Blob(['model preview'], { type: 'image/png' });
const annotation = new Blob(['annotation'], { type: 'image/png' });

function frame(id: string, overrides: Partial<ScreenshotRecord> = {}): ScreenshotRecord {
  return {
    id,
    sessionId: 'session',
    timestampMs: 1_000,
    frameNumber: 1,
    width: 1_920,
    height: 1_080,
    original,
    mimeType: 'image/png',
    ...overrides,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('preparePngScreenshots', () => {
  it('names lightweight screenshot metadata identically to the archive without encoding images', async () => {
    const webp = new Blob(['webp'], { type: 'image/webp' });
    const readBytes = vi.spyOn(webp, 'arrayBuffer');
    const records = [frame('original', { compressed: webp })];
    expect(describeScreenshots(records)).toEqual([
      { id: 'original', fileName: 'IMG_01.png', timestampMs: 1000, width: 1920, height: 1080 },
    ]);
    expect(readBytes).not.toHaveBeenCalled();
    const [asset] = await preparePngScreenshots([frame('original')], false);
    expect(asset?.fileName).toBe('IMG_01.png');
  });
  it('exports the clean presentation blob (cleanWebp/original) over legacy watermarked compressed for generated frames', async () => {
    const cleanWebp = new Blob(['clean presentation'], { type: 'image/png' });
    const [withClean] = await preparePngScreenshots([
      frame('automatic-clean', { generatedKeyframe: true, cleanWebp, compressed: modelPreview }),
    ]);
    expect(withClean?.blob).toBe(cleanWebp);
    expect(withClean?.dataUrl).toBe('data:image/png;base64,Y2xlYW4gcHJlc2VudGF0aW9u');

    const [fallbackOriginal] = await preparePngScreenshots([
      frame('automatic-orig', { generatedKeyframe: true, compressed: modelPreview }),
    ]);
    expect(fallbackOriginal?.blob).toBe(original);
  });

  it('skips reading PNG bytes when data URLs are omitted', async () => {
    const readBytes = vi.spyOn(original, 'arrayBuffer');
    const [asset] = await preparePngScreenshots([frame('automatic')], false);
    expect(asset?.dataUrl).toBe('');
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('never emits a raw generated duplicate of a committed annotation', async () => {
    const assets = await preparePngScreenshots([
      frame('edited', { annotated: annotation, annotationEdited: true, generatedKeyframe: true }),
      frame('reextracted', { generatedKeyframe: true }),
      frame('other-time', { generatedKeyframe: true, timestampMs: 2_000 }),
    ]);

    expect(assets.map(({ id }) => id)).toEqual(['edited', 'other-time']);
    expect(assets[0]).toMatchObject({ blob: annotation, aliases: ['reextracted'] });
  });

  it('replaces the linked parent and preserves each previous ID in an annotation chain', async () => {
    const finalAnnotation = new Blob(['final annotation'], { type: 'image/png' });
    const assets = await preparePngScreenshots([
      frame('original'),
      frame('first-annotation', { annotationOf: 'original', compressed: annotation }),
      frame('final-annotation', {
        annotationOf: 'first-annotation',
        compressed: finalAnnotation,
      }),
    ]);
    expect(assets.map(({ id }) => id)).toEqual(['final-annotation']);
    expect(assets[0]).toMatchObject({
      blob: finalAnnotation,
      aliases: ['first-annotation', 'original'],
    });
  });

  it('exports the most recently saved annotation and resolves sibling references to it', async () => {
    const finalAnnotation = new Blob(['final annotation'], { type: 'image/png' });
    const assets = await preparePngScreenshots([
      frame('original'),
      frame('a-latest', {
        annotationOf: 'original',
        annotationSavedAt: 3_000,
        compressed: finalAnnotation,
      }),
      frame('z-older', {
        annotationOf: 'original',
        annotationSavedAt: 2_000,
        compressed: annotation,
      }),
    ]);
    expect(assets.map(({ id }) => id)).toEqual(['a-latest']);
    expect(assets[0]).toMatchObject({
      blob: finalAnnotation,
      aliases: ['original', 'z-older'],
    });
  });

  it('recognizes a legacy annotation when exactly one generated frame has matching metadata', async () => {
    const assets = await preparePngScreenshots([
      frame('right-parent', { generatedKeyframe: true }),
      frame('other', {
        generatedKeyframe: true,
        original: new Blob(['extra bytes'], { type: 'image/png' }),
      }),
      frame('legacy', { generatedKeyframe: false, compressed: annotation }),
    ]);
    expect(assets.map(({ id }) => id)).toEqual(['legacy', 'other']);
    expect(assets[0]).toMatchObject({ blob: annotation, aliases: ['right-parent'] });
  });

  it('keeps each asset if a legacy annotation has multiple possible parents', async () => {
    const assets = await preparePngScreenshots([
      frame('first', { generatedKeyframe: true }),
      frame('second', { generatedKeyframe: true }),
      frame('legacy', { generatedKeyframe: false, compressed: annotation }),
    ]);
    expect(assets.map(({ id }) => id)).toEqual(['first', 'legacy', 'second']);
    expect(assets.every((asset) => !('aliases' in asset))).toBe(true);
  });
});

describe('prepareReportScreenshots', () => {
  it('passes through cleanWebp without PNG re-encoding in webp mode and preserves visualAnchor', async () => {
    const webpBlob = new Blob(['RIFFwebp'], { type: 'image/webp' });
    const [asset] = await prepareReportScreenshots(
      [
        frame('webp-frame', {
          generatedKeyframe: true,
          cleanWebp: webpBlob,
          visualAnchor: {
            nx: 0.42,
            ny: 0.61,
            box: { x: 0.35, y: 0.55, w: 0.14, h: 0.09 },
            label: '保存按钮',
          },
        }),
      ],
      { format: 'webp', includeDataUrl: true },
    );

    expect(asset?.blob).toBe(webpBlob);
    expect(asset?.dataUrl).toMatch(/^data:image\/webp;base64,/);
    expect(asset?.visualAnchor).toEqual({
      nx: 0.42,
      ny: 0.61,
      box: { x: 0.35, y: 0.55, w: 0.14, h: 0.09 },
      label: '保存按钮',
    });
  });
});

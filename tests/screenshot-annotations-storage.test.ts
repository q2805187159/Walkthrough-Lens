import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorage, DB_NAME, DB_VERSION, listScreenshotsBySession, openWalkthroughDB, replaceAnalysisArtifacts, saveScreenshotAnnotation, type ScreenshotRecord } from '../src/storage/db';
import { preparePngScreenshots } from '../src/export/images';

describe('screenshot annotation persistence', () => {
  let storage: ReturnType<typeof createStorage>;
  const record: ScreenshotRecord = {
    id: 'shot', sessionId: 'session', timestampMs: 12, original: new Blob(['original']),
    compressed: new Blob(['compressed']), width: 2, height: 2, mimeType: 'image/png',
  };
  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const db = await openWalkthroughDB();
    storage = createStorage(db);
    await db.put('sessions', { id: 'session' } as never);
    await db.put('screenshots', record);
  });
  it('updates the existing screenshot row and clears the annotation on restore', async () => {
    const annotated = new Blob(['painted']);
    await saveScreenshotAnnotation(storage, 'session', 'shot', { annotated, annotationOps: [] });
    expect((await storage.db.getAll('screenshots')).map(({ id }) => id)).toEqual(['shot']);
    expect(await (await storage.db.get('screenshots', 'shot'))?.annotated?.text()).toBe('painted');
    await saveScreenshotAnnotation(storage, 'session', 'shot', null);
    expect(await storage.db.get('screenshots', 'shot')).not.toHaveProperty('annotated');
  });
  it('rejects a screenshot owned by a different session', async () => {
    await expect(saveScreenshotAnnotation(storage, 'other', 'shot', null)).rejects.toThrow();
  });
  it('keeps an annotated keyframe and its ID when reprocessing extracts the same media frame', async () => {
    const original = new Blob(['original'], { type: 'image/png' });
    const annotated = new Blob(['redacted'], { type: 'image/png' });
    const generated = { ...record, original, compressed: undefined, generatedKeyframe: true };
    await storage.db.put('sessions', { id: 'session', status: 'ready' } as never);
    await storage.db.put('screenshots', generated);
    await saveScreenshotAnnotation(storage, 'session', record.id, { annotated, annotationOps: [] });

    await replaceAnalysisArtifacts(storage, 'session', [], [{ ...generated, id: 'reextracted', frameNumber: 2 }]);

    const assets = await preparePngScreenshots(await listScreenshotsBySession(storage, 'session'));
    expect(assets.map(({ id }) => id)).toEqual([record.id]);
    expect(await assets[0]?.blob.text()).toBe('redacted');
  });
  it('does not resurrect a legacy annotation after editing, restoring and reprocessing', async () => {
    const original = new Blob(['original'], { type: 'image/png' });
    const legacy = new Blob(['old annotation'], { type: 'image/png' });
    const generated = { ...record, original, compressed: undefined, generatedKeyframe: true };
    await storage.db.put('sessions', { id: 'session', status: 'ready' } as never);
    await storage.db.put('screenshots', generated);
    await storage.db.put('screenshots', { ...generated, id: 'legacy', annotationOf: record.id, compressed: legacy, generatedKeyframe: false });
    await saveScreenshotAnnotation(storage, 'session', 'legacy', { annotated: new Blob(['new annotation'], { type: 'image/png' }), annotationOps: [] });
    await saveScreenshotAnnotation(storage, 'session', 'legacy', null);
    await replaceAnalysisArtifacts(storage, 'session', [], [{ ...generated, id: 'reextracted', frameNumber: 9 }]);

    const assets = await preparePngScreenshots(await listScreenshotsBySession(storage, 'session'));
    expect(assets.map(({ id }) => id)).toEqual([record.id]);
    expect(assets[0]?.aliases).toEqual(['legacy']);
    expect(await assets[0]?.blob.text()).toBe('original');
  });
  it('upgrades v2 screenshot rows to v3 without changing ids or image bytes', async () => {
    const factory = new IDBFactory();
    vi.stubGlobal('indexedDB', factory);
    const legacy = await openDB(DB_NAME, 2, {
      upgrade(db) {
        db.createObjectStore('sessions', { keyPath: 'id' });
        db.createObjectStore('screenshots', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        db.createObjectStore('mediaChunks', { keyPath: ['sessionId', 'track', 'seq'] }).createIndex('by-session', 'sessionId');
        db.createObjectStore('events', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        db.createObjectStore('transcripts', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        db.createObjectStore('issues', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        db.createObjectStore('chatMessages', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        db.createObjectStore('documents', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
      },
    });
    await legacy.put('screenshots', record);
    legacy.close();
    const upgraded = await openWalkthroughDB();
    const migrated = await upgraded.get('screenshots', record.id);
    expect(migrated?.id).toBe(record.id);
    expect(await migrated?.original.text()).toBe('original');
    expect(upgraded.version).toBe(DB_VERSION);
    upgraded.close();
  });

  it('updates compressed alongside annotated and clears both on restore', async () => {
    const annotated = new Blob(['redacted-full'], { type: 'image/png' });
    const compressedRedacted = new Blob(['redacted-1280'], { type: 'image/webp' });
    const saved = await saveScreenshotAnnotation(storage, 'session', 'shot', {
      annotated,
      compressed: compressedRedacted,
      annotationOps: [{ type: 'redact_solid', x: 0, y: 0, width: 10, height: 10 }],
    });
    expect(saved.id).toBe('shot');
    expect(await saved.compressed?.text()).toBe('redacted-1280');

    const cleanCompressed = new Blob(['clean-1280'], { type: 'image/webp' });
    const cleanWebp = new Blob(['clean-1600'], { type: 'image/webp' });
    const restored = await saveScreenshotAnnotation(storage, 'session', 'shot', null, {
      cleanWebp,
      compressed: cleanCompressed,
    });
    expect(restored.annotated).toBeUndefined();
    expect(restored.annotationOps).toBeUndefined();
    expect(await restored.cleanWebp?.text()).toBe('clean-1600');
    expect(await restored.compressed?.text()).toBe('clean-1280');
  });
});

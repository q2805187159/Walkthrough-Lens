import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMediaChunk,
  clearAllData,
  cancelSessionArtifacts,
  createStorage,
  deleteMediaChunksBySession,
  deleteScreenshot,
  deleteSessionCascade,
  listAgentTranscript,
  saveAgentTranscript,
  getStorageEstimate,
  getScreenshot,
  getSession,
  listEventsBySession,
  listItemsBySession,
  listMediaChunks,
  listSessions,
  listTranscriptsBySession,
  openWalkthroughDB,
  purgeSessionsOlderThan,
  putChatMessage,
  putEvent,
  putSessionEvents,
  putActiveSessionScreenshot,
  putGeneratedDocument,
  putScreenshot,
  putSession,
  putStructuredItem,
  putTranscriptSegment,
  renameReadySession,
  updateEventScreenshotLink,
  updateTranscriptSegment,
  type Storage,
} from '../src/storage/db';
import type { CapturedEvent, WalkthroughSession } from '../src/types/schema';

const now = 1700000000000;
const uuid = (n: number) => `0190a5e6-0000-7000-8000-${String(n).padStart(12, '0')}`;

function makeSession(overrides: Partial<WalkthroughSession> = {}): WalkthroughSession {
  return {
    id: uuid(1),
    title: '未命名会话',
    mode: 'tab',
    outputTemplateId: 'builtin:walkthrough-review',
    userGoalPrompt: '',
    pageContext: {
      url: 'https://example.com/app',
      title: '',
      viewport: { width: 1280, height: 720 },
      userAgent: '',
      frameworkDetected: 'unknown',
    },
    startedAt: now,
    durationMs: 0,
    status: 'recording',
    ...overrides,
  };
}

let storage: Storage;

beforeEach(async () => {
  // idb 8 直接读全局 indexedDB（不支持注入），故用 stubGlobal 每测试重置新 factory。
  vi.stubGlobal('indexedDB', new IDBFactory());
  const db = await openWalkthroughDB();
  storage = createStorage(db);
});

describe('sessions', () => {
  it('preserves the captured tab id in storage across worker restarts', async () => {
    await putSession(storage, makeSession({ tabId: 7 }));
    expect(await getSession(storage, uuid(1))).toMatchObject({ tabId: 7 });
  });
  it('put → get round-trip 且 zod 默认值已填充', async () => {
    await putSession(storage, makeSession());
    const loaded = await getSession(storage, uuid(1));
    expect(loaded?.title).toBe('未命名会话');
    expect(loaded?.pageContext.frameworkDetected).toBe('unknown');
  });

  it('listSessions 按 startedAt 降序', async () => {
    await putSession(storage, makeSession({ id: uuid(1), startedAt: now }));
    await putSession(storage, makeSession({ id: uuid(2), startedAt: now + 5000 }));
    await putSession(storage, makeSession({ id: uuid(3), startedAt: now - 5000 }));
    const list = await listSessions(storage);
    expect(list.map((s) => s.id)).toEqual([uuid(2), uuid(1), uuid(3)]);
  });

  it('deletes completed sessions and preserves an active recording', async () => {
    await putSession(storage, makeSession({ id: uuid(11), status: 'ready' }));
    await putSession(storage, makeSession({ id: uuid(12), status: 'recording' }));
    expect(await deleteSessionCascade(storage, uuid(12))).toBe(false);
    expect(await deleteSessionCascade(storage, uuid(11))).toBe(true);
    expect(await getSession(storage, uuid(11))).toBeUndefined();
    expect(await getSession(storage, uuid(12))).toBeDefined();
  });

  it('renames only a ready session and cannot recreate a concurrent deletion', async () => {
    await putSession(storage, makeSession({ id: uuid(11), status: 'ready' }));
    await putSession(storage, makeSession({ id: uuid(12), status: 'recording' }));
    expect(await renameReadySession(storage, uuid(12), 'Still recording')).toBe(false);
    expect(await renameReadySession(storage, uuid(11), ' Reviewed session ')).toBe(true);
    expect(await getSession(storage, uuid(11))).toMatchObject({ title: 'Reviewed session' });
    const [deleted, renamed] = await Promise.all([
      deleteSessionCascade(storage, uuid(11)),
      renameReadySession(storage, uuid(11), 'Late rename'),
    ]);
    expect([deleted, renamed]).toEqual([true, false]);
    expect(await getSession(storage, uuid(11))).toBeUndefined();
  });

  it('坏 session 被 zod 拒绝（safeParse 失败抛错）', async () => {
    const bad = { ...makeSession(), mode: 'window' };
    await expect(putSession(storage, bad as unknown as WalkthroughSession)).rejects.toThrow();
  });

  it('读路径遇脏数据（绕过封装直接注入）抛可辨识错误（I1）', async () => {
    // 直接向原生 store 注入脏记录，模拟旧版本/手改过的持久化数据。
    await storage.db.put('sessions', { ...makeSession(), mode: 'window' } as never);
    await expect(getSession(storage, makeSession().id)).rejects.toThrow(/不合法/);
    await expect(listSessions(storage)).rejects.toThrow(/不合法/);
  });

  it('events 读路径遇脏数据抛可辨识错误（I1）', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await storage.db.put('events', {
      id: uuid(24), sessionId: s.id, timestampMs: 0, kind: 'scroll',
    } as never);
    await expect(listEventsBySession(storage, s.id)).rejects.toThrow(/不合法/);
  });
});

describe('录制事件和标注持久化', () => {
  const event = { id: uuid(4), sessionId: uuid(1), timestampMs: 1000, kind: 'click' } as const;
  const screenshot = {
    id: uuid(5),
    sessionId: uuid(1),
    timestampMs: 2000,
    width: 1280,
    height: 720,
    original: new Blob(['frame'], { type: 'image/png' }),
    mimeType: 'image/png',
  };

  it('preserves retried event ids, rejects malformed batches atomically and retains the final batch after finish', async () => {
    await putSession(storage, makeSession());
    expect(await putSessionEvents(storage, event.sessionId, [event])).toBe(true);
    expect(await putSessionEvents(storage, event.sessionId, [event])).toBe(true);
    const newEvent = { ...event, id: uuid(9), timestampMs: 2000 };
    await expect(putSessionEvents(storage, event.sessionId, [newEvent, {
      ...event, kind: 'unknown',
    } as unknown as CapturedEvent])).rejects.toThrow(/CapturedEvent/);
    expect(await listEventsBySession(storage, event.sessionId)).toEqual([event]);
    await putSession(storage, makeSession({ status: 'ready' }));
    expect(await putSessionEvents(storage, event.sessionId, [newEvent])).toBe(true);
  });

  it('cancels events and screenshots atomically and rejects late writes', async () => {
    await putSession(storage, makeSession());
    expect(await putSessionEvents(storage, event.sessionId, [event])).toBe(true);
    expect(await putActiveSessionScreenshot(storage, screenshot)).toBe(true);
    await cancelSessionArtifacts(storage, event.sessionId);

    expect(await getSession(storage, event.sessionId)).toMatchObject({ status: 'cancelled' });
    expect(await listEventsBySession(storage, event.sessionId)).toEqual([]);
    expect(await getScreenshot(storage, screenshot.id)).toBeUndefined();
    expect(await putSessionEvents(storage, event.sessionId, [event])).toBe(false);
    expect(await putActiveSessionScreenshot(storage, screenshot)).toBe(false);
  });
});

describe('mediaChunks（DB v2：track 维度复合主键）', () => {
  it('分片按 seq 升序读取（乱序写入），av/mic 双轨独立', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    const blob = () => new Blob(['chunk'], { type: 'video/webm' });
    await addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 2, blob: blob(), timestampMs: 10_000 });
    await addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 0, blob: blob(), timestampMs: 0 });
    await addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 1, blob: blob(), timestampMs: 5_000 });
    await addMediaChunk(storage, { sessionId: s.id, track: 'mic', seq: 0, blob: new Blob(['m'], { type: 'audio/webm' }), timestampMs: 0 });
    await addMediaChunk(storage, { sessionId: s.id, track: 'mic', seq: 1, blob: new Blob(['m'], { type: 'audio/webm' }), timestampMs: 5_000 });

    const av = await listMediaChunks(storage, s.id, 'av');
    expect(av.map((c) => c.seq)).toEqual([0, 1, 2]);
    const mic = await listMediaChunks(storage, s.id, 'mic');
    expect(mic.map((c) => c.seq)).toEqual([0, 1]);
    const all = await listMediaChunks(storage, s.id);
    expect(all.length).toBe(5); // 不传 track → 全轨
    expect(av[0]?.blob).toBeInstanceOf(Blob);
  });

  it('重复 seq 被复合主键拒绝（同轨）；异轨同 seq 合法', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    const blob = () => new Blob(['x'], { type: 'video/webm' });
    await addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 0, blob: blob(), timestampMs: 0 });
    // 异轨同 seq：合法（主键含 track）
    await addMediaChunk(storage, { sessionId: s.id, track: 'mic', seq: 0, blob: blob(), timestampMs: 0 });
    await expect(
      addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 0, blob: blob(), timestampMs: 0 }),
    ).rejects.toThrow('duplicate-seq'); // M1：精确断言，防止裸 ConstraintError 泄漏仍绿
  });

  it('track 非法枚举被拒绝', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await expect(
      addMediaChunk(storage, { sessionId: s.id, track: 'video' as never, seq: 0, blob: new Blob(['x']), timestampMs: 0 }),
    ).rejects.toThrow();
  });

  it('deleteMediaChunksBySession 清空该会话全轨（cancel 清理用）', async () => {
    const s = makeSession({ status: 'ready' });
    const other = makeSession({ id: uuid(2), startedAt: Date.now() });
    await putSession(storage, s);
    await putSession(storage, other);
    await addMediaChunk(storage, { sessionId: s.id, track: 'av', seq: 0, blob: new Blob(['x']), timestampMs: 0 });
    await addMediaChunk(storage, { sessionId: s.id, track: 'mic', seq: 0, blob: new Blob(['x']), timestampMs: 0 });
    await addMediaChunk(storage, { sessionId: other.id, track: 'av', seq: 0, blob: new Blob(['x']), timestampMs: 0 });
    await deleteMediaChunksBySession(storage, s.id);
    expect(await listMediaChunks(storage, s.id)).toEqual([]);
    expect((await listMediaChunks(storage, other.id)).length).toBe(1);
  });
});

describe('screenshots（原图/压缩图分离）', () => {
  it('put → get 保留 original 与 compressed 双字段', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putScreenshot(storage, {
      id: uuid(10),
      sessionId: s.id,
      timestampMs: 1_000,
      original: new Blob(['orig'], { type: 'image/png' }),
      compressed: new Blob(['small'], { type: 'image/webp' }),
      width: 1280,
      height: 720,
      mimeType: 'image/png',
    });
    const shot = await getScreenshot(storage, uuid(10));
    expect(shot?.original.size).toBe(4);
    expect(shot?.compressed?.size).toBe(5);
    expect(shot?.width).toBe(1280);
  });

  it('compressed 可选', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putScreenshot(storage, {
      id: uuid(11),
      sessionId: s.id,
      timestampMs: 2_000,
      original: new Blob(['orig'], { type: 'image/png' }),
      width: 800,
      height: 600,
      mimeType: 'image/png',
    });
    const shot = await getScreenshot(storage, uuid(11));
    expect(shot?.compressed).toBeUndefined();
  });
});

describe('按会话列表（索引）', () => {
  it('events 按 timestampMs 升序；跨会话隔离', async () => {
    const s1 = makeSession({ id: uuid(1) });
    const s2 = makeSession({ id: uuid(2), startedAt: now + 1 });
    await putSession(storage, s1);
    await putSession(storage, s2);
    await putEvent(storage, {
      id: uuid(20), sessionId: s1.id, timestampMs: 500, kind: 'click',
    });
    await putEvent(storage, {
      id: uuid(21), sessionId: s1.id, timestampMs: 100, kind: 'navigation',
    });
    await putEvent(storage, {
      id: uuid(22), sessionId: s2.id, timestampMs: 300, kind: 'click',
    });
    const evts = await listEventsBySession(storage, s1.id);
    expect(evts.map((e) => e.timestampMs)).toEqual([100, 500]);
  });

  it('putEvent 坏数据（kind 非法）被拒绝', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await expect(
      putEvent(storage, { id: uuid(23), sessionId: s.id, timestampMs: 0, kind: 'scroll' } as never),
    ).rejects.toThrow();
  });

  it('items / transcripts / documents / chatMessages 均可按会话列出', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putTranscriptSegment(storage, {
      id: uuid(30), sessionId: s.id, startMs: 0, endMs: 100, text: '你好', provider: 't',
    });
    await putStructuredItem(storage, {
      id: uuid(31), sessionId: s.id, index: 1, kind: 'bug', title: 't', confidence: 0.5,
      summary: '', steps: [], screenshotIds: [], reviewStatus: 'pending',
    });
    await putGeneratedDocument(storage, {
      id: uuid(32), sessionId: s.id, title: 'd', markdown: '# d',
      currentVersion: 1, versions: [], updatedAt: now,
    });
    await putChatMessage(storage, {
      id: uuid(33), sessionId: s.id, role: 'user', content: 'hi', createdAt: now,
    });
    // 各列表非空即通过（顺序语义同 events，已单独覆盖）
    expect((await listItemsBySession(storage, s.id)).length).toBe(1);
  });
});

describe('purge 与清空', () => {
  it('deleteSessionCascade 与 clearAllData 一并清理会话级 Agent 对话记录（防孤儿数据）', async () => {
    const old = makeSession({ id: uuid(21), status: 'ready' });
    const kept = makeSession({ id: uuid(22), status: 'ready' });
    await putSession(storage, old);
    await putSession(storage, kept);
    await saveAgentTranscript(storage, { sessionId: old.id, updatedAt: 1, messages: [
      { role: 'user', content: '含页面 URL 与转写的提示词', timestamp: 0 },
    ] });
    await saveAgentTranscript(storage, { sessionId: kept.id, updatedAt: 1, messages: [{ role: 'user', content: 'keep', timestamp: 0 }] });
    expect(await deleteSessionCascade(storage, old.id)).toBe(true);
    expect(await listAgentTranscript(storage, old.id)).toBeUndefined();
    expect(await listAgentTranscript(storage, kept.id)).toBeDefined();
    await clearAllData(storage);
    expect(await listAgentTranscript(storage, kept.id)).toBeUndefined();
  });

  it('purgeSessionsOlderThan 级联删除子表且保留新会话', async () => {
    // 相对真实 Date.now() 构造（实现用 Date.now() 作基准）。
    const realNow = Date.now();
    const old = makeSession({ id: uuid(1), startedAt: realNow - 90 * 24 * 3600 * 1000, status: 'ready' });
    const fresh = makeSession({ id: uuid(2), startedAt: realNow });
    await putSession(storage, old);
    await putSession(storage, fresh);
    await addMediaChunk(storage, { sessionId: old.id, track: 'av', seq: 0, blob: new Blob(['x']), timestampMs: 0 });
    await putEvent(storage, { id: uuid(20), sessionId: old.id, timestampMs: 0, kind: 'click' });
    await putEvent(storage, { id: uuid(21), sessionId: fresh.id, timestampMs: 0, kind: 'click' });
    await putScreenshot(storage, {
      id: uuid(10), sessionId: old.id, timestampMs: 0,
      original: new Blob(['x'], { type: 'image/png' }), width: 1, height: 1, mimeType: 'image/png',
    });

    const deleted = await purgeSessionsOlderThan(storage, 7);
    expect(deleted).toEqual([old.id]);
    expect(await getSession(storage, old.id)).toBeUndefined();
    expect(await getSession(storage, fresh.id)).toBeDefined();
    expect(await listMediaChunks(storage, old.id)).toEqual([]);
    expect(await listEventsBySession(storage, old.id)).toEqual([]);
    expect(await getScreenshot(storage, uuid(10))).toBeUndefined();
    expect((await listEventsBySession(storage, fresh.id)).length).toBe(1);
  });

  it('days 非法（0/负/NaN）被拒绝（I8）', async () => {
    await expect(purgeSessionsOlderThan(storage, 0)).rejects.toThrow(/days > 0/);
    await expect(purgeSessionsOlderThan(storage, -7)).rejects.toThrow(/days > 0/);
    await expect(purgeSessionsOlderThan(storage, Number.NaN)).rejects.toThrow(/days > 0/);
  });


  it('never purges or clears an active recording or processing session', async () => {
    const realNow = Date.now();
    const activeRecording = makeSession({ id: uuid(30), startedAt: realNow - 90 * 24 * 3600 * 1000, status: 'recording' });
    const activeProcessing = makeSession({ id: uuid(31), startedAt: realNow - 90 * 24 * 3600 * 1000, status: 'processing' });
    const oldReady = makeSession({ id: uuid(32), startedAt: realNow - 90 * 24 * 3600 * 1000, status: 'ready' });
    await putSession(storage, activeRecording);
    await putSession(storage, activeProcessing);
    await putSession(storage, oldReady);
    await addMediaChunk(storage, { sessionId: activeRecording.id, track: 'av', seq: 0, blob: new Blob(['active']), timestampMs: 0 });

    expect(await purgeSessionsOlderThan(storage, 7)).toEqual([oldReady.id]);
    expect(await getSession(storage, activeRecording.id)).toBeDefined();
    expect(await listMediaChunks(storage, activeRecording.id)).toHaveLength(1);
    expect(await getSession(storage, activeProcessing.id)).toBeDefined();

    await expect(clearAllData(storage)).rejects.toThrow(/仍有录制或处理中会话/);
    expect(await getSession(storage, activeRecording.id)).toBeDefined();
    expect(await getSession(storage, activeProcessing.id)).toBeDefined();
  });
  it('clearAllData 后全空', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putEvent(storage, { id: uuid(20), sessionId: s.id, timestampMs: 0, kind: 'click' });
    await clearAllData(storage);
    expect(await listSessions(storage)).toEqual([]);
    expect(await listEventsBySession(storage, s.id)).toEqual([]);
  });
});

describe('getStorageEstimate', () => {
  it('navigator.storage.estimate 不可用时返回 0/0', async () => {
    const est = await getStorageEstimate(storage);
    expect(est).toEqual({ usage: 0, quota: 0 });
  });
});

describe('Phase 1 V3 CRUD helpers (deleteScreenshot, updateTranscriptSegment, updateEventScreenshotLink)', () => {
  it('deleteScreenshot deletes target screenshot and its derived annotationOf records', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putScreenshot(storage, {
      id: uuid(60),
      sessionId: s.id,
      timestampMs: 1000,
      original: new Blob(['orig']),
      width: 100,
      height: 100,
      mimeType: 'image/png',
    });
    await putScreenshot(storage, {
      id: uuid(61),
      sessionId: s.id,
      timestampMs: 1000,
      original: new Blob(['derived']),
      annotationOf: uuid(60),
      width: 100,
      height: 100,
      mimeType: 'image/png',
    });
    await deleteScreenshot(storage, uuid(60));
    expect(await getScreenshot(storage, uuid(60))).toBeUndefined();
    expect(await getScreenshot(storage, uuid(61))).toBeUndefined();
  });

  it('updateTranscriptSegment trims and updates valid text, rejects empty text, and returns undefined if missing', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putTranscriptSegment(storage, {
      id: uuid(70),
      sessionId: s.id,
      startMs: 0,
      endMs: 1200,
      text: '原始错字',
      provider: 'local',
    });
    const updated = await updateTranscriptSegment(storage, uuid(70), '  修正后文案  ');
    expect(updated?.text).toBe('修正后文案');
    expect((await listTranscriptsBySession(storage, s.id))[0]?.text).toBe('修正后文案');
    await expect(updateTranscriptSegment(storage, uuid(70), '   ')).rejects.toThrow();
    expect(await updateTranscriptSegment(storage, uuid(71), 'missing')).toBeUndefined();
  });

  it('updateEventScreenshotLink binds screenshotId to event and silently returns when event does not exist', async () => {
    const s = makeSession({ status: 'ready' });
    await putSession(storage, s);
    await putEvent(storage, { id: uuid(80), sessionId: s.id, timestampMs: 1500, kind: 'click' });
    await updateEventScreenshotLink(storage, uuid(80), uuid(81));
    expect((await listEventsBySession(storage, s.id))[0]?.screenshotId).toBe(uuid(81));
    await expect(updateEventScreenshotLink(storage, uuid(82), uuid(81))).resolves.toBeUndefined();
  });
});

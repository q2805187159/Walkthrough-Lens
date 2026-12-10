/**
 * IndexedDB 存储层（用户 Stage 1 指令 §4 + RFC §5.6 L6）。
 *
 * 设计要点：
 * - mediaChunks 复合主键 ['sessionId','seq']：防乱序/重复分片（长录屏防 OOM 的
 *   5 秒分片写入目标表）；读取按主键升序即自然时间序。
 * - screenshots 原图/压缩图分离字段（原图导出用，压缩图送模型用）。
 * - 所有 schema 化实体入库前 zod parse（脏数据拒绝，Review Focus #1）。
 * - purgeSessionsOlderThan 按 sessionId 级联清 8 张子表（防孤儿数据，RF #4）。
 * - 依赖注入：openWalkthroughDB 可传 IDBFactory（测试用 fake-indexeddb）。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { resolveScreenshotPresentation, screenshotMediaKey } from '../shared/screenshotPresentation';
import { collectReportScreenshotIds, parseReportDocument } from '../report/schema';
import {
  CapturedEventSchema,
  ChatMessageSchema,
  GeneratedDocumentSchema,
  StructuredItemSchema,
  TranscriptSegmentSchema,
  WalkthroughSessionSchema,
  type CapturedEvent,
  type ChatMessage,
  type GeneratedDocument,
  type StructuredItem,
  type TranscriptSegment,
  type WalkthroughSession,
} from '../types/schema';

export const DB_NAME = 'walkthrough-lens';
export const DB_VERSION = 5;

/* ---------------------------------- 模式 ---------------------------------- */

interface WalkthroughDB extends DBSchema {
  sessions: {
    key: string;
    value: WalkthroughSession;
    indexes: { 'by-startedAt': number };
  };
  events: {
    key: string;
    value: CapturedEvent;
    indexes: { 'by-session': string };
  };
  transcripts: {
    key: string;
    value: TranscriptSegment;
    indexes: { 'by-session': string };
  };
  issues: {
    key: string;
    value: StructuredItem;
    indexes: { 'by-session': string };
  };
  chatMessages: {
    key: string;
    value: ChatMessage;
    indexes: { 'by-session': string };
  };
  documents: {
    key: string;
    value: GeneratedDocument;
    indexes: { 'by-session': string };
  };
  screenshots: {
    key: string;
    value: ScreenshotRecord;
    indexes: { 'by-session': string };
  };
  mediaChunks: {
    key: [string, string, number];
    value: MediaChunkRecord;
    indexes: { 'by-session': string };
  };
  /** v4：会话级 pi Agent 对话记录（含工具调用），keyPath = sessionId，每会话一条。 */
  agentTranscripts: {
    key: string;
    value: AgentTranscriptRecord;
    indexes: { 'by-session': string };
  };
  /** v5：Agent 单次运行的增量检查点与遥测记录，keyPath = runId。 */
  agentRuns: {
    key: string;
    value: AgentRunRecord;
    indexes: { 'by-session': string };
  };
  /** v5：每轮运行前的完整多步回溯快照（同步绑定报告与对话），keyPath = id。 */
  checkpoints: {
    key: string;
    value: SessionCheckpointRecord;
    indexes: { 'by-session': string };
  };
  /** v5：视觉关键帧语义缓存（避免重复查看大图），keyPath = screenshotId。 */
  frameVisionCache: {
    key: string;
    value: FrameVisionCacheRecord;
    indexes: { 'by-session': string };
  };
}

export interface MediaChunkRecord {
  sessionId: string;
  /** 'av'=混合音视频轨（MediaRecorder 混合流）；'mic'=独立纯净麦克风轨（供 ASR） */
  track: 'av' | 'mic';
  seq: number;
  blob: Blob;
  timestampMs: number;
}

export interface ScreenshotVisualAnchor {
  /** 归一化焦点中心 X（0..1） */
  nx: number;
  /** 归一化焦点中心 Y（0..1） */
  ny: number;
  /** 归一化目标元素包围盒（0..1） */
  box?: { x: number; y: number; w: number; h: number };
  /** 人类可读控件标签，例如「提交订单」按钮 */
  label?: string;
  actionKind?: 'click' | 'input' | 'navigation' | 'manual_mark' | 'annotation_draw' | 'error';
}

export interface ScreenshotRecord {
  id: string;
  sessionId: string;
  timestampMs: number;
  /** 原始高清帧（还原和重新编辑用） */
  original: Blob;
  /** 干净无水印高清展示图（最长边 1600px，WebP 0.86），供人类报告与编辑器预览 */
  cleanWebp?: Blob;
  /** 压缩标注帧（送模型用，可选） */
  compressed?: Blob;
  width: number;
  height: number;
  mimeType: string;
  /** 自动抽帧编号；手动截图不设置。 */
  frameNumber?: number;
  /** 处理引擎生成的帧可安全替换；手动采集帧保留。 */
  generatedKeyframe?: boolean;
  /** 关联的主触发事件 ID */
  eventId?: string;
  /** 结构化视觉锚点（供报告非破坏性 SVG 聚光圈、编号圆标与特写放大镜使用） */
  visualAnchor?: ScreenshotVisualAnchor;
  annotationOf?: string;
  annotationSavedAt?: number;
  annotated?: Blob;
  annotationOps?: AnnotationOp[];
  /** Legacy flat annotation used to replay newly added vector operations. */
  annotationBase?: Blob;
  /** v3 已提交过标注或还原，旧版引用仍指向该记录。 */
  annotationEdited?: boolean;
}

export type AnnotationColor = '#EF4444' | '#2563EB' | '#F59E0B' | '#0F172A';

export type AnnotationOp =
  | {
      type: 'rect' | 'arrow' | 'mosaic' | 'redact_solid';
      x: number;
      y: number;
      width: number;
      height: number;
      color?: AnnotationColor;
      strokeWidth?: number;
      mosaicSize?: number;
      styleVersion?: 2;
    }
  | {
      type: 'pen';
      points: Array<{ x: number; y: number }>;
      color?: AnnotationColor;
      strokeWidth?: number;
      styleVersion?: 2;
    }
  | {
      type: 'pin';
      x: number;
      y: number;
      number: number;
      color?: AnnotationColor;
      styleVersion?: 2;
    }
  | {
      type: 'text';
      x: number;
      y: number;
      text: string;
      color?: AnnotationColor;
      styleVersion?: 2;
    };

/** 存储上下文：薄句柄，独立函数携带（便于测试与跨上下文复用）。 */
export type Storage = { db: IDBPDatabase<WalkthroughDB> };

/* --------------------------------- 打开/建库 --------------------------------- */

/**
 * 打开/升级数据库。idb 8 的 openDB 直接读全局 indexedDB（不支持工厂注入），
 * 测试通过 vi.stubGlobal('indexedDB', new IDBFactory()) 提供假实现。
 */
export async function openWalkthroughDB(): Promise<IDBPDatabase<WalkthroughDB>> {
  return openDB<WalkthroughDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, transaction) {
      // v1→v2：mediaChunks 主键加 track 维度（['sessionId','track','seq']）。
      // 开发期无存量数据（Stage 1 Ruling）：直接删旧 store 重建；正式版若出现
      // 存量用户，须改为读旧写新的数据迁移。
      if (oldVersion < 2 && db.objectStoreNames.contains('mediaChunks')) {
        db.deleteObjectStore('mediaChunks');
      }
      if (!db.objectStoreNames.contains('mediaChunks')) {
        db.createObjectStore('mediaChunks', { keyPath: ['sessionId', 'track', 'seq'] }).createIndex(
          'by-session',
          'sessionId',
        );
      }
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'id' }).createIndex('by-startedAt', 'startedAt');
      }
      for (const store of ['events', 'transcripts', 'issues', 'chatMessages', 'documents', 'screenshots'] as const) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'id' }).createIndex('by-session', 'sessionId');
        }
      }
      // v3→v4：新增 agentTranscripts（会话级 Agent 对话记录），按 sessionId 建索引以便
      // deleteSessionCascade / purge / clearAllData 像其他子表一样级联清理。只新增 store，不删旧数据。
      if (!db.objectStoreNames.contains('agentTranscripts')) {
        db.createObjectStore('agentTranscripts', { keyPath: 'sessionId' }).createIndex('by-session', 'sessionId');
      } else {
        // A database already at v4 from an earlier build has the store but not the index.
        const existing = transaction.objectStore('agentTranscripts');
        if (!existing.indexNames.contains('by-session')) existing.createIndex('by-session', 'sessionId');
      }
      // v4→v5：增量新增 agentRuns / checkpoints / frameVisionCache，保留全部旧数据。
      if (!db.objectStoreNames.contains('agentRuns')) {
        db.createObjectStore('agentRuns', { keyPath: 'runId' }).createIndex('by-session', 'sessionId');
      }
      if (!db.objectStoreNames.contains('checkpoints')) {
        db.createObjectStore('checkpoints', { keyPath: 'id' }).createIndex('by-session', 'sessionId');
      }
      if (!db.objectStoreNames.contains('frameVisionCache')) {
        db.createObjectStore('frameVisionCache', { keyPath: 'screenshotId' }).createIndex('by-session', 'sessionId');
      }
    },
  });
}

export function createStorage(db: IDBPDatabase<WalkthroughDB>): Storage {
  return { db };
}

/* ---------------------------------- 校验工具 ---------------------------------- */

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, entity: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new Error(`[wl:db] ${entity} 数据不合法：${r.error.message}`);
  }
  return r.data;
}

/* ------------------------------ 读路径校验（I1） ------------------------------ */

/** 读路径校验：旧版本/手改过的持久化数据必须在读出时被拒绝（可辨识错误），绝不静默透传。 */
function parseRead<T>(schema: z.ZodType<T>, value: unknown, entity: string, id?: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    const where = id ? `（id=${id}）` : '';
    throw new Error(`[wl:db] ${entity} 读出数据不合法${where}：${r.error.message}`);
  }
  return r.data;
}

/* --------------------------------- sessions --------------------------------- */

export async function putSession(storage: Storage, s: WalkthroughSession): Promise<void> {
  const parsed = parseOrThrow(WalkthroughSessionSchema, s, 'WalkthroughSession');
  await storage.db.put('sessions', parsed);
}

export async function renameReadySession(storage: Storage, sessionId: string, rawTitle: string): Promise<boolean> {
  const title = rawTitle.trim();
  if (!title) return false;
  const transaction = storage.db.transaction('sessions', 'readwrite');
  const current = await transaction.store.get(sessionId);
  const ready = current?.status === 'ready';
  if (ready) await transaction.store.put({ ...current, title });
  await transaction.done;
  return ready;
}

export async function getSession(
  storage: Storage,
  id: string,
): Promise<WalkthroughSession | undefined> {
  const raw = await storage.db.get('sessions', id);
  return raw === undefined ? undefined : parseRead(WalkthroughSessionSchema, raw, 'WalkthroughSession', id);
}

export async function setSessionStartedAt(storage: Storage, sessionId: string, startedAt: number): Promise<void> {
  const tx = storage.db.transaction('sessions', 'readwrite');
  const session = await tx.store.get(sessionId);
  if (session?.status === 'recording') {
    await tx.store.put(WalkthroughSessionSchema.parse({ ...session, startedAt }));
  }
  await tx.done;
}

export async function listSessions(storage: Storage): Promise<WalkthroughSession[]> {
  const all = await storage.db.getAll('sessions');
  return all
    .map((s) => parseRead(WalkthroughSessionSchema, s, 'WalkthroughSession', s.id))
    .sort((a, b) => b.startedAt - a.startedAt);
}

/* -------------------------------- mediaChunks -------------------------------- */

export async function addMediaChunk(
  storage: Storage,
  c: MediaChunkRecord,
): Promise<void> {
  if (c.track !== 'av' && c.track !== 'mic') {
    throw new Error(`[wl:db] mediaChunk track 必须是 'av' | 'mic'，收到 ${String(c.track)}`);
  }
  if (!Number.isInteger(c.seq) || c.seq < 0) {
    throw new Error('[wl:db] mediaChunk seq 必须为非负整数');
  }
  try {
    // add（非 put）：复合主键 [sessionId, track, seq] 重复写入时抛 ConstraintError，
    // 防止分片乱序/重放导致的数据覆盖（put 是 upsert 语义，会静默覆盖）。
    await storage.db.add('mediaChunks', c);
  } catch (err) {
    if (err instanceof Error && /ConstraintError/i.test(err.name ?? '')) {
      throw new Error('duplicate-seq', { cause: err });
    }
    throw err;
  }
}

export async function listMediaChunks(
  storage: Storage,
  sessionId: string,
  track?: 'av' | 'mic',
): Promise<MediaChunkRecord[]> {
  const all = await storage.db.getAllFromIndex('mediaChunks', 'by-session', sessionId);
  const sorted = all.sort((a, b) => a.seq - b.seq);
  return track === undefined ? sorted : sorted.filter((c) => c.track === track);
}

export async function deleteMediaChunksBySession(
  storage: Storage,
  sessionId: string,
): Promise<void> {
  const tx = storage.db.transaction('mediaChunks', 'readwrite');
  const idx = tx.objectStore('mediaChunks').index('by-session');
  let cursor = await idx.openCursor(IDBKeyRange.only(sessionId));
  while (cursor) {
    await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.done;
}

/* -------------------------------- screenshots -------------------------------- */

export async function putScreenshot(storage: Storage, r: ScreenshotRecord): Promise<void> {
  await storage.db.put('screenshots', r);
}

export async function deleteScreenshot(storage: Storage, id: string): Promise<void> {
  const tx = storage.db.transaction('screenshots', 'readwrite');
  const store = tx.objectStore('screenshots');
  const target = await store.get(id);
  if (target) {
    const sessionShots = await store.index('by-session').getAll(target.sessionId);
    const derivedIds = sessionShots
      .filter((shot) => shot.annotationOf === id)
      .map((shot) => shot.id);
    await Promise.all([
      store.delete(id),
      ...derivedIds.map((derivedId) => store.delete(derivedId)),
    ]);
  } else {
    await store.delete(id);
  }
  await tx.done;
}

export async function saveScreenshotAnnotation(
  storage: Storage,
  sessionId: string,
  screenshotId: string,
  edit: {
    annotated: Blob;
    compressed?: Blob;
    annotationOps: AnnotationOp[];
    annotationBase?: Blob;
  } | null,
  restoreBlobs?: { cleanWebp?: Blob; compressed?: Blob },
): Promise<ScreenshotRecord> {
  const tx = storage.db.transaction(['sessions', 'screenshots'], 'readwrite');
  const [session, screenshots] = await Promise.all([
    tx.objectStore('sessions').get(sessionId),
    tx.objectStore('screenshots').index('by-session').getAll(sessionId),
  ]);
  const group = resolveScreenshotPresentation(screenshots).find(
    ({ record, aliases }) => record.id === screenshotId || aliases.includes(screenshotId),
  );
  const screenshot = group?.canonical ?? group?.record;
  if (!session || !screenshot) {
    await tx.done.catch(() => undefined);
    throw new Error('截图不存在或不属于当前会话');
  }
  screenshot.annotationEdited = true;
  const legacyFlat = group?.record !== screenshot ? group?.record?.compressed : undefined;
  screenshot.annotationSavedAt = Date.now();
  if (edit) {
    screenshot.annotated = edit.annotated;
    screenshot.annotationOps = edit.annotationOps;
    if (edit.compressed) screenshot.compressed = edit.compressed;
    const base = edit.annotationBase ?? legacyFlat;
    if (base) screenshot.annotationBase = base;
  } else {
    delete screenshot.annotated;
    delete screenshot.annotationOps;
    delete screenshot.annotationBase;
    if (restoreBlobs?.cleanWebp) screenshot.cleanWebp = restoreBlobs.cleanWebp;
    if (restoreBlobs?.compressed) {
      screenshot.compressed = restoreBlobs.compressed;
    } else if (screenshot.annotationOf) {
      delete screenshot.compressed;
    }
  }
  await Promise.all([tx.objectStore('screenshots').put(screenshot), tx.done]);
  return screenshot;
}

export async function putReadySessionScreenshot(storage: Storage, record: ScreenshotRecord): Promise<boolean> {
  const tx = storage.db.transaction(['sessions', 'screenshots'], 'readwrite');
  const session = await tx.objectStore('sessions').get(record.sessionId);
  const accepted = session?.status === 'ready';
  if (accepted) await Promise.all([tx.objectStore('screenshots').add(record), tx.done]);
  else await tx.done;
  return accepted;
}

/** 原子替换一个会话的派生转写和自动关键帧，保留录制原始分片与手动截图。 */
export async function replaceAnalysisArtifacts(
  storage: Storage,
  sessionId: string,
  transcripts: TranscriptSegment[],
  keyframes: ScreenshotRecord[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const parsedTranscripts = transcripts.map((segment) => parseOrThrow(TranscriptSegmentSchema, segment, 'TranscriptSegment'));
  if (parsedTranscripts.some((segment) => segment.sessionId !== sessionId)) {
    throw new Error('[wl:db] transcript sessionId 与目标会话不一致');
  }
  if (keyframes.some((frame) => frame.sessionId !== sessionId || frame.generatedKeyframe !== true)) {
    throw new Error('[wl:db] 自动关键帧必须属于目标会话并标记 generatedKeyframe');
  }

  const tx = storage.db.transaction(['sessions', 'transcripts', 'screenshots', 'issues', 'documents'], 'readwrite');
  const done = tx.done;
  void done.catch(() => undefined);
  function abort() {
    try { tx.abort(); } catch { /* The transaction already finished. */ }
  }
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const session = await tx.objectStore('sessions').get(sessionId);
    if (session?.status !== 'ready') throw new Error('[wl:db] 仅可写入 ready 会话的分析结果');
    const transcriptStore = tx.objectStore('transcripts');
    let transcriptCursor = await transcriptStore.index('by-session').openCursor(sessionId);
    while (transcriptCursor) {
      await transcriptCursor.delete();
      transcriptCursor = await transcriptCursor.continue();
    }

    const screenshotStore = tx.objectStore('screenshots');
    const [screenshots, items, documents] = await Promise.all([
      screenshotStore.index('by-session').getAll(sessionId),
      tx.objectStore('issues').index('by-session').getAll(sessionId),
      tx.objectStore('documents').index('by-session').getAll(sessionId),
    ]);
    const retainedIds = new Set(items.flatMap((item) => [
      ...item.screenshotIds,
      ...item.steps.flatMap((step) => step.screenshotId ? [step.screenshotId] : []),
    ]));
    for (const doc of documents) {
      for (const markdown of [doc.markdown, ...doc.versions.map((version) => version.markdown)]) {
        for (const match of markdown.matchAll(/screenshot:([^)\s]+)/g)) retainedIds.add(match[1]!);
      }
      for (const rawReport of [doc.reportJson, ...doc.versions.map((version) => version.reportJson)]) {
        const parsedReport = parseReportDocument(rawReport);
        if (parsedReport) {
          for (const screenshotId of collectReportScreenshotIds(parsedReport)) {
            retainedIds.add(screenshotId);
          }
        }
      }
    }
    const retainedKeys = new Set<string>();
    for (const { record, canonical, aliases } of resolveScreenshotPresentation(screenshots)) {
      const ids = [record.id, ...aliases];
      if (record.annotated || record.annotationEdited || record.annotationOf || aliases.length > 0
        || ids.some((id) => retainedIds.has(id))) {
        for (const id of ids) retainedIds.add(id);
        if ((canonical ?? record).generatedKeyframe || record.annotationOf || aliases.length > 0) {
          retainedKeys.add(screenshotMediaKey(record));
        }
      }
    }

    signal?.throwIfAborted();
    await Promise.all([
      ...parsedTranscripts.map((segment) => transcriptStore.add(segment)),
      ...screenshots.filter((frame) => frame.generatedKeyframe && !retainedIds.has(frame.id))
        .map((frame) => screenshotStore.delete(frame.id)),
      ...keyframes.filter((frame) => !retainedKeys.has(screenshotMediaKey(frame)))
        .map((frame) => screenshotStore.add(frame)),
      done,
    ]);
  } catch (error) {
    abort();
    await done.catch(() => undefined);
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export async function putActiveSessionScreenshot(storage: Storage, record: ScreenshotRecord): Promise<boolean> {
  const tx = storage.db.transaction(['sessions', 'screenshots'], 'readwrite');
  const session = await tx.objectStore('sessions').get(record.sessionId);
  const accepted = session?.status === 'recording' || session?.status === 'paused';
  if (accepted) await tx.objectStore('screenshots').put(record);
  await tx.done;
  return accepted;
}

export async function getScreenshot(
  storage: Storage,
  id: string,
): Promise<ScreenshotRecord | undefined> {
  return storage.db.get('screenshots', id);
}

export async function listScreenshotsBySession(
  storage: Storage,
  sessionId: string,
): Promise<ScreenshotRecord[]> {
  return (await storage.db.getAllFromIndex('screenshots', 'by-session', sessionId))
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

export async function putEvent(storage: Storage, e: CapturedEvent): Promise<void> {
  await storage.db.put('events', parseOrThrow(CapturedEventSchema, e, 'CapturedEvent'));
}

export async function updateEventScreenshotLink(
  storage: Storage,
  eventId: string,
  screenshotId: string,
): Promise<void> {
  const tx = storage.db.transaction('events', 'readwrite');
  const existing = await tx.store.get(eventId);
  if (!existing) {
    await tx.done;
    return;
  }
  const parsed = parseOrThrow(CapturedEventSchema, { ...existing, screenshotId }, 'CapturedEvent');
  await tx.store.put(parsed);
  await tx.done;
}

/** 与取消事务共用 sessions 锁，防止收尾时留下孤立事件。 */
export async function putSessionEvents(storage: Storage, sessionId: string, events: CapturedEvent[]): Promise<boolean> {
  const records = events.map((event) => parseOrThrow(CapturedEventSchema, event, 'CapturedEvent'));
  if (records.some((event) => event.sessionId !== sessionId)) return false;

  const tx = storage.db.transaction(['sessions', 'events'], 'readwrite');
  const session = await tx.objectStore('sessions').get(sessionId);
  const accepted = session !== undefined && session.status !== 'cancelled' && session.status !== 'failed';
  if (accepted) {
    const eventStore = tx.objectStore('events');
    await Promise.all(records.map((event) => eventStore.put(event)));
  }
  await tx.done;
  return accepted;
}

export async function cancelSessionArtifacts(storage: Storage, sessionId: string): Promise<void> {
  const tx = storage.db.transaction(['sessions', 'events', 'screenshots'], 'readwrite');
  const sessions = tx.objectStore('sessions');
  const session = await sessions.get(sessionId);
  if (session) await sessions.put({ ...session, status: 'cancelled', endedAt: Date.now() });

  for (const store of ['events', 'screenshots'] as const) {
    const index = tx.objectStore(store).index('by-session');
    let cursor = await index.openCursor(IDBKeyRange.only(sessionId));
    while (cursor) {
      await cursor.delete();
      cursor = await cursor.continue();
    }
  }
  await tx.done;
}

export async function putTranscriptSegment(storage: Storage, t: TranscriptSegment): Promise<void> {
  await storage.db.put('transcripts', parseOrThrow(TranscriptSegmentSchema, t, 'TranscriptSegment'));
}

export async function updateTranscriptSegment(
  storage: Storage,
  id: string,
  text: string,
): Promise<TranscriptSegment | undefined> {
  const tx = storage.db.transaction('transcripts', 'readwrite');
  const existing = await tx.store.get(id);
  if (!existing) {
    await tx.done;
    return undefined;
  }
  const updated = parseOrThrow(
    TranscriptSegmentSchema,
    { ...existing, text: text.trim() },
    'TranscriptSegment',
  );
  await tx.store.put(updated);
  await tx.done;
  return updated;
}

export async function putStructuredItem(storage: Storage, i: StructuredItem): Promise<void> {
  await storage.db.put('issues', parseOrThrow(StructuredItemSchema, i, 'StructuredItem'));
}

export async function putChatMessage(storage: Storage, m: ChatMessage): Promise<void> {
  await storage.db.put('chatMessages', parseOrThrow(ChatMessageSchema, m, 'ChatMessage'));
}

/* -------------------------------- Agent 对话记录（v4） -------------------------------- */

/**
 * 会话级 pi Agent 对话记录。`messages` 是 pi 的 `AgentMessage[]`（system / user /
 * assistant / toolResult，assistant 内含 toolCall 块），只以 JSON 形式落库，不携带 Blob。
 */
export interface AgentTranscriptRecord {
  sessionId: string;
  messages: AgentMessage[];
  updatedAt: number;
}

// Validate only the envelope of each pi message (role + timestamp) and keep every
// other key intact: stripping `content`/`toolCall` would destroy the transcript.
const transcriptMessage = z.object({ role: z.string().min(1), timestamp: z.number() }).passthrough();

export async function saveAgentTranscript(storage: Storage, record: AgentTranscriptRecord): Promise<void> {
  const parsed = z.object({ sessionId: z.uuid(), updatedAt: z.number() }).parse({ sessionId: record.sessionId, updatedAt: record.updatedAt });
  const messages = record.messages.map((message, index) => transcriptMessage.parse(message, { error: () => ({ message: `agentTranscript[${index}] 缺少 role/timestamp` }) })) as AgentMessage[];
  await storage.db.put('agentTranscripts', { sessionId: parsed.sessionId, messages, updatedAt: parsed.updatedAt });
}

export async function listAgentTranscript(storage: Storage, sessionId: string): Promise<AgentTranscriptRecord | undefined> {
  const record = await storage.db.get('agentTranscripts', sessionId);
  if (!record) return undefined;
  return { sessionId: record.sessionId, messages: record.messages as AgentMessage[], updatedAt: record.updatedAt };
}

/* -------------------------------- Agent 增量检查点与回溯（v5） -------------------------------- */

export interface AgentRunRecord {
  runId: string;
  sessionId: string;
  mode: 'organize' | 'chat';
  profileId: string;
  templateId: string;
  instruction: string;
  status: 'running' | 'completed' | 'failed' | 'aborted' | 'interrupted';
  turns: number;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  errorMessage?: string;
  stagedDocument?: GeneratedDocument;
  stagedMessages?: AgentMessage[];
  usage?: { input: number; output: number; cacheRead: number; totalTokens: number };
  telemetry?: Record<string, unknown>;
}

export interface SessionCheckpointRecord {
  id: string;
  sessionId: string;
  label: string;
  createdAt: number;
  userTurnIndex: number;
  reportVersion?: number;
  documents: GeneratedDocument[];
  items: StructuredItem[];
  messages: ChatMessage[];
  agentTranscript: AgentMessage[];
}

export interface FrameVisionCacheRecord {
  screenshotId: string;
  sessionId: string;
  summary: string;
  updatedAt: number;
}

export async function putAgentRun(storage: Storage, run: AgentRunRecord): Promise<void> {
  await storage.db.put('agentRuns', run);
}

export async function getAgentRun(storage: Storage, runId: string): Promise<AgentRunRecord | undefined> {
  return storage.db.get('agentRuns', runId);
}

export async function listAgentRunsBySession(storage: Storage, sessionId: string): Promise<AgentRunRecord[]> {
  return (await storage.db.getAllFromIndex('agentRuns', 'by-session', sessionId))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getLatestRecoverableAgentRun(
  storage: Storage,
  sessionId: string,
): Promise<AgentRunRecord | undefined> {
  const runs = await listAgentRunsBySession(storage, sessionId);
  const latest = runs[0];
  if (!latest) return undefined;
  if (latest.status === 'failed' || latest.status === 'interrupted' || latest.status === 'running') {
    return latest;
  }
  return undefined;
}

export async function deleteAgentRun(storage: Storage, runId: string): Promise<void> {
  await storage.db.delete('agentRuns', runId);
}

export async function putSessionCheckpoint(storage: Storage, checkpoint: SessionCheckpointRecord): Promise<void> {
  await storage.db.put('checkpoints', checkpoint);
}

export async function getSessionCheckpoint(
  storage: Storage,
  id: string,
): Promise<SessionCheckpointRecord | undefined> {
  return storage.db.get('checkpoints', id);
}

export async function listSessionCheckpoints(
  storage: Storage,
  sessionId: string,
): Promise<SessionCheckpointRecord[]> {
  return (await storage.db.getAllFromIndex('checkpoints', 'by-session', sessionId))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function deleteSessionCheckpointsAfter(
  storage: Storage,
  sessionId: string,
  createdAtInclusive: number,
): Promise<void> {
  const tx = storage.db.transaction('checkpoints', 'readwrite');
  const all = await tx.store.index('by-session').getAll(sessionId);
  await Promise.all(
    all
      .filter((cp) => cp.createdAt >= createdAtInclusive)
      .map((cp) => tx.store.delete(cp.id)),
  );
  await tx.done;
}

export async function putFrameVisionCache(storage: Storage, entry: FrameVisionCacheRecord): Promise<void> {
  await storage.db.put('frameVisionCache', entry);
}

export async function getFrameVisionCache(
  storage: Storage,
  screenshotId: string,
): Promise<FrameVisionCacheRecord | undefined> {
  return storage.db.get('frameVisionCache', screenshotId);
}

export async function listFrameVisionCacheBySession(
  storage: Storage,
  sessionId: string,
): Promise<FrameVisionCacheRecord[]> {
  return storage.db.getAllFromIndex('frameVisionCache', 'by-session', sessionId);
}

export async function putGeneratedDocument(storage: Storage, d: GeneratedDocument): Promise<void> {
  await storage.db.put('documents', parseOrThrow(GeneratedDocumentSchema, d, 'GeneratedDocument'));
}

/* -------------------------------- 按会话列表（读路径校验同 I1） -------------------------------- */

export async function listEventsBySession(
  storage: Storage,
  sessionId: string,
): Promise<CapturedEvent[]> {
  const evts = await storage.db.getAllFromIndex('events', 'by-session', sessionId);
  return evts
    .map((e) => parseRead(CapturedEventSchema, e, 'CapturedEvent', e.id))
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

export async function listTranscriptsBySession(
  storage: Storage,
  sessionId: string,
): Promise<TranscriptSegment[]> {
  const segs = await storage.db.getAllFromIndex('transcripts', 'by-session', sessionId);
  return segs
    .map((t) => parseRead(TranscriptSegmentSchema, t, 'TranscriptSegment', t.id))
    .sort((a, b) => a.startMs - b.startMs);
}

export async function listItemsBySession(
  storage: Storage,
  sessionId: string,
): Promise<StructuredItem[]> {
  const items = await storage.db.getAllFromIndex('issues', 'by-session', sessionId);
  return items
    .map((i) => parseRead(StructuredItemSchema, i, 'StructuredItem', i.id))
    .sort((a, b) => a.index - b.index);
}

export async function listDocumentsBySession(
  storage: Storage,
  sessionId: string,
): Promise<GeneratedDocument[]> {
  const docs = await storage.db.getAllFromIndex('documents', 'by-session', sessionId);
  return docs.map((d) => parseRead(GeneratedDocumentSchema, d, 'GeneratedDocument', d.id));
}

export async function listChatMessagesBySession(
  storage: Storage,
  sessionId: string,
): Promise<ChatMessage[]> {
  const msgs = await storage.db.getAllFromIndex('chatMessages', 'by-session', sessionId);
  return msgs
    .map((m) => parseRead(ChatMessageSchema, m, 'ChatMessage', m.id))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/* ------------------------------ 配额 / 清理 / 清空 ------------------------------ */

export async function getStorageEstimate(
  _storage: Storage,
): Promise<{ usage: number; quota: number }> {
  // navigator.storage.estimate 在扩展环境可用；不可用（旧环境/测试）返回 0/0。
  try {
    const nav = globalThis.navigator as
      | { storage?: { estimate?: () => Promise<StorageEstimate> } }
      | undefined;
    const est = await nav?.storage?.estimate?.();
    return { usage: est?.usage ?? 0, quota: est?.quota ?? 0 };
  } catch {
    return { usage: 0, quota: 0 };
  }
}

const CHILD_STORES = [
  'events',
  'transcripts',
  'issues',
  'chatMessages',
  'documents',
  'screenshots',
  'mediaChunks',
  'agentTranscripts',
  'agentRuns',
  'checkpoints',
  'frameVisionCache',
] as const;

export async function purgeSessionsOlderThan(
  storage: Storage,
  days: number,
): Promise<string[]> {
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error('[wl:db] purgeSessionsOlderThan 需要 days > 0 的有限数');
  }
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  // 单事务级联删除（I8）：8 张表同一事务内按 by-session 索引游标删除，
  // 中途失败整体回滚——失败路径不会制造「session 已删但子表残留」的孤儿形态。
  const tx = storage.db.transaction(['sessions', ...CHILD_STORES], 'readwrite');
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const old = (await tx.objectStore('sessions').getAll())
      .map((s) => parseRead(WalkthroughSessionSchema, s, 'WalkthroughSession', s.id))
      .filter((s) => s.startedAt < cutoff && !['recording', 'paused', 'processing'].includes(s.status));
    for (const s of old) {
      for (const store of CHILD_STORES) {
        const idx = tx.objectStore(store).index('by-session');
        let cursor = await idx.openCursor(IDBKeyRange.only(s.id));
        while (cursor) {
          await cursor.delete();
          cursor = await cursor.continue();
        }
      }
      await tx.objectStore('sessions').delete(s.id);
    }
    await done;
    return old.map((s) => s.id);
  } catch (err) {
    try { tx.abort(); } catch { /* transaction already closed */ }
    await done.catch(() => undefined);
    throw new Error(
      `[wl:db] purge 事务失败（已整体回滚，无孤儿数据）：${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

export async function clearAllData(storage: Storage): Promise<void> {
  const stores = ['sessions', ...CHILD_STORES] as const;
  const tx = storage.db.transaction(stores, 'readwrite');
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const sessions = await tx.objectStore('sessions').getAll();
    if (sessions.some(({ status }) => ['recording', 'paused', 'processing'].includes(status))) {
      tx.abort();
      await done.catch(() => undefined);
      throw new Error('无法清除，仍有录制或处理中会话');
    }
    await Promise.all(stores.map((store) => tx.objectStore(store).clear()));
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction may already be closed */ }
    throw error;
  }
}

/** History deletion is atomic and refuses sessions that are still recording or processing. */
export async function deleteSessionCascade(storage: Storage, sessionId: string): Promise<boolean> {
  const tx = storage.db.transaction(['sessions', ...CHILD_STORES], 'readwrite');
  try {
    const sessions = tx.objectStore('sessions');
    const session = await sessions.get(sessionId);
    if (!session || session.status === 'recording' || session.status === 'processing') {
      await tx.done;
      return false;
    }
    for (const storeName of CHILD_STORES) {
      const store = tx.objectStore(storeName);
      let cursor = await store.index('by-session').openCursor(IDBKeyRange.only(sessionId));
      while (cursor) {
        await cursor.delete();
        cursor = await cursor.continue();
      }
    }
    await sessions.delete(sessionId);
    await tx.done;
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction may already be closed */ }
    throw new Error(`[wl:db] session cascade delete failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

import { type WorkbenchToolRecords } from '../ai/workbenchTools';
import { type Storage } from '../storage/db';
import {
  ChatMessageSchema,
  GeneratedDocumentSchema,
  StructuredItemSchema,
  type ChatMessage,
} from '../types/schema';

export interface WorkbenchRecords extends WorkbenchToolRecords {
  messages: ChatMessage[];
}

const stores = ['issues', 'documents', 'chatMessages'] as const;

function readRecords(
  issues: unknown[],
  documents: unknown[],
  messages: unknown[],
): WorkbenchRecords {
  return {
    items: issues.map((item) => StructuredItemSchema.parse(item)).sort((a, b) => a.index - b.index),
    documents: documents.map((document) => GeneratedDocumentSchema.parse(document)),
    messages: messages.map((message) => ChatMessageSchema.parse(message)).sort((a, b) => a.createdAt - b.createdAt),
  };
}

function revision(records: WorkbenchRecords): string {
  return JSON.stringify(
    [records.items, records.documents, records.messages].map((values) =>
      [...values].sort((left, right) => left.id.localeCompare(right.id)),
    ),
  );
}

function reverseChanged<T extends { id: string }>(current: T[], before: T[], after: T[]): T[] {
  const existing = new Map(current.map((record) => [record.id, record]));
  const previous = new Map(before.map((record) => [record.id, record]));
  const changed = new Map(after.map((record) => [record.id, record]));
  for (const id of new Set([...previous.keys(), ...changed.keys()])) {
    const prior = previous.get(id);
    const output = JSON.stringify(changed.get(id));
    if (JSON.stringify(prior) === output) continue;
    if (JSON.stringify(existing.get(id)) !== output) throw new Error('模型修改的内容已有人工编辑，无法自动撤销');
    if (prior) existing.set(id, prior);
    else existing.delete(id);
  }
  return [...existing.values()];
}

export function reverseWorkbenchChanges(current: WorkbenchRecords, before: WorkbenchRecords, after: WorkbenchRecords): WorkbenchRecords {
  return {
    items: reverseChanged(current.items, before.items, after.items),
    documents: reverseChanged(current.documents, before.documents, after.documents),
    messages: reverseChanged(current.messages, before.messages, after.messages),
  };
}

export async function snapshotWorkbenchRecords(storage: Storage, sessionId: string): Promise<WorkbenchRecords> {
  const transaction = storage.db.transaction(stores);
  const [issues, documents, messages] = await Promise.all(
    stores.map((store) => transaction.objectStore(store).index('by-session').getAll(sessionId)),
  );
  await transaction.done;
  return readRecords(issues ?? [], documents ?? [], messages ?? []);
}

export async function commitWorkbenchRecords(
  storage: Storage,
  sessionId: string,
  expected: WorkbenchRecords | undefined,
  next: WorkbenchRecords,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const transaction = storage.db.transaction(['sessions', ...stores], 'readwrite');
  const done = transaction.done;
  void done.catch(() => undefined);
  function abort() {
    try { transaction.abort(); } catch { /* The transaction already finished. */ }
  }
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const [session, issues, documents, messages] = await Promise.all([
      transaction.objectStore('sessions').get(sessionId),
      transaction.objectStore('issues').index('by-session').getAll(sessionId),
      transaction.objectStore('documents').index('by-session').getAll(sessionId),
      transaction.objectStore('chatMessages').index('by-session').getAll(sessionId),
    ]);
    if (session?.status !== 'ready') throw new Error('录制已删除或状态已改变');
    const current = readRecords(issues, documents, messages);
    if (expected && revision(current) !== revision(expected)) {
      throw new Error('会话内容已有其他改动，请重新整理');
    }
    signal?.throwIfAborted();
    const records = [[issues, next.items], [documents, next.documents], [messages, next.messages]] as const;
    for (const [index, [before, after]] of records.entries()) {
      const store = transaction.objectStore(stores[index]!);
      const afterIds = new Set(after.map(({ id }) => id));
      for (const record of before) {
        if (!afterIds.has(record.id)) await store.delete(record.id);
      }
      const original = new Map(before.map((record) => [record.id, JSON.stringify(record)]));
      for (const record of after) {
        if (original.get(record.id) === JSON.stringify(record)) continue;
        if (record.sessionId !== sessionId) throw new Error('工作台记录不属于当前会话');
        const existing = await store.get(record.id);
        if (existing && existing.sessionId !== sessionId) throw new Error('工作台记录 ID 冲突');
        await store.put(record);
      }
    }
    await done;
  } catch (error) {
    abort();
    await done.catch(() => undefined);
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

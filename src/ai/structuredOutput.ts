import type { ModelProfile } from '../types/schema';
import { z } from 'zod';

export const ModelOutputSchema = z.object({
  action: z.enum(['replace_items', 'convert_to_document', 'update_document', 'message']).optional(),
  title: z.string().optional(),
  markdown: z.string().optional(),
  content: z.string().optional(),
  items: z.array(z.unknown()).optional(),
}).refine((value) =>
  value.items !== undefined || Boolean(value.markdown?.trim() || value.content?.trim()),
  '模型响应没有可用内容',
);

export type ModelOutput = z.infer<typeof ModelOutputSchema>;

/** A model response that looks like structured output but could not be decoded. */
export class WorkbenchOutputError extends Error {
  constructor(message: string, readonly truncated: boolean) {
    super(message);
    this.name = 'WorkbenchOutputError';
  }
}

const fence = String.fromCharCode(96).repeat(3);
const openingFence = new RegExp('^' + fence + '(?:json)?[ \\t]*\\r?\\n', 'i');
const closingFence = new RegExp('\\r?\\n' + fence + '[ \\t]*$');

/** Removes only the outermost code fence so nested fences inside string values survive. */
export function stripOuterFence(text: string): string {
  let body = text.trim();
  for (let pass = 0; pass < 2 && openingFence.test(body); pass += 1) {
    body = body.replace(openingFence, '');
    if (closingFence.test(body)) body = body.replace(closingFence, '');
    body = body.trim();
  }
  return body;
}

/**
 * Returns the first balanced top-level `{…}` object, honouring JSON string
 * escapes so braces inside string values never close the object early.
 */
export function extractJsonObject(text: string): string | undefined {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return undefined;
}

function looksStructured(text: string): boolean {
  return /^\s*(?:```|{)/.test(text) || /\{\s*"[^"]+"\s*:/.test(text);
}

/** Reports whether a truncated structured payload still holds complete leading items to salvage. */
function salvageTruncatedItems(candidate: string): ModelOutput | undefined {
  const itemsStart = candidate.indexOf('"items"');
  if (itemsStart < 0) return undefined;
  const arrayStart = candidate.indexOf('[', itemsStart);
  if (arrayStart < 0) return undefined;
  const complete: unknown[] = [];
  let cursor = arrayStart + 1;
  while (cursor < candidate.length) {
    while (cursor < candidate.length && /[\s,]/.test(candidate[cursor]!)) cursor += 1;
    if (candidate[cursor] !== '{') break;
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let index = cursor; index < candidate.length; index += 1) {
      const char = candidate[index];
      if (inString) {
        if (char === '\\') index += 1;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) { end = index; break; }
      }
    }
    if (end < 0) break;
    try {
      complete.push(JSON.parse(candidate.slice(cursor, end + 1)));
    } catch {
      break;
    }
    cursor = end + 1;
  }
  if (complete.length === 0) return undefined;
  return ModelOutputSchema.parse({ action: 'replace_items', items: complete });
}

export function parseWorkbenchOutput(text: string): ModelOutput {
  const content = text.trim();
  if (!content) throw new Error('模型响应没有可用内容');
  const body = stripOuterFence(content);
  const candidates = [body, extractJsonObject(body) ?? ''].filter((candidate, index, all) => candidate && all.indexOf(candidate) === index);
  for (const candidate of candidates) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(candidate);
    } catch {
      continue;
    }
    const checked = ModelOutputSchema.safeParse(decoded);
    if (checked.success) return checked.data;
    if (typeof decoded === 'string') return { action: 'message', content: decoded };
    const legacy = z.object({ result: z.string().trim().min(1) }).safeParse(decoded);
    if (legacy.success && legacy.data.result !== content) return parseWorkbenchOutput(legacy.data.result);
    if (candidate === body) throw new Error('模型响应没有可用内容');
  }
  if (looksStructured(content)) {
    const salvaged = salvageTruncatedItems(body);
    if (salvaged) return salvaged;
    // Unbalanced braces mean the payload was cut off mid-stream; balanced but
    // unparsable output is a model syntax defect and must not blame the token limit.
    if (extractJsonObject(body) === undefined) {
      throw new WorkbenchOutputError(
        '模型返回的 JSON 不完整：上游可能因达到输出 Token 上限而截断，请重试或在设置中提高「最大输出 Token 上限」',
        true,
      );
    }
    throw new WorkbenchOutputError('模型返回的 JSON 无效，请重试', false);
  }
  return { action: 'message', content };
}

export type StructuredOutputMode = 'json_schema' | 'json_object' | 'prompt_fallback';

/**
 * Tolerant parser for the non-tool checklist path. A ModelOutput envelope is reused as-is, a bare
 * or prose-wrapped array yields every balanced item object (truncated tails are
 * salvaged), and anything else — prose, an unclosed brace, a lone fence — becomes a
 * natural-language message.
 */
export function parseChecklistFallback(text: string): ModelOutput {
  const content = text.trim();
  if (!content) return { action: 'message', content: '模型未返回内容，请重试。' };
  const body = stripOuterFence(content);
  const first = extractJsonObject(body);
  if (first !== undefined) {
    const items = extractBalancedObjects(body);
    // A single top-level object that is itself a ModelOutput envelope wins over item extraction.
    if (items.length <= 1 && first === body) {
      try {
        const checked = ModelOutputSchema.safeParse(JSON.parse(first));
        if (checked.success) return checked.data;
      } catch { /* not JSON: fall through */ }
    }
    if (items.length > 0) {
      const candidates = items.filter((item) => typeof item.title === 'string' || typeof item.summary === 'string' || typeof item.steps !== 'undefined');
      if (candidates.length > 0) return { action: 'replace_items', items: candidates };
    }
    try {
      const checked = ModelOutputSchema.safeParse(JSON.parse(first));
      if (checked.success) return checked.data;
    } catch { /* not JSON: fall through */ }
  }
  const list = content.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)(?:\[[ xX]\]\s*)?(.+?)\s*$/.exec(line);
    return match?.[1] ? [{ title: match[1].slice(0, 200), confidence: 0.5 }] : [];
  });
  return list.length ? { action: 'replace_items', items: list } : { action: 'message', content };
}

/** Every balanced top-level `{…}` inside the text, in order, honouring JSON string escapes. */
function extractBalancedObjects(text: string): Array<Record<string, unknown>> {
  const objects: Array<Record<string, unknown>> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('{', cursor);
    if (start < 0) break;
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (char === '\\') index += 1;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) { end = index; break; }
      }
    }
    if (end < 0) break;
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (value && typeof value === 'object' && !Array.isArray(value)) objects.push(value as Record<string, unknown>);
    } catch { /* skip a malformed object */ }
    cursor = end + 1;
  }
  return objects;
}

/** Selects the strongest structured response contract advertised by a profile. */
export function getStructuredOutputMode(profile: ModelProfile): StructuredOutputMode {
  return profile.capabilities.supportsStructuredOutput;
}

/** Returns the next contract to try after an endpoint rejects the current one. */
export function getStructuredOutputFallback(profile: ModelProfile): StructuredOutputMode | undefined {
  switch (profile.capabilities.supportsStructuredOutput) {
    case 'json_schema':
      return 'json_object';
    case 'json_object':
      return 'prompt_fallback';
    case 'prompt_fallback':
      return undefined;
  }
}

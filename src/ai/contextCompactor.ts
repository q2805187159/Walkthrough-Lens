/**
 * Multi-tier Agent Context Compaction Engine (Phase B):
 *
 * - L1 Micro-Compaction / Observation Masking (zero LLM cost):
 *   Evicts stale VLM image blobs from older turns into compact text placeholders
 *   and folds large historical read-tool outputs beyond recent turns.
 * - Atomic Safe Boundary Splitting:
 *   NEVER separates an assistant `toolCall` message from its paired `toolResult`s.
 * - L2 Structured 6-Section Compaction:
 *   Summarizes older history using the current active main model (no hidden fallback
 *   or separate mandatory model slot), re-injects the live ReportDocument outline,
 *   and inserts a `CompactionSummaryMessage` anchor while preserving full UI history.
 * - LLM Projection (`convertAgentMessagesToLlm`):
 *   Starts from leading prefix-stable system message + latest compaction anchor,
 *   drops orphaned leading toolResults defensively, and merges adjacent user turns.
 */
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ImageContent, Message, TextContent, UserMessage } from '@earendil-works/pi-ai';
import type { ModelProfile } from '../types/schema';
import { estimateMessageTokens, estimateMessagesTokens } from './tokenEstimator';

export interface CompactionSummaryMessage {
  role: 'compaction';
  id: string;
  summary: string;
  beforeTokens: number;
  afterTokens: number;
  compactedCount: number;
  mode: 'auto' | 'manual';
  focusInstruction?: string;
  timestamp: number;
}

declare module '@earendil-works/pi-agent-core' {
  interface CustomAgentMessages {
    compaction: CompactionSummaryMessage;
  }
}

export function isCompactionMessage(message: AgentMessage | undefined): message is CompactionSummaryMessage {
  return Boolean(message && (message as { role?: string }).role === 'compaction');
}

/**
 * Intra-run L1 gating threshold: keep active tool-loop messages 100% append-only
 * while estimated input usage is below 55% of `effectiveInputBudget` to maximize
 * provider KV-cache prefix hits.
 */
export const CACHE_FRIENDLY_L1_RATIO = 0.55;

const EVICTED_IMAGE_PLACEHOLDER =
  '[历史截图像素已卸载以节省上下文；原始 screenshotId 仍在报告与关键帧索引中，如需复查细节请按需查看]';

const MASKABLE_READ_TOOLS = new Set([
  'get_session_evidence',
  'get_current_report',
  'search_session_evidence',
  'inspect_frame',
]);

const FOLDABLE_WRITE_TOOLS = new Set([
  'add_report_block',
  'update_report_block',
]);

const REPORT_STATE_TAG_RE = /<current_report_state>[\s\S]*?<\/current_report_state>/g;
const LEGACY_REPORT_OUTLINE_RE =
  /已有报告《[^》\n]+》，当前模块列表：\n(?:\d+\.\s+\[blockId=[^\n]+\n?)+/g;
const EMPTY_REPORT_HINT_RE =
  /（当前尚未生成报告，请先调用 init_report 再按需调用 add_report_block）/g;

export interface L1MicroCompactionOptions {
  keepImageTurns: number;
  pruneOldToolOutputs: boolean;
  toolOutputCharLimit?: number;
  keepRecentToolTurns?: number;
  /** Optional cached semantic descriptions keyed by screenshotId (from frameVisionCache). */
  frameNotes?: ReadonlyMap<string, string>;
}

export interface L1MicroCompactionResult {
  messages: AgentMessage[];
  evictedImages: number;
  maskedToolResults: number;
}

export interface BoundaryPruningOptions {
  keepImageTurns?: number;
  pruneOldToolOutputs?: boolean;
  toolOutputCharLimit?: number;
  keepRecentToolTurns?: number;
  foldLargeWriteArgs?: boolean;
  writeArgCharLimit?: number;
  stripOlderReportOutlines?: boolean;
  frameNotes?: ReadonlyMap<string, string>;
}

export interface BoundaryPruningResult extends L1MicroCompactionResult {
  foldedWriteToolCalls: number;
  strippedOutlines: number;
}

function extractScreenshotIdFromToolResult(msg: Extract<AgentMessage, { role: 'toolResult' }>): string | undefined {
  const details = msg.details;
  if (details && typeof details === 'object' && !Array.isArray(details)) {
    const sid = (details as Record<string, unknown>).screenshotId;
    if (typeof sid === 'string' && sid.trim()) return sid.trim();
  }
  for (const part of msg.content) {
    if (part.type !== 'text') continue;
    const jsonMatch = /"screenshotId"\s*:\s*"([^"]+)"/.exec(part.text);
    if (jsonMatch?.[1]) return jsonMatch[1];
    const indexMatch = /\bid=([0-9a-zA-Z_-]+)/.exec(part.text);
    if (indexMatch?.[1]) return indexMatch[1];
  }
  return undefined;
}

function evictedPlaceholderForToolResult(
  msg: Extract<AgentMessage, { role: 'toolResult' }>,
  frameNotes?: ReadonlyMap<string, string>,
): string {
  const screenshotId = extractScreenshotIdFromToolResult(msg);
  const note = screenshotId ? frameNotes?.get(screenshotId)?.trim() : undefined;
  if (screenshotId && note) {
    return `[历史截图已卸载（${screenshotId}）：${note}；如需复查细节请调 inspect_frame]`;
  }
  return EVICTED_IMAGE_PLACEHOLDER;
}

function hasImagePart(message: AgentMessage): boolean {
  if (message.role === 'user' && Array.isArray(message.content)) {
    return message.content.some((part) => part.type === 'image');
  }
  if (message.role === 'toolResult') {
    return message.content.some((part) => part.type === 'image');
  }
  return false;
}

export function applyL1MicroCompaction(
  messages: ReadonlyArray<AgentMessage>,
  options: L1MicroCompactionOptions,
): L1MicroCompactionResult {
  const keepImageTurns = Math.max(0, Math.floor(options.keepImageTurns));
  const toolOutputCharLimit = options.toolOutputCharLimit ?? 1_200;
  const keepRecentToolTurns = Math.max(0, options.keepRecentToolTurns ?? 2);

  // Locate indices containing images so we keep only the latest `keepImageTurns`
  const imageMessageIndices: number[] = [];
  const toolResultIndices: number[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (hasImagePart(msg)) imageMessageIndices.push(i);
    if (msg.role === 'toolResult') toolResultIndices.push(i);
  }

  const protectedImageIndices = new Set(
    keepImageTurns > 0 ? imageMessageIndices.slice(-keepImageTurns) : [],
  );
  const protectedToolResultIndices = new Set(
    keepRecentToolTurns > 0 ? toolResultIndices.slice(-keepRecentToolTurns) : [],
  );

  let evictedImages = 0;
  let maskedToolResults = 0;

  const transformed = messages.map((msg, index): AgentMessage => {
    if (msg.role === 'user' && Array.isArray(msg.content) && !protectedImageIndices.has(index)) {
      let msgEvicted = 0;
      const nextParts: Array<TextContent | ImageContent> = msg.content.map((part) => {
        if (part.type === 'image') {
          msgEvicted += 1;
          return { type: 'text', text: EVICTED_IMAGE_PLACEHOLDER };
        }
        return part;
      });
      if (msgEvicted > 0) {
        evictedImages += msgEvicted;
        return { ...msg, content: nextParts };
      }
      return msg;
    }

    if (msg.role === 'toolResult') {
      let nextContent = msg.content;
      let changed = false;

      if (!protectedImageIndices.has(index) && nextContent.some((part) => part.type === 'image')) {
        let msgEvicted = 0;
        const placeholder = evictedPlaceholderForToolResult(msg, options.frameNotes);
        nextContent = nextContent.map((part) => {
          if (part.type === 'image') {
            msgEvicted += 1;
            return { type: 'text', text: placeholder };
          }
          return part;
        });
        if (msgEvicted > 0) {
          evictedImages += msgEvicted;
          changed = true;
        }
      }

      if (
        options.pruneOldToolOutputs &&
        !protectedToolResultIndices.has(index) &&
        MASKABLE_READ_TOOLS.has(msg.toolName)
      ) {
        const textLen = nextContent.reduce(
          (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
          0,
        );
        if (textLen > toolOutputCharLimit) {
          maskedToolResults += 1;
          changed = true;
          const nonText = nextContent.filter((part) => part.type !== 'text');
          nextContent = [
            {
              type: 'text',
              text: `[历史工具输出已折叠：${msg.toolName} 原长 ${textLen} 字符，如需查看最新细节请重新调用 ${msg.toolName}]`,
            },
            ...nonText,
          ];
        }
      }

      return changed ? { ...msg, content: nextContent } : msg;
    }

    return msg;
  });

  return {
    messages: transformed,
    evictedImages,
    maskedToolResults,
  };
}

function stripOutlineText(text: string): { text: string; stripped: number } {
  let stripped = 0;
  let next = text.replace(REPORT_STATE_TAG_RE, () => {
    stripped += 1;
    return '[历史报告大纲已同步至最新轮次]';
  });
  next = next.replace(LEGACY_REPORT_OUTLINE_RE, () => {
    stripped += 1;
    return '[历史报告大纲已同步至最新轮次]';
  });
  next = next.replace(EMPTY_REPORT_HINT_RE, () => {
    stripped += 1;
    return '[历史报告大纲已同步至最新轮次]';
  });
  return { text: next, stripped };
}

function foldWriteToolArguments(
  rawArgs: Record<string, unknown>,
  rawLen: number,
): Record<string, string | boolean> {
  const payload =
    rawArgs.payload && typeof rawArgs.payload === 'object' && !Array.isArray(rawArgs.payload)
      ? (rawArgs.payload as Record<string, unknown>)
      : rawArgs.block && typeof rawArgs.block === 'object' && !Array.isArray(rawArgs.block)
        ? (rawArgs.block as Record<string, unknown>)
        : rawArgs;
  const blockType =
    typeof rawArgs.blockType === 'string'
      ? rawArgs.blockType
      : typeof payload.type === 'string'
        ? payload.type
        : undefined;
  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim().slice(0, 80)
      : typeof payload.heading === 'string' && payload.heading.trim()
        ? payload.heading.trim().slice(0, 80)
        : undefined;
  return {
    _folded: true,
    ...(typeof rawArgs.blockId === 'string' && rawArgs.blockId.trim()
      ? { blockId: rawArgs.blockId.trim() }
      : {}),
    ...(blockType ? { blockType } : {}),
    ...(title ? { title } : {}),
    note: `历史写入参数（原 ${rawLen} 字符）已落盘至当前报告，需查看详情请调 get_current_report`,
  };
}

/**
 * Inter-run boundary pruning executed ONCE on hydrated completed history before starting
 * a new follow-up user turn:
 * 1. Evicts completed-turn images (substituting `frameVisionCache` notes when available);
 * 2. Masks large historical read-tool outputs;
 * 3. Folds large committed write-tool arguments (`add_report_block` / `update_report_block`)
 *    into valid compact JSON receipts while preserving `toolCall.id` and schema validity;
 * 4. Strips stale `<current_report_state>` / report outlines from earlier user messages so
 *    only the latest user turn carries 1 live outline.
 */
export function pruneCompletedTurnHistory(
  messages: ReadonlyArray<AgentMessage>,
  options: BoundaryPruningOptions = {},
): BoundaryPruningResult {
  const l1 = applyL1MicroCompaction(messages, {
    keepImageTurns: options.keepImageTurns ?? 0,
    pruneOldToolOutputs: options.pruneOldToolOutputs ?? true,
    toolOutputCharLimit: options.toolOutputCharLimit ?? 1_200,
    keepRecentToolTurns: options.keepRecentToolTurns ?? 0,
    frameNotes: options.frameNotes,
  });

  const foldWrites = options.foldLargeWriteArgs ?? true;
  const writeArgCharLimit = options.writeArgCharLimit ?? 600;
  const stripOutlines = options.stripOlderReportOutlines ?? true;

  let foldedWriteToolCalls = 0;
  let strippedOutlines = 0;

  const nextMessages = l1.messages.map((msg): AgentMessage => {
    if (stripOutlines && msg.role === 'user') {
      if (typeof msg.content === 'string') {
        const res = stripOutlineText(msg.content);
        if (res.stripped > 0) {
          strippedOutlines += res.stripped;
          return { ...msg, content: res.text };
        }
        return msg;
      }
      let changed = false;
      const nextParts = msg.content.map((part) => {
        if (part.type !== 'text') return part;
        const res = stripOutlineText(part.text);
        if (res.stripped > 0) {
          strippedOutlines += res.stripped;
          changed = true;
          return { ...part, text: res.text };
        }
        return part;
      });
      return changed ? { ...msg, content: nextParts } : msg;
    }

    if (foldWrites && msg.role === 'assistant') {
      let changed = false;
      const nextContent = msg.content.map((block) => {
        if (block.type !== 'toolCall' || !FOLDABLE_WRITE_TOOLS.has(block.name)) return block;
        const argsObj =
          block.arguments && typeof block.arguments === 'object' && !Array.isArray(block.arguments)
            ? (block.arguments as Record<string, unknown>)
            : undefined;
        if (!argsObj || argsObj._folded === true) return block;
        let serializedLen: number;
        try {
          serializedLen = JSON.stringify(argsObj).length;
        } catch {
          return block;
        }
        if (serializedLen <= writeArgCharLimit) return block;
        foldedWriteToolCalls += 1;
        changed = true;
        return {
          ...block,
          arguments: foldWriteToolArguments(argsObj, serializedLen),
        };
      });
      return changed ? { ...msg, content: nextContent } : msg;
    }

    return msg;
  });

  return {
    messages: nextMessages,
    evictedImages: l1.evictedImages,
    maskedToolResults: l1.maskedToolResults,
    foldedWriteToolCalls,
    strippedOutlines,
  };
}

/**
 * Splits a full transcript into:
 * - leading prefix-stable `systemMessages` (only leading system messages before conversation)
 * - `activeMessages` starting from the latest `compaction` anchor onward
 */
export function sliceActiveContextWindow(messages: ReadonlyArray<AgentMessage>): {
  systemMessages: AgentMessage[];
  activeMessages: AgentMessage[];
  latestCompaction?: CompactionSummaryMessage;
  latestCompactionIndex: number;
} {
  const systemMessages: AgentMessage[] = [];
  let cursor = 0;
  while (cursor < messages.length && messages[cursor]?.role === 'system') {
    systemMessages.push(messages[cursor]!);
    cursor += 1;
  }

  let latestCompactionIndex = -1;
  for (let i = messages.length - 1; i >= cursor; i -= 1) {
    if (isCompactionMessage(messages[i])) {
      latestCompactionIndex = i;
      break;
    }
  }

  const start = latestCompactionIndex >= 0 ? latestCompactionIndex : cursor;
  const activeMessages = messages.slice(start).filter((msg) => msg.role !== 'system');
  const latestCompaction =
    latestCompactionIndex >= 0 ? (messages[latestCompactionIndex] as CompactionSummaryMessage) : undefined;

  return {
    systemMessages,
    activeMessages,
    latestCompaction,
    latestCompactionIndex,
  };
}

function isAssistantWithToolCalls(message: AgentMessage | undefined): boolean {
  return Boolean(
    message &&
      message.role === 'assistant' &&
      message.content.some((block) => block.type === 'toolCall'),
  );
}

/**
 * Returns valid split indices inside `activeMessages` where `activeMessages.slice(splitIndex)`
 * starts on a clean turn boundary (never orphaning a toolResult or splitting a toolCall batch).
 */
function safeBoundaryIndices(activeMessages: ReadonlyArray<AgentMessage>): {
  userBoundaries: number[];
  allBoundaries: number[];
} {
  const userBoundaries: number[] = [];
  const allBoundaries: number[] = [];
  for (let i = 1; i < activeMessages.length; i += 1) {
    const curr = activeMessages[i]!;
    const prev = activeMessages[i - 1]!;
    if (curr.role === 'toolResult') continue;
    if (isAssistantWithToolCalls(prev)) continue;
    if (curr.role === 'user') {
      userBoundaries.push(i);
      allBoundaries.push(i);
    } else if (curr.role === 'assistant') {
      allBoundaries.push(i);
    }
  }
  return { userBoundaries, allBoundaries };
}

export function findSafeCompactionSplitIndex(
  activeMessages: ReadonlyArray<AgentMessage>,
  keepRecentTokens: number,
  protocol: ModelProfile['protocol'] = 'openai_compatible',
): number {
  const { userBoundaries, allBoundaries } = safeBoundaryIndices(activeMessages);
  if (allBoundaries.length === 0) return 0;

  const preferred = userBoundaries.length > 0 ? userBoundaries : allBoundaries;
  const preferredSet = new Set(preferred);

  let suffixTokens = 0;
  for (let i = activeMessages.length - 1; i >= 1; i -= 1) {
    suffixTokens += estimateMessageTokens(activeMessages[i]!, protocol);
    if (preferredSet.has(i) && suffixTokens >= keepRecentTokens) {
      return i;
    }
  }

  // If no single boundary reached `keepRecentTokens` on its own, check whether the prefix
  // before the earliest preferred boundary is already large enough that total > keepRecentTokens.
  const totalTokens = estimateMessagesTokens(activeMessages, protocol).totalTokens;
  if (totalTokens > keepRecentTokens && preferred.length > 0) {
    return preferred[0]!;
  }
  return 0;
}

export function serializeMessagesForCompaction(messages: ReadonlyArray<AgentMessage>): string {
  const lines: string[] = [];
  for (const msg of messages) {
    if (isCompactionMessage(msg)) {
      lines.push(`[先前压缩摘要]\n${msg.summary}`);
      continue;
    }
    if (msg.role === 'system') continue;
    if (msg.role === 'user') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .map((part) => (part.type === 'text' ? part.text : '[附图]'))
              .join('\n');
      lines.push(`【用户】\n${text.slice(0, 3_000)}`);
    } else if (msg.role === 'assistant') {
      const text = msg.content
        .filter((b): b is TextContent => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      const calls = msg.content
        .filter((b) => b.type === 'toolCall')
        .map((b) => `${b.name}(${JSON.stringify(b.arguments).slice(0, 300)})`);
      const parts = [
        text ? text.slice(0, 2_000) : '',
        calls.length > 0 ? `调用工具: ${calls.join('; ')}` : '',
      ].filter(Boolean);
      if (parts.length > 0) lines.push(`【助手】\n${parts.join('\n')}`);
    } else if (msg.role === 'toolResult') {
      const text = msg.content
        .filter((p): p is TextContent => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .slice(0, 1_500);
      lines.push(`【工具结果 ${msg.toolName}${msg.isError ? ' (ERROR)' : ''}】\n${text}`);
    }
  }
  return lines.join('\n\n');
}

export function buildCompactionPrompt(
  messagesToSummarize: ReadonlyArray<AgentMessage>,
  options: {
    previousSummary?: string;
    reportOutline?: string;
    focusInstruction?: string;
  } = {},
): string {
  const sections = [
    '你是 Walkthrough Lens 走查报告 Agent 的上下文压缩引擎。请将下方历史对话与工具记录提炼为精炼、高保真的中文结构化摘要，用于无缝衔接后续多轮对话。',
    '【硬性保留规则】',
    '1. 严禁丢失任何已确认的真实 screenshotId、blockId、文件路径（filePath）、报错 HTTP 状态码、时间戳与用户明确要求。',
    '2. 去除寒暄、冗余重复文本与已过期的草稿细节，总字数控制在 600–1200 字以内。',
    '3. 请严格按以下 6 个标题输出（Markdown）：',
    '   ## 用户核心目标与偏好',
    '   ## 关键录屏事实与已验证证据',
    '   ## 当前报告结构快照',
    '   ## 已完成的操作与修改',
    '   ## 待处理或未竟事项',
    '   ## 重要约束与禁止事项',
  ];

  if (options.focusInstruction?.trim()) {
    sections.push(`【用户特别强调的压缩保留重点（最高优先级）】\n${options.focusInstruction.trim()}`);
  }
  if (options.previousSummary?.trim()) {
    sections.push(`【上一版历史摘要（请迭代合并新事实，勿丢弃已验证 ID）】\n${options.previousSummary.trim()}`);
  }
  if (options.reportOutline?.trim()) {
    sections.push(`【当前实时报告模块大纲】\n${options.reportOutline.trim()}`);
  }

  sections.push(`【待压缩对话与工具记录】\n${serializeMessagesForCompaction(messagesToSummarize)}`);
  return sections.join('\n\n');
}

function makeCompactionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `cmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface CompactConversationParams {
  allMessages: ReadonlyArray<AgentMessage>;
  profile: ModelProfile;
  keepRecentTokens: number;
  mode: 'auto' | 'manual';
  focusInstruction?: string;
  reportOutline?: string;
  summarize: (prompt: string) => Promise<string>;
  /** When true (e.g. L3 reactive overflow or explicit manual compaction on short history), allow compacting up to the latest turn boundary or whole history. */
  forceAll?: boolean;
}

export interface CompactConversationResult {
  entry: CompactionSummaryMessage;
  updatedFullTranscript: AgentMessage[];
  activeLlmMessages: AgentMessage[];
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  compactedCount: number;
}

export async function compactConversationMessages(
  params: CompactConversationParams,
): Promise<CompactConversationResult> {
  const { systemMessages, activeMessages, latestCompaction } = sliceActiveContextWindow(params.allMessages);
  const protocol = params.profile.protocol;
  const beforeTokens = estimateMessagesTokens([...systemMessages, ...activeMessages], protocol).totalTokens;

  if (activeMessages.length === 0) {
    throw new Error('当前对话尚无历史内容可压缩');
  }

  let splitIndex = findSafeCompactionSplitIndex(activeMessages, params.keepRecentTokens, protocol);

  // Manual compaction or forced L3 overflow recovery: if the entire conversation is shorter
  // than keepRecentTokens, still allow compacting up to the last safe boundary or the full active set.
  if (splitIndex <= 0 && (params.mode === 'manual' || params.forceAll)) {
    const { userBoundaries, allBoundaries } = safeBoundaryIndices(activeMessages);
    const boundaries = userBoundaries.length > 0 ? userBoundaries : allBoundaries;
    if (params.mode === 'manual' && !params.forceAll) {
      // Between completed turns, compact the whole active history (preserving any last-turn continuity via summary)
      splitIndex = activeMessages.length;
    } else if (boundaries.length > 0) {
      splitIndex = boundaries[boundaries.length - 1]!;
    } else {
      splitIndex = activeMessages.length;
    }
  }

  if (splitIndex <= 0) {
    throw new Error('当前近期对话尚未达到可安全切分的边界，暂无需压缩');
  }

  const toSummarize = activeMessages.slice(0, splitIndex);
  const keptTail = activeMessages.slice(splitIndex);

  const compactionPrompt = buildCompactionPrompt(toSummarize, {
    previousSummary: latestCompaction?.summary,
    reportOutline: params.reportOutline,
    focusInstruction: params.focusInstruction,
  });

  const rawSummary = (await params.summarize(compactionPrompt)).trim();
  if (!rawSummary) {
    throw new Error('模型未返回有效的上下文压缩摘要');
  }

  // Re-inject live report blockId outline directly into the anchor so blockIds are never forgotten
  const outlineBlock =
    params.reportOutline?.trim() && !rawSummary.includes(params.reportOutline.trim().slice(0, 32))
      ? `\n\n### 实时报告结构锚点（自动同步）\n${params.reportOutline.trim()}`
      : '';
  const finalSummary = `${rawSummary}${outlineBlock}`;

  const compactedCount = toSummarize.filter((m) => !isCompactionMessage(m)).length;
  const preliminaryEntry: CompactionSummaryMessage = {
    role: 'compaction',
    id: makeCompactionId(),
    summary: finalSummary,
    beforeTokens,
    afterTokens: 0,
    compactedCount,
    mode: params.mode,
    ...(params.focusInstruction?.trim() ? { focusInstruction: params.focusInstruction.trim() } : {}),
    timestamp: Date.now(),
  };

  const activeLlmMessages: AgentMessage[] = [...systemMessages, preliminaryEntry, ...keptTail];
  const afterTokens = estimateMessagesTokens(activeLlmMessages, protocol).totalTokens;
  const entry: CompactionSummaryMessage = {
    ...preliminaryEntry,
    afterTokens,
  };

  // Preserve full UI scrollback history: insert `entry` right before `keptTail`
  const tailLen = keptTail.length;
  const prefixBeforeTail =
    tailLen > 0 ? params.allMessages.slice(0, params.allMessages.length - tailLen) : [...params.allMessages];
  const updatedFullTranscript: AgentMessage[] = [...prefixBeforeTail, entry, ...keptTail];

  return {
    entry,
    updatedFullTranscript,
    activeLlmMessages: [...systemMessages, entry, ...keptTail],
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens),
    compactedCount,
  };
}

function mergeUserMessages(prev: UserMessage, next: UserMessage): UserMessage {
  const toParts = (content: UserMessage['content']): Array<TextContent | ImageContent> =>
    typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  return {
    role: 'user',
    content: [...toParts(prev.content), { type: 'text', text: '\n\n' }, ...toParts(next.content)],
    timestamp: next.timestamp,
  };
}

/**
 * Projects `AgentMessage[]` into provider-compatible `Message[]`:
 * - Uses only the leading prefix-stable system message + messages from the latest compaction anchor onward;
 * - Converts `CompactionSummaryMessage` into a clean user context-anchor message;
 * - Strips any orphaned leading `toolResult` messages before an assistant `toolCall`;
 * - Merges consecutive `user` messages for strict-alternation endpoints.
 */
export function convertAgentMessagesToLlm(messages: AgentMessage[]): Message[] {
  const { systemMessages, activeMessages } = sliceActiveContextWindow(messages);
  const result: Message[] = [];

  for (const sys of systemMessages) {
    if (sys.role === 'system') result.push(sys);
  }

  let seenAssistantWithTools = false;
  for (const msg of activeMessages) {
    if (isCompactionMessage(msg)) {
      const summaryUser: UserMessage = {
        role: 'user',
        content: `【对话历史压缩摘要（已折叠更早的 ${msg.compactedCount} 条消息）】\n${msg.summary}`,
        timestamp: msg.timestamp,
      };
      const prev = result.at(-1);
      if (prev && prev.role === 'user') {
        result[result.length - 1] = mergeUserMessages(prev, summaryUser);
      } else {
        result.push(summaryUser);
      }
      continue;
    }

    if (msg.role === 'toolResult') {
      if (!seenAssistantWithTools) continue; // Defensive guard: never emit orphaned toolResult
      result.push(msg);
      continue;
    }

    if (msg.role === 'user') {
      const prev = result.at(-1);
      if (prev && prev.role === 'user') {
        result[result.length - 1] = mergeUserMessages(prev, msg);
      } else {
        result.push(msg);
      }
      continue;
    }

    if (msg.role === 'assistant') {
      if (msg.content.some((block) => block.type === 'toolCall')) {
        seenAssistantWithTools = true;
      }
      result.push(msg);
    }
  }

  return result;
}

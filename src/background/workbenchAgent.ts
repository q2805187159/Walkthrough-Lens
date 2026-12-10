/**
 * Workbench agent — drives pi's `Agent` for one organize/chat run.
 *
 * The agent owns the transcript and the tool loop; this module owns the bridge:
 *  - maps pi lifecycle events onto the `wl/workbench-stream` protocol so the side
 *    panel can render thinking, streaming text and live tool cards;
 *  - enforces a hard turn cap (`MAX_AGENT_TURNS`) and the caller's abort signal;
 *  - exposes `steer()` for mid-run course correction and `messages()` for the
 *    session-level transcript that is persisted to IndexedDB.
 *
 * Tools write into the request-scoped `records`; nothing here touches the database.
 */
import { Agent } from '@earendil-works/pi-agent-core';
import type { AgentEvent, AgentMessage, AgentOptions, AgentTool, StreamFn, ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, ImageContent, Message, StopReason, Usage } from '@earendil-works/pi-ai';
import { toAgentTools } from '../ai/agentTools';
import { convertAgentMessagesToLlm } from '../ai/contextCompactor';
import { createLoopGuard } from '../ai/loopGuard';
import type { WorkbenchToolCall, WorkbenchToolRecords, WorkbenchToolScope } from '../ai/workbenchTools';
import type { WorkbenchStreamUpdate } from '../shared/workbenchStreamProtocol';
import type { ModelProfile } from '../types/schema';

/** Hard cap on assistant turns per run so a looping model cannot spin forever. */
export const MAX_AGENT_TURNS = 24;

export interface WorkbenchAgentDeps {
  profile: ModelProfile;
  /** pi model derived from `profile` (see `toPiModel`, which also binds the profile). */
  model: Parameters<StreamFn>[0];
  streamFn: StreamFn;
  scope: WorkbenchToolScope;
  records: WorkbenchToolRecords;
  systemPrompt: string;
  emit: (update: WorkbenchStreamUpdate) => void;
  /** Called after each completed assistant turn with its 1-based index, usage, and message snapshot. */
  onTurnEnd?: (
    turn: number,
    usage?: Usage,
    snapshot?: { messages: AgentMessage[]; hasToolCalls: boolean },
  ) => void | Promise<void>;
  sanitize: (call: WorkbenchToolCall) => WorkbenchToolCall;
  signal?: AbortSignal;
  thinkingLevel?: ThinkingLevel;
  maxTurns?: number;
  /** Optional hydrated conversation history for true multi-turn continuity. */
  initialMessages?: AgentMessage[];
  /** When true, resume directly via `agent.continue()` (last message must be user or toolResult). */
  continueMode?: boolean;
  /** Optional unified Cover-Only Guard executed inside the same Agent loop. */
  coverOnlyGuard?: {
    shouldContinue: () => boolean;
    continuationPrompt: string;
  };
  /** Optional AgentMessage-level transform (L1 observation masking & L2 auto-compaction). */
  transformContext?: AgentOptions['transformContext'];
  /** Optional custom LLM projection (defaults to compaction-aware `convertAgentMessagesToLlm`). */
  convertToLlm?: AgentOptions['convertToLlm'];
  /** Session identifier forwarded to providers for prefix-cache stickiness. */
  sessionId?: string;
  /** Short frame alias lookup (`F01` -> canonical `screenshotId`) passed to agent tools. */
  frameAliasMap?: ReadonlyMap<string, string>;
  /** Lets the caller rewrite each request's context/model/thinking level. */
  prepareRequest?: AgentOptions['prepareRequest'];
}

export interface WorkbenchAgentOutcome {
  stopReason: StopReason;
  /** Concatenated text blocks of the final assistant message (empty when it only called tools). */
  finalText: string;
  turns: number;
  errorMessage?: string;
  /** True when the run stopped because it hit the turn cap (work is kept; not a failure). */
  capped?: boolean;
  /** Turns whose assistant reply was cut by the output-token limit and whose tool calls all failed. */
  truncatedToolTurns?: number;
}

export interface WorkbenchAgentHandle {
  done: Promise<WorkbenchAgentOutcome>;
  steer: (message: string) => boolean;
  followUp: (message: string) => boolean;
  messages: () => AgentMessage[];
}

export type AgentTranscriptInput = string | { text: string; images?: ImageContent[] };

function textOf(message: Message | undefined): string {
  if (!message || message.role !== 'assistant') return '';
  return message.content.flatMap((block: AssistantMessage['content'][number]) => (block.type === 'text' ? [block.text] : [])).join('');
}
function lastAssistant(messages: AgentMessage[]): AssistantMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && message.role === 'assistant') return message;
  }
  return undefined;
}

function toolErrorText(result: { content?: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content?.map((part) => (part.type === 'text' ? part.text ?? '' : '')).join('').trim() || '工具执行失败';
}

function firstImage(result: { content?: Array<{ type: string }> } | undefined): { data: string; mimeType: string } | undefined {
  const block = result?.content?.find((b) => b.type === 'image') as ImageContent | undefined;
  return block ? { data: block.data, mimeType: block.mimeType } : undefined;
}

export function stripImagePayloadsForStorage(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role === 'user' && Array.isArray(message.content)) {
      const hasImage = message.content.some((part) => part.type === 'image');
      if (!hasImage) return message;
      return {
        ...message,
        content: message.content.map((part) =>
          part.type === 'image' ? { type: 'text' as const, text: '[已存档截图像素]' } : part,
        ),
      };
    }
    if (message.role === 'toolResult') {
      const hasImage = message.content.some((part) => part.type === 'image');
      const detailsRecord =
        message.details && typeof message.details === 'object' && !Array.isArray(message.details)
          ? (message.details as Record<string, unknown>)
          : undefined;
      const detailsHasImage = Boolean(detailsRecord && 'image' in detailsRecord);
      if (!hasImage && !detailsHasImage) return message;
      const nextDetails = detailsHasImage && detailsRecord
        ? (() => {
            const { image: _img, ...rest } = detailsRecord;
            return { ...rest, imageAttached: true };
          })()
        : message.details;
      return {
        ...message,
        content: hasImage
          ? message.content.map((part) =>
              part.type === 'image' ? { type: 'text' as const, text: '[已存档截图像素]' } : part,
            )
          : message.content,
        ...(detailsHasImage ? { details: nextDetails } : {}),
      };
    }
    return message;
  });
}

export function serializeAgentMessages(
  sessionId: string,
  messages: AgentMessage[],
): { sessionId: string; messages: AgentMessage[]; updatedAt: number } {
  return { sessionId, messages: stripImagePayloadsForStorage(messages), updatedAt: Date.now() };
}

export function runWorkbenchAgent(deps: WorkbenchAgentDeps, input: AgentTranscriptInput): WorkbenchAgentHandle {
  const { emit, records, scope } = deps;
  const maxTurns = deps.maxTurns ?? MAX_AGENT_TURNS;
  const tools: AgentTool<Record<string, unknown>>[] = toAgentTools(scope, records, {
    onRecordsChanged: () => emit({ type: 'records_changed', items: records.items.length, documents: records.documents.length }),
    sanitize: deps.sanitize,
    ...(deps.frameAliasMap ? { frameAliasMap: deps.frameAliasMap } : {}),
  });
  let turns = 0;
  let subturnIndex = 0;
  let capped = false;
  let truncatedToolTurns = 0;
  let settled = false;
  let coverGuardTriggered = false;
  let pendingCoverPrompt = false;
  let pendingWrapUpPrompt = false;
  const loopGuard = createLoopGuard({ maxTurns });
  const toolStartTimes = new Map<string, number>();
  const agent = new Agent({
    streamFn: deps.streamFn,
    sessionId: deps.sessionId ?? scope.sessionId,
    convertToLlm: deps.convertToLlm ?? convertAgentMessagesToLlm,
    ...(deps.transformContext ? { transformContext: deps.transformContext } : {}),
    initialState: {
      model: deps.model,
      systemPrompt: deps.systemPrompt,
      tools,
      ...(deps.initialMessages && deps.initialMessages.length > 0
        ? { messages: deps.initialMessages }
        : {}),
      ...(deps.thinkingLevel ? { thinkingLevel: deps.thinkingLevel } : {}),
    },
    ...(deps.prepareRequest ? { prepareRequest: deps.prepareRequest } : {}),
    beforeToolCall: async ({ toolCall, args }) => {
      const check = loopGuard.checkBeforeToolCall(toolCall.name, args, turns + 1);
      if (check.action === 'block') {
        return { block: true, reason: check.reason };
      }
      return undefined;
    },
    afterToolCall: async ({ toolCall, args, result, isError }) => {
      const recorded = loopGuard.recordAfterToolCall(toolCall.name, args, isError);
      if (recorded.warningMessage) {
        return {
          content: [
            ...result.content,
            { type: 'text', text: `\n${recorded.warningMessage}` },
          ],
        };
      }
      return undefined;
    },
    // The turn cap, incremental checkpoint hook, and unified Cover-Only Guard live cleanly
    // inside pi's native scheduling hooks so there are zero half-applied batches or nested runs.
    finishTurn: async (turnContext) => {
      turns += 1;
      const hasToolCalls =
        turnContext.toolResults.length > 0 ||
        turnContext.message.content.some((block) => block.type === 'toolCall');
      await deps.onTurnEnd?.(turns, turnContext.message.usage, {
        messages: [...turnContext.context.messages],
        hasToolCalls,
      });
      if (turnContext.message.stopReason === 'error' || turnContext.message.stopReason === 'aborted') {
        return undefined;
      }
      if (turns >= maxTurns) {
        capped = true;
        return { action: 'end' };
      }
      if (
        !hasToolCalls &&
        !coverGuardTriggered &&
        deps.coverOnlyGuard?.shouldContinue()
      ) {
        coverGuardTriggered = true;
        pendingCoverPrompt = true;
        return { action: 'continue' };
      }
      if (hasToolCalls && loopGuard.shouldInjectWrapUp(turns)) {
        pendingWrapUpPrompt = true;
      }
      return undefined;
    },
    prepareNextTurnWithContext: () => {
      if (pendingCoverPrompt && deps.coverOnlyGuard) {
        pendingCoverPrompt = false;
        return {
          messages: [
            {
              role: 'user',
              content: deps.coverOnlyGuard.continuationPrompt,
              timestamp: Date.now(),
            },
          ],
        };
      }
      if (pendingWrapUpPrompt) {
        pendingWrapUpPrompt = false;
        return {
          messages: [
            {
              role: 'user',
              content:
                '已接近单轮步数上限，请立即停止新增工具调用，直接用 2–3 句自然友好的中文总结已完成的报告模块即可。',
              timestamp: Date.now(),
            },
          ],
        };
      }
      return undefined;
    },
  });

  const unsubscribe = agent.subscribe((event: AgentEvent) => {
    switch (event.type) {
      case 'turn_start':
        subturnIndex += 1;
        emit({ type: 'subturn_start', turnIndex: subturnIndex });
        break;
      case 'message_update': {
        const update = event.assistantMessageEvent;
        if (update.type === 'thinking_delta') emit({ type: 'reasoning_delta', delta: update.delta });
        else if (update.type === 'text_delta') emit({ type: 'text_delta', delta: update.delta });
        break;
      }
      case 'tool_execution_start':
        toolStartTimes.set(event.toolCallId, Date.now());
        emit({ type: 'tool_start', tool: event.toolName, toolCallId: event.toolCallId, args: event.args as Record<string, unknown> });
        break;
      case 'turn_end': {
        // pi validates tool arguments before executing; a reply cut by the output-token
        // limit arrives as stopReason 'length' with tool calls that fail validation or are
        // failed without execution. Count those turns so the caller can explain an empty run.
        if (event.message.role === 'assistant' && event.message.stopReason === 'length' && event.toolResults.some((result) => result.isError)) truncatedToolTurns += 1;
        if (event.message.role === 'assistant' && event.message.usage && event.message.usage.totalTokens > 0) {
          emit({
            type: 'usage_update',
            input: event.message.usage.input,
            output: event.message.usage.output,
            cacheRead: event.message.usage.cacheRead,
            totalTokens: event.message.usage.totalTokens,
            turnIndex: subturnIndex,
          });
        }
        const hasToolCalls =
          event.toolResults.length > 0 ||
          (event.message.role === 'assistant' &&
            event.message.content.some((block) => block.type === 'toolCall'));
        emit({ type: 'subturn_end', turnIndex: subturnIndex, hasToolCalls });
        break;
      }
      case 'tool_execution_end': {
        // A tool call can fail because of the model's own output: arguments cut by the
        // output-token limit fail validation, or pi fails the batch without executing.
        // Count those so the caller can explain an otherwise empty run.
        const errorText = event.isError ? toolErrorText(event.result) : '';
        if (errorText && /validation failed|not executed|token limit/i.test(errorText)) truncatedToolTurns += 1;
        const image = firstImage(event.result);
        const startedAt = toolStartTimes.get(event.toolCallId);
        toolStartTimes.delete(event.toolCallId);
        const durationMs = startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined;
        emit({
          type: 'tool_done', tool: event.toolName, toolCallId: event.toolCallId,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(errorText ? { error: errorText } : {}),
          ...(image ? { image } : {}),
        });
        break;
      }
      default:
        break;
    }
  });

  const onAbort = () => agent.abort();
  deps.signal?.addEventListener('abort', onAbort, { once: true });
  if (deps.signal?.aborted) agent.abort();

  const images = typeof input === 'string' ? undefined : input.images;
  const text = typeof input === 'string' ? input : input.text;
  const lastInitial = agent.state.messages.at(-1);
  const canContinueDirectly =
    deps.continueMode === true &&
    lastInitial !== undefined &&
    (lastInitial.role === 'user' || lastInitial.role === 'toolResult');
  // Start the run first: pi flips `isStreaming` synchronously inside prompt()/continue(), so a
  // waitForIdle() attached afterwards spans the whole run instead of resolving at once.
  const running = (
    canContinueDirectly ? agent.continue() : agent.prompt(text, images)
  ).catch(() => undefined);

  const done = new Promise<WorkbenchAgentOutcome>((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      deps.signal?.removeEventListener('abort', onAbort);
      unsubscribe();
      const final = lastAssistant(agent.state.messages);
      // The turn cap is a distinct outcome, not a user abort and not a failure: the run
      // ends with its real stopReason plus capped, and every validated tool write stays staged.
      const stopReason: StopReason = final?.stopReason ?? 'stop';
      const outcome: WorkbenchAgentOutcome = {
        stopReason,
        finalText: textOf(final),
        turns,
        ...(capped ? { capped: true } : {}),
        ...(truncatedToolTurns > 0 ? { truncatedToolTurns } : {}),
        ...(stopReason === 'error' && final?.errorMessage ? { errorMessage: final.errorMessage } : {}),
      };
      emit({ type: 'agent_end', stopReason: stopReason === 'error' ? 'error' : stopReason === 'aborted' ? 'aborted' : 'stop' });
      resolve(outcome);
    };
    // The run promise settles before awaited listeners; idle is the later, complete signal.
    void running.then(() => agent.waitForIdle().then(finish, finish), finish);
  });

  return {
    done,
    steer: (message: string) => {
      if (settled || !agent.state.isStreaming) return false;
      agent.steer({ role: 'user', content: message, timestamp: Date.now() });
      return true;
    },
    followUp: (message: string) => {
      if (settled || !agent.state.isStreaming) return false;
      agent.followUp({ role: 'user', content: message, timestamp: Date.now() });
      return true;
    },
    messages: () => [...agent.state.messages],
  };
}

/**
 * Agent Loop Governance & Safety Guard (Phase C):
 *
 * - Canonical key-order-independent tool-call fingerprinting
 * - Sliding-window 3-level Doom-Loop ladder:
 *   1) Repeat #2 -> allow + inject corrective warning via `afterToolCall`
 *   2) Repeat #3 or A<->B oscillation or 3x consecutive errors on same tool -> block via `beforeToolCall`
 * - Graceful wrap-up mode before `maxTurns` (inject wrap-up reminder and block new write tools)
 * - Independent per-tool timeout wrapper with clean timer teardown
 */

export interface LoopGuardConfig {
  maxTurns: number;
  windowSize?: number;
  warnRepeatCount?: number;
  blockRepeatCount?: number;
  consecutiveErrorLimit?: number;
}

export type LoopGuardCheckResult =
  | { action: 'allow' }
  | { action: 'block'; reason: string };

const WRITE_TOOL_NAMES = new Set([
  'init_report',
  'add_report_block',
  'update_report_block',
  'remove_report_block',
  'reorder_report_blocks',
]);

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function fingerprintToolCall(toolName: string, args: unknown): string {
  try {
    return `${toolName}:${JSON.stringify(canonicalize(args ?? {}))}`;
  } catch {
    return `${toolName}:[unserializable]`;
  }
}

export function createLoopGuard(config: LoopGuardConfig) {
  const maxTurns = Math.max(2, config.maxTurns);
  const windowSize = config.windowSize ?? 16;
  const warnRepeatCount = config.warnRepeatCount ?? 2;
  const blockRepeatCount = config.blockRepeatCount ?? 3;
  const consecutiveErrorLimit = config.consecutiveErrorLimit ?? 3;

  const history: Array<{ fingerprint: string; toolName: string; isError: boolean }> = [];
  let wrapUpInjected = false;
  let wrapUpActive = false;

  function checkBeforeToolCall(
    toolName: string,
    args: unknown,
    _currentTurn: number,
  ): LoopGuardCheckResult {
    if (wrapUpActive && WRITE_TOOL_NAMES.has(toolName)) {
      return {
        action: 'block',
        reason: '已进入本轮收尾阶段，请停止新增报告修改并立即用 2–3 句中文总结已完成内容。',
      };
    }

    const fp = fingerprintToolCall(toolName, args);

    // 1. Consecutive failure streak on same tool
    if (history.length >= consecutiveErrorLimit) {
      const tail = history.slice(-consecutiveErrorLimit);
      if (tail.every((entry) => entry.toolName === toolName && entry.isError)) {
        return {
          action: 'block',
          reason: `工具 ${toolName} 已连续多次失败（熔断保护），请更换方案或直接向用户说明情况。`,
        };
      }
    }

    // 2. Identical call repetition check in sliding window
    const sameCount = history.filter((entry) => entry.fingerprint === fp).length;
    if (sameCount >= blockRepeatCount - 1) {
      return {
        action: 'block',
        reason: `检测到重复调用相同工具与参数（循环熔断），已拦截 ${toolName}。请基于已有信息推进下一步或直接总结。`,
      };
    }

    // 3. A <-> B ping-pong oscillation detection (history ends with A, B, A and incoming is B)
    if (history.length >= 3) {
      const a1 = history[history.length - 3]!.fingerprint;
      const b1 = history[history.length - 2]!.fingerprint;
      const a2 = history[history.length - 1]!.fingerprint;
      if (a1 === a2 && b1 === fp && a1 !== b1) {
        return {
          action: 'block',
          reason: '检测到在两个工具间交替震荡循环（A↔B 熔断），请立即跳出循环并基于已有结果总结。',
        };
      }
    }

    return { action: 'allow' };
  }

  function recordAfterToolCall(
    toolName: string,
    args: unknown,
    isError: boolean,
  ): { warningMessage?: string } {
    const fp = fingerprintToolCall(toolName, args);
    const priorSameCount = history.filter((entry) => entry.fingerprint === fp).length;
    history.push({ fingerprint: fp, toolName, isError });
    if (history.length > windowSize) {
      history.splice(0, history.length - windowSize);
    }

    if (priorSameCount >= warnRepeatCount - 1) {
      return {
        warningMessage: `[系统提示] 你已重复调用 ${toolName} 且参数完全相同，请避免原地循环，立即推进下一步或输出最终结论。`,
      };
    }
    return {};
  }

  function shouldInjectWrapUp(completedTurns: number): boolean {
    if (wrapUpInjected) return false;
    if (completedTurns >= maxTurns - 1) {
      wrapUpInjected = true;
      wrapUpActive = true;
      return true;
    }
    return false;
  }

  return {
    checkBeforeToolCall,
    recordAfterToolCall,
    shouldInjectWrapUp,
    isWrapUpActive: () => wrapUpActive,
  };
}

export async function withToolTimeout<T>(
  task: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number,
  toolName: string,
  callerSignal?: AbortSignal,
): Promise<T> {
  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new DOMException('已停止生成', 'AbortError');
  }
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new Error(
          `工具 ${toolName} 执行超时（${Math.max(1, Math.round(timeoutMs / 1000))}s），请重试或跳过此步`,
        ),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([task(controller.signal), timeoutPromise]);
  } catch (error) {
    if (timedOut) {
      throw new Error(
        `工具 ${toolName} 执行超时（${Math.max(1, Math.round(timeoutMs / 1000))}s），请重试或跳过此步`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

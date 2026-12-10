/**
 * Verdict logic for a live organize run (used by the live BYOK acceptance spec).
 *
 * A run counts as having exercised the agent loop when items landed through at least one
 * legitimate write path: a tool round that fed tool results back to the model, OR a
 * single-reply answer that the model gave as a legacy replace_items envelope and the
 * workbench honoured through parseChecklistFallback. Both are valid agent outcomes; what
 * should be checked for a reported model response failure, which the caller asserts
 * separately via `errorMentioned` / `assistantMentionsJsonError`.
 */
export interface LiveRequestProof {
  httpStatus?: number;
  hasToolResults?: boolean;
  declaredTools?: boolean;
}

export interface LiveRunShape {
  requests: LiveRequestProof[];
  itemCount: number;
  toolStarts: string[];
}

export function liveRunWroteThroughAgentLoop(shape: LiveRunShape): { ok: boolean; path: 'tool-rounds' | 'legacy-envelope' | 'none' } {
  const toolRound = shape.requests.some((request) => request.hasToolResults);
  if (toolRound) return { ok: true, path: 'tool-rounds' };
  // No tool-result round: items may only exist if the model answered with a legacy
  // envelope that was honoured, i.e. items landed without any tool having been started.
  if (shape.itemCount > 0 && shape.toolStarts.length === 0) return { ok: true, path: 'legacy-envelope' };
  return { ok: false, path: 'none' };
}

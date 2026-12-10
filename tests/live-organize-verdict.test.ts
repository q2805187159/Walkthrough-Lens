import { describe, expect, it } from 'vitest';
import { liveRunWroteThroughAgentLoop } from '../src/shared/liveOrganizeVerdict';

describe('liveRunWroteThroughAgentLoop', () => {
  it('accepts a run that fed tool results back to the model', () => {
    expect(liveRunWroteThroughAgentLoop({
      requests: [{ hasToolResults: false }, { hasToolResults: true }],
      itemCount: 1, toolStarts: ['create_item'],
    })).toEqual({ ok: true, path: 'tool-rounds' });
  });

  it('accepts a single-reply run whose items came from a honoured legacy envelope', () => {
    // GLM-5.4 sometimes answers with a replace_items JSON envelope instead of a tool
    // call; the workbench applies it through parseChecklistFallback. That is a valid run.
    expect(liveRunWroteThroughAgentLoop({
      requests: [{ hasToolResults: false }], itemCount: 1, toolStarts: [],
    })).toEqual({ ok: true, path: 'legacy-envelope' });
  });

  it('rejects a run with no tool-result round and no items', () => {
    expect(liveRunWroteThroughAgentLoop({ requests: [{ hasToolResults: false }], itemCount: 0, toolStarts: [] }))
      .toEqual({ ok: false, path: 'none' });
  });

  it('rejects a run that started tools but never fed their results back', () => {
    // A tool was requested and an item somehow exists, yet no request carried a tool
    // result: the loop was cut short (dropped tool call) and must not pass.
    expect(liveRunWroteThroughAgentLoop({ requests: [{ hasToolResults: false }], itemCount: 1, toolStarts: ['create_item'] }))
      .toEqual({ ok: false, path: 'none' });
  });
});

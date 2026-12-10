import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createStorage,
  listDocumentsBySession,
  openWalkthroughDB,
  type Storage,
} from '../src/storage/db';
import {
  WorkbenchToolCallSchema,
  executeWorkbenchTool,
  stageWorkbenchTool,
  type WorkbenchToolContext,
  type WorkbenchToolRecords,
} from '../src/ai/workbenchTools';
import {
  extractJsonObject,
  parseChecklistFallback,
  parseWorkbenchOutput,
  WorkbenchOutputError,
} from '../src/ai/structuredOutput';
import { AGENT_TOOL_LABELS, toAgentTools } from '../src/ai/agentTools';
import { parseReportDocument } from '../src/report/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000001';

let storage: Storage;
let context: WorkbenchToolContext;

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  storage = createStorage(await openWalkthroughDB());
  context = {
    storage,
    sessionId,
    requestExtraFrame: vi.fn(async () => ({ id: 'frame-1', timestampMs: 20_000 })),
    evidence: vi.fn(async () => ({
      durationMs: 18_000,
      transcripts: [{ timeLabel: '00:02', startMs: 2000, endMs: 5000, text: '测试语音' }],
      interactions: [],
      errors: [],
      keyframes: [],
      truncated: false,
    })),
  };
});

describe('WorkbenchToolCallSchema', () => {
  it('validates the 6 V2 atomic tools and rejects unknown or legacy tool calls', () => {
    expect(
      WorkbenchToolCallSchema.safeParse({
        tool: 'init_report',
        args: { title: '报告标题', subtitle: '一句话结论' },
      }).success,
    ).toBe(true);
    expect(
      WorkbenchToolCallSchema.safeParse({
        tool: 'add_report_block',
        args: { block: { type: 'callout', tone: 'info', title: '结论', body: '正文' } },
      }).success,
    ).toBe(true);
    expect(
      WorkbenchToolCallSchema.safeParse({
        tool: 'get_session_evidence',
        args: { fromMs: 5000, toMs: 1000 },
      }).success,
    ).toBe(false);
    expect(WorkbenchToolCallSchema.safeParse({ tool: 'create_item', args: {} }).success).toBe(false);
    expect(WorkbenchToolCallSchema.safeParse({ tool: 'wat', args: {} }).success).toBe(false);
  });
});

describe('executeWorkbenchTool', () => {
  it('initializes a report, adds/updates/removes blocks, supports undo, and requests extra frames', async () => {
    const init = await executeWorkbenchTool(context, {
      tool: 'init_report',
      args: { title: '结账走查', subtitle: '按钮 500 故障' },
    });
    expect((await listDocumentsBySession(storage, sessionId))[0]?.title).toBe('结账走查');

    const added = await executeWorkbenchTool(context, {
      tool: 'add_report_block',
      args: { block: { type: 'callout', tone: 'warning', title: '前置条件', body: '已登录' } },
    });
    const blockId = (added.data as { blockId: string }).blockId;
    expect(
      parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)
        ?.blocks,
    ).toHaveLength(2);

    const updated = await executeWorkbenchTool(context, {
      tool: 'update_report_block',
      args: {
        blockId,
        block: { type: 'callout', tone: 'danger', title: '重要提醒', body: '阻断' },
      },
    });
    expect(
      parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)
        ?.blocks[1],
    ).toMatchObject({ title: '重要提醒' });

    await updated.undo?.();
    expect(
      parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)
        ?.blocks[1],
    ).toMatchObject({ title: '前置条件' });

    const removed = await executeWorkbenchTool(context, {
      tool: 'remove_report_block',
      args: { blockId },
    });
    expect(
      parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)
        ?.blocks,
    ).toHaveLength(1);
    await removed.undo?.();
    expect(
      parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)
        ?.blocks,
    ).toHaveLength(2);

    await init.undo?.();
    expect(await listDocumentsBySession(storage, sessionId)).toHaveLength(0);

    const frame = await executeWorkbenchTool(context, {
      tool: 'request_extra_frame',
      args: { timestampMs: 20_000 },
    });
    expect(context.requestExtraFrame).toHaveBeenCalledWith(20_000, undefined);
    expect(frame.message).toBe('已补抽 00:20 高清画面');
  });
});

describe('staged workbench changes', () => {
  it('stages report mutations without touching persisted IndexedDB records', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    await stageWorkbenchTool(
      { sessionId },
      records,
      { tool: 'init_report', args: { title: '草稿报告', subtitle: '仅在内存中暂存' } },
    );
    expect(records.documents[0]?.title).toBe('草稿报告');
    expect(await listDocumentsBySession(storage, sessionId)).toHaveLength(0);
  });

  it('rejects add_report_block when no report has been initialized yet', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    await expect(
      stageWorkbenchTool({ sessionId }, records, {
        tool: 'add_report_block',
        args: { block: { type: 'callout', tone: 'info', title: '无封面', body: '正文' } },
      }),
    ).rejects.toThrow('init_report');
  });

  it('reads session evidence via get_session_evidence and formats request_extra_frame as MM:SS', async () => {
    const evidence = vi.fn(async () => ({
      durationMs: 18_000,
      transcripts: [{ timeLabel: '00:01', startMs: 1000, endMs: 4000, text: 'a' }],
      interactions: [],
      errors: [],
      keyframes: [],
      truncated: false,
    }));
    const res = await stageWorkbenchTool(
      { sessionId, evidence },
      { items: [], documents: [] },
      { tool: 'get_session_evidence', args: {} },
    );
    expect(evidence).toHaveBeenCalledWith({ fromMs: undefined, toMs: undefined, limit: 80 });
    expect(res.data).toMatchObject({ transcripts: [{ text: 'a' }], truncated: false });

    const extraFrameId = '0190a5e6-0000-7000-8000-000000000605';
    const requestExtraFrame = vi.fn(async () => ({
      screenshotId: extraFrameId,
      image: { data: 'AAAA', mimeType: 'image/webp' },
    }));
    const frameRes = await stageWorkbenchTool(
      { sessionId, requestExtraFrame },
      { items: [], documents: [] },
      { tool: 'request_extra_frame', args: { timestampMs: 9000 } },
    );
    expect(requestExtraFrame).toHaveBeenCalledWith(9000, undefined);
    expect(frameRes.message).toBe('已补抽 00:09 高清画面');
  });
});

describe('parseWorkbenchOutput', () => {
  it('accepts plain natural language as a user-facing response', () => {
    expect(parseWorkbenchOutput('I reviewed the recording and found no issue.')).toEqual({
      action: 'message',
      content: 'I reviewed the recording and found no issue.',
    });
  });

  it('parses fenced JSON and unwraps the legacy result wrapper', () => {
    expect(
      parseWorkbenchOutput(
        '```json\n{"result":"{\\"action\\":\\"message\\",\\"content\\":\\"Done\\"}"}\n```',
      ),
    ).toEqual({
      action: 'message',
      content: 'Done',
    });
  });

  it('rejects an empty or unusable object instead of exposing its raw JSON', () => {
    expect(() => parseWorkbenchOutput('   ')).toThrow('模型响应没有可用内容');
    expect(() => parseWorkbenchOutput('{"unknown":"value"}')).toThrow('模型响应没有可用内容');
    expect(() => parseWorkbenchOutput('{"action":"message","content":"unclosed')).toThrow(
      '模型返回的 JSON 不完整',
    );
    expect(() => parseWorkbenchOutput('```json\n{"action":"message"')).toThrow(
      '模型返回的 JSON 不完整',
    );
  });
});

describe('parseWorkbenchOutput · 代码块与括号平衡', () => {
  it('parses a fenced response whose markdown field contains ts and json code blocks', () => {
    const markdown = [
      '# Title',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '```json',
      '{"a":1}',
      '```',
    ].join('\n');
    const expected = { action: 'convert_to_document' as const, title: 'T', markdown };
    expect(parseWorkbenchOutput('```json\n' + JSON.stringify(expected) + '\n```')).toEqual(
      expected,
    );
  });

  it('parses an unfenced response whose content field contains nested fences and braces', () => {
    const content = 'Run this:\n```\nnode -e "console.log({a:1})"\n```\nDone.';
    const expected = { action: 'message' as const, content };
    expect(parseWorkbenchOutput(JSON.stringify(expected))).toEqual(expected);
  });

  it('extracts the first balanced object from prose-wrapped or trailing JSON', () => {
    const body = JSON.stringify({ action: 'message', content: 'Done' });
    expect(parseWorkbenchOutput('Here is the result:\n' + body + '\n\nThat is all.')).toEqual({
      action: 'message',
      content: 'Done',
    });
    expect(extractJsonObject('x {"a":{"b":"} ] \\" "}} y')).toBe('{"a":{"b":"} ] \\" "}}');
    expect(extractJsonObject('no object here')).toBeUndefined();
  });

  it('recovers the leading complete items when a later item is truncated', () => {
    const text =
      '{"action":"replace_items","items":[{"title":"A","summary":"a","confidence":0.9},{"title":"B","summary":"b"';
    expect(parseWorkbenchOutput(text)).toMatchObject({
      action: 'replace_items',
      items: [{ title: 'A' }],
    });
  });

  it('distinguishes upstream truncation from a syntax failure', () => {
    let truncation: unknown;
    try {
      parseWorkbenchOutput('```json\n{"action":"message","content":"unclosed');
    } catch (error) {
      truncation = error;
    }
    expect(truncation).toBeInstanceOf(WorkbenchOutputError);
    expect(truncation).toMatchObject({ truncated: true });
    expect((truncation as Error).message).toMatch(/Token 上限/);
    expect(() => parseWorkbenchOutput('{"action":"message","content":1,}')).toThrow(/无效/);
    expect(() => parseWorkbenchOutput('{"action":"message","content":1,}}')).toThrow(/无效/);
    let syntax: unknown;
    try {
      parseWorkbenchOutput('{"action":"message","content":1,}');
    } catch (error) {
      syntax = error;
    }
    expect(syntax).toBeInstanceOf(WorkbenchOutputError);
    expect(syntax).toMatchObject({ truncated: false });
    expect((syntax as Error).message).not.toMatch(/Token 上限/);
  });
});

describe('toAgentTools', () => {
  const writeTools = ['init_report', 'add_report_block', 'update_report_block', 'remove_report_block'];

  it('turns every V3 workbench tool into an AgentTool with a flat JSON Schema and a Chinese label', () => {
    const tools = toAgentTools({ sessionId }, { items: [], documents: [] }, {});
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(AGENT_TOOL_LABELS).sort());
    expect(tools).toHaveLength(10);
    const init = tools.find((t) => t.name === 'init_report')!;
    expect(init.label).toBe('搭建报告封面');
    expect(init.parameters).not.toHaveProperty('$schema');
    expect((init.parameters as { required: string[] }).required).toContain('title');
    for (const tool of tools) expect(tool.description.length).toBeGreaterThan(4);
  });

  it('returns the extracted frame as an image content block so the next turn can see it', async () => {
    const extraFrameId = '0190a5e6-0000-7000-8000-000000000605';
    const requestExtraFrame = vi.fn(async () => ({
      screenshotId: extraFrameId,
      image: { data: 'AAAA', mimeType: 'image/webp' },
    }));
    const tool = toAgentTools({ sessionId, requestExtraFrame }, { items: [], documents: [] }, {}).find(
      (t) => t.name === 'request_extra_frame',
    )!;
    const result = await tool.execute('tc1', { timestampMs: 9000 });
    expect(result.content).toEqual(
      expect.arrayContaining([
        { type: 'image', data: 'AAAA', mimeType: 'image/webp' },
        expect.objectContaining({ type: 'text' }),
      ]),
    );
    expect(result.isError).toBe(false);
    expect((result.details as { screenshotId: string }).screenshotId).toBe(extraFrameId);
  });

  it('reports a failed write as isError without throwing and signals record changes only on success', async () => {
    const onRecordsChanged = vi.fn();
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    const tools = toAgentTools({ sessionId }, records, { onRecordsChanged });
    const bad = await tools
      .find((t) => t.name === 'add_report_block')!
      .execute('tc2', { block: { type: 'callout', tone: 'info', title: 'x', body: 'y' } });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('init_report') });
    expect(onRecordsChanged).not.toHaveBeenCalled();

    await tools
      .find((t) => t.name === 'init_report')!
      .execute('tc3', { title: 'A', subtitle: 'B' });
    expect(onRecordsChanged).toHaveBeenCalledWith('init_report');
    expect(records.documents).toHaveLength(1);

    await tools.find((t) => t.name === 'get_session_evidence')!.execute('tc4', {});
    expect(onRecordsChanged).toHaveBeenCalledTimes(1);
  });

  it('applies the sanitize hook before staging', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    const sanitize = vi.fn((call: unknown) => call);
    const tools = toAgentTools({ sessionId }, records, { sanitize: sanitize as never });
    await tools.find((t) => t.name === 'init_report')!.execute('tc5', { title: 'B', subtitle: 'S' });
    expect(sanitize).toHaveBeenCalledTimes(1);
    expect(records.documents[0]?.title).toBe('B');
  });

  it('only the write tools signal record changes', () => {
    const labels = Object.keys(AGENT_TOOL_LABELS);
    for (const name of writeTools) expect(labels).toContain(name);
    expect(labels).toContain('get_session_evidence');
    expect(labels).toContain('request_extra_frame');
  });
});

describe('parseChecklistFallback', () => {
  it('returns a useful message for empty output and extracts markdown checklist items', () => {
    expect(parseChecklistFallback('  ')).toEqual({
      action: 'message',
      content: '模型未返回内容，请重试。',
    });
    expect(parseChecklistFallback('- 入口无法打开\n- 缺少错误提示')).toEqual({
      action: 'replace_items',
      items: [
        { title: '入口无法打开', confidence: 0.5 },
        { title: '缺少错误提示', confidence: 0.5 },
      ],
    });
  });

  it('extracts every balanced item object from a bare JSON array wrapped in prose', () => {
    const text =
      '整理结果如下：[{"title":"A","confidence":0.9},{"title":"B","summary":"含 } 括号","confidence":0.8}] 以上。';
    expect(parseChecklistFallback(text)).toEqual({
      action: 'replace_items',
      items: [
        { title: 'A', confidence: 0.9 },
        { title: 'B', summary: '含 } 括号', confidence: 0.8 },
      ],
    });
  });

  it('reuses the ModelOutput envelope when the text is one', () => {
    expect(
      parseChecklistFallback('{"action":"convert_to_document","title":"T","markdown":"# T"}'),
    ).toEqual({ action: 'convert_to_document', title: 'T', markdown: '# T' });
  });

  it('falls back to a message for prose and never raises the legacy no-content error', () => {
    const prose = '我觉得这次录屏没有明显问题。';
    expect(parseChecklistFallback(prose)).toEqual({ action: 'message', content: prose });
    for (const bad of ['{', '[{"title":', '```json', '{"action":']) {
      const output = parseChecklistFallback(bad);
      expect(output.action).toBe('message');
      expect(JSON.stringify(output)).not.toMatch(/没有可用内容|JSON 无效|JSON 不完整/);
    }
  });

  it('salvages the leading complete items of a truncated array', () => {
    const output = parseChecklistFallback('[{"title":"ok","confidence":0.9},{"title":"cut","confi');
    expect(output).toEqual({ action: 'replace_items', items: [{ title: 'ok', confidence: 0.9 }] });
  });
});

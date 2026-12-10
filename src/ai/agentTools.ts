/**
 * Bridges the 7 V3 atomic workbench report tools onto pi's `AgentTool` shape.
 * Uses flat, cheap-model-friendly JSON Schemas (no oneOf/anyOf/additionalProperties:false)
 * plus tolerant pre-normalization before Zod validation.
 */
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { JsonValue } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { parseReportDocument } from '../report/schema';
import { withToolTimeout } from './loopGuard';
import {
  formatBlockValidationError,
  normalizeBlockPayload,
  stageWorkbenchTool,
  WorkbenchToolCallSchema,
  type FrameAnchorLookup,
  type WorkbenchToolCall,
  type WorkbenchToolRecords,
  type WorkbenchToolScope,
} from './workbenchTools';

export const AGENT_TOOL_LABELS: Record<WorkbenchToolCall['tool'], string> = {
  get_session_evidence: '读取录屏素材',
  get_current_report: '查看当前报告',
  init_report: '搭建报告封面',
  add_report_block: '添加报告模块',
  update_report_block: '更新报告模块',
  remove_report_block: '精简报告模块',
  reorder_report_blocks: '调整模块顺序',
  request_extra_frame: '补抽高清画面',
  inspect_frame: '放大查验画面',
  search_session_evidence: '检索录屏线索',
};

const WRITE_TOOLS: ReadonlySet<WorkbenchToolCall['tool']> = new Set<WorkbenchToolCall['tool']>([
  'init_report',
  'add_report_block',
  'update_report_block',
  'remove_report_block',
  'reorder_report_blocks',
]);

const MEDIA_TOOLS: ReadonlySet<WorkbenchToolCall['tool']> = new Set<WorkbenchToolCall['tool']>([
  'request_extra_frame',
  'inspect_frame',
]);

function timeoutMsForTool(name: WorkbenchToolCall['tool']): number {
  if (MEDIA_TOOLS.has(name)) return 20_000;
  if (WRITE_TOOLS.has(name)) return 5_000;
  return 8_000;
}

const CONTENT_BLOCK_TYPES = [
  'visual_flow',
  'narrative',
  'summary_cards',
  'callout',
  'step_timeline',
  'issue_card',
  'before_after',
  'comparison_table',
  'code_evidence',
  'quote_highlight',
  'action_checklist',
] as const;

const ALL_BLOCK_TYPES = ['hero', ...CONTENT_BLOCK_TYPES] as const;

const AddReportBlockToolSchema = z.object({
  blockType: z.enum(CONTENT_BLOCK_TYPES).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const UpdateReportBlockToolSchema = z.object({
  blockId: z.string().trim().min(1),
  blockType: z.enum(ALL_BLOCK_TYPES).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const DESCRIPTIONS: Record<WorkbenchToolCall['tool'], string> = {
  get_session_evidence: '分页读取录屏语音、交互、报错与关键帧（按需调用）。',
  get_current_report: '读取报告：mode="outline" 看目录，blockId 读单块，留空读全文。',
  init_report: '创建封面 hero：title(≤30字)、subtitle(≤80字)、badge?、meta?(≤4)。',
  add_report_block: '追加组件块：传 blockType 与 payload（不含 type）。',
  update_report_block: '按 blockId 局部合并更新组件，未传字段保留。',
  remove_report_block: '按 blockId 删除正文块（hero 不可删）。',
  reorder_report_blocks: '按 orderedBlockIds 重排正文块顺序。',
  request_extra_frame: '按 timestampMs 补抽高清帧。',
  inspect_frame: '按 screenshotId 重看高清帧，支持 cropBox {x,y,w,h} 放大。',
  search_session_evidence: '按关键词检索语音、交互、定位器与报错。',
};

export interface AgentToolHooks {
  onRecordsChanged?: (tool: WorkbenchToolCall['tool']) => void;
  sanitize?: (call: WorkbenchToolCall) => WorkbenchToolCall;
  frameLookup?: FrameAnchorLookup;
  availableFrameIds?: ReadonlySet<string>;
  verifiedFilePaths?: ReadonlySet<string>;
  frameAliasMap?: ReadonlyMap<string, string>;
}

function stripStrictSchemaKeywords(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripStrictSchemaKeywords);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === '$schema' || (key === 'additionalProperties' && value === false)) continue;
    out[key] = stripStrictSchemaKeywords(value);
  }
  return out;
}

function parametersOf(shape: z.ZodObject): Record<string, unknown> {
  return stripStrictSchemaKeywords(z.toJSONSchema(shape)) as Record<string, unknown>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 兼容 3 种调用形态：
 * 1) 新扁平格式：{ blockType, payload }
 * 2) 旧嵌套格式：{ block: { type, ... } }
 * 3) 模型直接平铺：{ type, ... } 或局部 { payload }
 */
function unwrapBlockArgs(
  raw: Record<string, unknown>,
  fallbackType?: string,
): Record<string, unknown> {
  if (typeof raw.blockType === 'string' && isPlainRecord(raw.payload)) {
    return { ...raw.payload, type: raw.blockType };
  }
  if (isPlainRecord(raw.block)) {
    return {
      ...raw.block,
      ...(typeof raw.block.type === 'string'
        ? {}
        : typeof raw.blockType === 'string'
          ? { type: raw.blockType }
          : fallbackType
            ? { type: fallbackType }
            : {}),
    };
  }
  if (isPlainRecord(raw.payload)) {
    return {
      ...raw.payload,
      ...(typeof raw.payload.type === 'string'
        ? {}
        : fallbackType
          ? { type: fallbackType }
          : {}),
    };
  }
  const { blockId: _bid, blockType: _bt, ...rest } = raw;
  return {
    ...rest,
    ...(typeof rest.type === 'string'
      ? {}
      : typeof raw.blockType === 'string'
        ? { type: raw.blockType }
        : fallbackType
          ? { type: fallbackType }
          : {}),
  };
}

function toolNameOf(
  option: (typeof WorkbenchToolCallSchema.options)[number],
): WorkbenchToolCall['tool'] {
  return option.shape.tool.value as WorkbenchToolCall['tool'];
}

function toolSchemaFor(
  name: WorkbenchToolCall['tool'],
  option: (typeof WorkbenchToolCallSchema.options)[number],
): z.ZodObject {
  if (name === 'add_report_block') return AddReportBlockToolSchema;
  if (name === 'update_report_block') return UpdateReportBlockToolSchema;
  return option.shape.args as z.ZodObject;
}

export function toAgentTools(
  scope: WorkbenchToolScope,
  records: WorkbenchToolRecords,
  hooks: AgentToolHooks = {},
): AgentTool<Record<string, unknown>>[] {
  return WorkbenchToolCallSchema.options.map((option) => {
    const name = toolNameOf(option);
    const write = WRITE_TOOLS.has(name);
    return {
      name,
      label: AGENT_TOOL_LABELS[name],
      description: DESCRIPTIONS[name],
      parameters: parametersOf(toolSchemaFor(name, option)),
      replay: write ? 'never' : 'safe',
      executionMode: write || name === 'request_extra_frame' ? 'sequential' : 'parallel',
      execute: async (_toolCallId, params, signal): Promise<AgentToolResult> => {
        if (isPlainRecord(params) && typeof params.__wlParseError === 'string') {
          const message = params.__wlParseError;
          return {
            content: [{ type: 'text', text: message }],
            details: { error: message } as JsonValue,
            isError: true,
          };
        }
        let detectedBlockType: string | undefined;
        try {
          let normalizedArgs: unknown = params;
          if (name === 'add_report_block' && isPlainRecord(params)) {
            const unwrapped = unwrapBlockArgs(params);
            detectedBlockType = typeof unwrapped.type === 'string' ? unwrapped.type : undefined;
            const normalizedBlock = normalizeBlockPayload(
              unwrapped,
              hooks.frameLookup,
              hooks.verifiedFilePaths,
              hooks.availableFrameIds,
              hooks.frameAliasMap,
            );
            normalizedArgs = { block: normalizedBlock };
          } else if (name === 'update_report_block' && isPlainRecord(params)) {
            const blockId = typeof params.blockId === 'string' ? params.blockId.trim() : '';
            const currentReport = parseReportDocument(records.documents[0]?.reportJson);
            const existingBlock = currentReport?.blocks.find((b) => b.id === blockId);
            const incoming = unwrapBlockArgs(params, existingBlock?.type);
            detectedBlockType =
              (typeof incoming.type === 'string' ? incoming.type : existingBlock?.type) ?? undefined;
            const merged = existingBlock
              ? {
                  ...existingBlock,
                  ...incoming,
                  type: typeof incoming.type === 'string' ? incoming.type : existingBlock.type,
                  id: existingBlock.id,
                }
              : incoming;
            const normalizedBlock = normalizeBlockPayload(
              merged,
              hooks.frameLookup,
              hooks.verifiedFilePaths,
              hooks.availableFrameIds,
              hooks.frameAliasMap,
            );
            normalizedArgs = { blockId, block: normalizedBlock };
          } else if (name === 'init_report' && isPlainRecord(params)) {
            const normalizedHero = normalizeBlockPayload({ type: 'hero', ...params });
            if (isPlainRecord(normalizedHero)) {
              const { type: _t, ...rest } = normalizedHero;
              normalizedArgs = rest;
            }
          } else if (name === 'inspect_frame' && isPlainRecord(params)) {
            const rawId = typeof params.screenshotId === 'string' ? params.screenshotId.trim() : '';
            const resolvedId =
              hooks.frameAliasMap?.get(rawId) ??
              hooks.frameAliasMap?.get(rawId.toUpperCase()) ??
              rawId;
            normalizedArgs = { ...params, screenshotId: resolvedId };
          }

          const rawCall = { tool: name, args: normalizedArgs } as WorkbenchToolCall;
          const sanitized = hooks.sanitize ? hooks.sanitize(rawCall) : rawCall;
          const parsed = WorkbenchToolCallSchema.parse(sanitized);
          const result = await withToolTimeout(
            (toolSignal) => stageWorkbenchTool(scope, records, parsed, toolSignal),
            timeoutMsForTool(name),
            name,
            signal,
          );
          if (write) hooks.onRecordsChanged?.(name);
          const dataObj = isPlainRecord(result.data) ? result.data : undefined;
          const image =
            (name === 'request_extra_frame' || name === 'inspect_frame') &&
            dataObj &&
            isPlainRecord(dataObj.image) &&
            typeof dataObj.image.data === 'string' &&
            typeof dataObj.image.mimeType === 'string'
              ? { data: dataObj.image.data, mimeType: dataObj.image.mimeType }
              : undefined;
          const frameIndex =
            (name === 'request_extra_frame' || name === 'inspect_frame') &&
            typeof dataObj?.index === 'string'
              ? dataObj.index
              : undefined;
          let safeData: unknown = result.data;
          if (dataObj && ('image' in dataObj || 'index' in dataObj)) {
            const { image: _strippedImage, index: _strippedIndex, ...rest } = dataObj;
            safeData = { ...rest, ...(image ? { imageAttached: true } : {}) };
          }
          const text =
            safeData !== undefined ? JSON.stringify(safeData) : result.message;
          return {
            content: [
              { type: 'text', text: frameIndex ? `${text}\n${frameIndex}` : text },
              ...(image
                ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }]
                : []),
            ],
            details: (safeData ?? { message: result.message }) as JsonValue,
            isError: false,
          };
        } catch (error) {
          const message =
            error instanceof z.ZodError
              ? formatBlockValidationError(error, detectedBlockType)
              : error instanceof Error
                ? error.message
                : '工具执行失败';
          return {
            content: [{ type: 'text', text: message }],
            details: { error: message } as JsonValue,
            isError: true,
          };
        }
      },
    };
  });
}

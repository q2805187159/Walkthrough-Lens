import { blockTypeLabel, type ReportBlock } from '../report/schema';

export type ToolIconName =
  | 'FileSearch'
  | 'LayoutTemplate'
  | 'Blocks'
  | 'PencilLine'
  | 'Trash2'
  | 'Camera'
  | 'Sparkles';

export interface HumanizedToolAction {
  icon: ToolIconName;
  label: string;
  text: string;
}

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const MS_RANGE_RE = /\b(\d+)\s*[–-]\s*(\d+)\s*ms\b/gi;
const SINGLE_MS_RE = /\b(\d+)\s*ms\b/gi;
const WL_PREFIX_RE = /\[wl:[^\]]+\]\s*/gi;

const KNOWN_BLOCK_TYPES = new Set<ReportBlock['type']>([
  'hero',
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
]);

export function formatDurationMmSs(timestampMs: number): string {
  const safeMs = Number.isFinite(timestampMs) ? Math.max(0, timestampMs) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

export function formatShortDuration(durationMs: number): string {
  const safeSeconds = Math.max(1, Math.round(Math.max(0, durationMs) / 1000));
  if (safeSeconds < 60) return `${safeSeconds} 秒`;
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

/**
 * 清除文本中可能意外泄露的 UUID 与原始毫秒区间，保障界面零技术乱码。
 */
export function sanitizeUserFacingText(raw: string): string {
  return raw
    .replace(WL_PREFIX_RE, '')
    .replace(UUID_RE, '')
    .replace(MS_RANGE_RE, (_match, from: string, to: string) => {
      return `${formatDurationMmSs(Number(from))}–${formatDurationMmSs(Number(to))}`;
    })
    .replace(SINGLE_MS_RE, (_match, ms: string) => formatDurationMmSs(Number(ms)))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * 将底层技术错误（Zod 校验栈、JSON 异常、HTTP 状态码、UUID 等）映射为 ≤25 字的友好中文提示；
 * 原始技术详情输出到开发控制台 `console.warn`。
 */
export function humanizeError(raw: string): string {
  const text = raw.trim();
  if (!text) return '操作未能完成，请重试';

  const looksTechnical =
    UUID_RE.test(text) ||
    WL_PREFIX_RE.test(text) ||
    /zod|invalid_type|expected|received|json|syntaxerror|typeerror|validation failed|stack|http\s*\d{3}|\b401\b|\b403\b|\b429\b|\b50\d\b|[{[\]}]/i.test(
      text,
    ) ||
    text.length > 25;
  UUID_RE.lastIndex = 0;
  WL_PREFIX_RE.lastIndex = 0;

  if (looksTechnical) {
    console.warn('[wl:ui]', text);
  }

  if (/\[wl:mic\]|mic-denied|麦克风.*(?:拒绝|失败|不可用|授权|超时)|NotFoundError/i.test(text)) {
    return '麦克风授权未通过，请重新授权';
  }
  if (/Cannot capture a tab|tabCapture|\[wl:start\]|Extension has not been invoked/i.test(text)) {
    return '当前标签页无法录制，请改用桌面录制';
  }
  if (/\[wl:offscreen\]|offscreen/i.test(text)) {
    return '录制引擎启动超时，请重试';
  }
  if (/中止|abort|取消|停止/i.test(text)) return '已停止本次生成';
  if (/401|403|unauthorized|api key|密钥无效|鉴权/i.test(text)) return '模型密钥无效，请核对配置';
  if (/429|rate limit|quota|限流|频繁/i.test(text)) return '请求过于频繁，请稍后重试';
  if (/timeout|timed out|超时|network|failed to fetch|网络/i.test(text)) return '网络连接超时，请稍后重试';
  if (/token 上限|max_tokens|截断/i.test(text)) return '输出达到长度上限，请重试';
  if (/init_report|封面/i.test(text)) return '正在补全报告结构，请稍候';
  if (/zod|validation|invalid|参数|schema|required|json/i.test(text)) {
    return '参数格式不完整，Agent 正在自动重试';
  }
  if (/50\d|internal server|upstream|服务/i.test(text)) return '模型服务暂时不可用，请重试';

  const cleaned = sanitizeUserFacingText(text);
  if (!cleaned) return '步骤执行异常，请重试';
  return cleaned.length <= 25 ? cleaned : `${cleaned.slice(0, 24)}…`;
}

function readBlockTypeLabel(args: Record<string, unknown>): string | undefined {
  const flatType = typeof args.blockType === 'string' ? args.blockType : undefined;
  const block = args.block;
  const nestedType =
    block && typeof block === 'object' ? (block as { type?: unknown }).type : undefined;
  const rawType = flatType ?? (typeof nestedType === 'string' ? nestedType : undefined);
  if (!rawType) return undefined;
  if (KNOWN_BLOCK_TYPES.has(rawType as ReportBlock['type'])) {
    return blockTypeLabel(rawType as ReportBlock['type']);
  }
  return undefined;
}

function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return sanitizeUserFacingText(raw).slice(0, 32);
}

/**
 * 统一将 Agent 工具调用翻译为优雅的中文动作文案与 Lucide 图标名。
 * 绝不暴露任何英文函数名、UUID、原始毫秒数或 JSON 片段。
 */
export function humanizeToolAction(
  name: string,
  args: Record<string, unknown> = {},
  running = false,
  error?: string,
): HumanizedToolAction {
  const safeError = error ? humanizeError(error) : undefined;

  switch (name) {
    case 'get_session_evidence':
    case 'get_session_telemetry':
      return {
        icon: 'FileSearch',
        label: '读取录屏素材',
        text: safeError
          ? safeError
          : running
            ? '正在分析录屏语音与页面线索'
            : '已读取录屏素材',
      };

    case 'get_current_report':
      return {
        icon: 'FileSearch',
        label: '查看当前报告',
        text: safeError
          ? safeError
          : running
            ? '正在读取已有报告结构'
            : '已读取当前报告结构',
      };

    case 'init_report': {
      const title = cleanTitle(args.title);
      return {
        icon: 'LayoutTemplate',
        label: '搭建报告封面',
        text: safeError
          ? safeError
          : running
            ? '正在搭建报告封面与结构'
            : title
              ? `已创建报告：《${title}》`
              : '已创建报告封面',
      };
    }

    case 'add_report_block': {
      const blockLabel = readBlockTypeLabel(args);
      return {
        icon: 'Blocks',
        label: '添加报告模块',
        text: safeError
          ? safeError
          : running
            ? blockLabel
              ? `正在添加「${blockLabel}」`
              : '正在添加报告模块'
            : blockLabel
              ? `已添加「${blockLabel}」`
              : '已添加报告模块',
      };
    }

    case 'update_report_block':
      return {
        icon: 'PencilLine',
        label: '更新报告模块',
        text: safeError
          ? safeError
          : running
            ? '正在更新报告模块'
            : '已更新报告模块',
      };

    case 'remove_report_block':
      return {
        icon: 'Trash2',
        label: '精简报告模块',
        text: safeError
          ? safeError
          : running
            ? '正在精简冗余模块'
            : '已精简冗余模块',
      };

    case 'reorder_report_blocks':
      return {
        icon: 'LayoutTemplate',
        label: '调整模块顺序',
        text: safeError
          ? safeError
          : running
            ? '正在调整报告模块顺序'
            : '已调整报告模块顺序',
      };

    case 'search_session_evidence': {
      const q = cleanTitle(args.query);
      return {
        icon: 'FileSearch',
        label: '检索录屏线索',
        text: safeError
          ? safeError
          : running
            ? q
              ? `正在检索「${q}」相关线索`
              : '正在检索录屏线索'
            : q
              ? `已检索「${q}」相关线索`
              : '已完成线索检索',
      };
    }

    case 'inspect_frame':
      return {
        icon: 'Camera',
        label: '放大查验画面',
        text: safeError
          ? safeError
          : running
            ? '正在查验关键帧画面细节'
            : '已查验关键帧画面细节',
      };

    case 'request_extra_frame': {
      const time =
        typeof args.timestampMs === 'number' ? formatDurationMmSs(args.timestampMs) : '';
      return {
        icon: 'Camera',
        label: '补抽高清画面',
        text: safeError
          ? safeError
          : running
            ? time
              ? `正在补抽 ${time} 高清画面`
              : '正在补抽高清画面'
            : time
              ? `已补抽 ${time} 高清画面`
              : '已补抽高清画面',
      };
    }

    default:
      return {
        icon: 'Sparkles',
        label: '构建报告步骤',
        text: safeError ? safeError : running ? '正在整理报告内容' : '已完成步骤',
      };
  }
}

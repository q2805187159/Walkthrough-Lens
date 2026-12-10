import type { ModelProfile, ModelThinkingDepth } from '../types/schema';

type Connection = Pick<ModelProfile, 'baseUrl' | 'modelId' | 'protocol'>;
type ThinkingParameters = {
  effort?: 'none' | 'low' | 'medium' | 'high' | 'max';
  toggle?: 'enabled' | 'disabled';
  enableThinking?: boolean;
  openRouterReasoning?: { effort: 'none' | 'low' | 'medium' | 'high' };
  google?: { thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH' } | { thinkingBudget: number };
  withoutTools?: true;
  withoutSampling?: true;
  preserveThinkingHistory?: true;
  useRawOverrides?: true;
  hint?: string;
};

const ranked = { low: 'low', medium: 'high', high: 'max' } as const;
const geminiLevel = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH' } as const;
const geminiBudget = { low: 1024, medium: 4096, high: 8192 } as const;
const unavailable = {
  useRawOverrides: true,
  hint: '此模型的思考深度由高级请求参数或服务默认设置决定。',
} as const;
const cannotTurnOff = { hint: '此模型无法关闭思考，Off 将使用服务默认值。' };
const openAiDirect = {
  withoutSampling: true,
  withoutTools: true,
  hint: '此档位使用直接整理模式，兼容此模型的 Chat Completions 接口。',
} as const;

function connectionUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

export function modelThinkingParameters(profile: Connection, depth: ModelThinkingDepth): ThinkingParameters {
  const rawId = profile.modelId.trim().toLowerCase().replace(/^models\//, '');
  const id = rawId.replace(/^(?:openai|google|deepseek|qwen|zhipu|z-ai|anthropic|x-ai|moonshotai)\//, '');
  const endpoint = connectionUrl(profile.baseUrl);
  const isOpenRouter = endpoint?.hostname === 'openrouter.ai';
  if (isOpenRouter) {
    if (depth === 'default') return {};
    return { openRouterReasoning: { effort: depth === 'off' ? 'none' : depth } };
  }
  const isDashScopeOrSiliconFlow =
    endpoint?.hostname === 'dashscope.aliyuncs.com' ||
    endpoint?.hostname === 'dashscope-intl.aliyuncs.com' ||
    endpoint?.hostname === 'api.siliconflow.cn';
  if (isDashScopeOrSiliconFlow && /^qwen3(?:\.|[-:]|$)/.test(id)) {
    if (depth === 'default') return {};
    return { enableThinking: depth !== 'off' };
  }
  const isZhipu = profile.protocol !== 'google_gemini' && endpoint?.protocol === 'https:' &&
    (endpoint.hostname === 'open.bigmodel.cn' || endpoint.hostname === 'api.z.ai');
  const compatibleGlm = id === 'glm-5.4' && profile.protocol === 'openai_compatible' && !isZhipu;
  if (profile.protocol === 'google_gemini') {
    if (/^gemini-(?:3-flash-preview|3\.(?:1-pro|5-flash-lite|[678]-flash)(?:-preview(?:-[\d-]+)?)?|4-(?:argon|carbon|neon|hydrogen))$/.test(id)) {
      if (depth === 'default') return {};
      return depth === 'off' ? cannotTurnOff : { google: { thinkingLevel: geminiLevel[depth] } };
    }
    if (/^gemini-3-pro(?:-|$)/.test(id)) {
      if (depth === 'default') return {};
      if (depth === 'off') return cannotTurnOff;
      if (depth === 'medium') return { google: { thinkingLevel: 'HIGH' }, hint: '此模型支持 Low 和 High，Medium 将使用 High。' };
      return { google: { thinkingLevel: geminiLevel[depth] } };
    }
    if (/^gemini-2\.5-(?:flash|pro)(?:-preview(?:-[\d-]+)?)?$/.test(id)) {
      if (depth === 'default') return {};
      if (depth === 'off' && /^gemini-2\.5-pro(?:-|$)/.test(id)) return cannotTurnOff;
      return { google: { thinkingBudget: depth === 'off' ? 0 : geminiBudget[depth] } };
    }
    return unavailable;
  }
  if (compatibleGlm && depth === 'off') return { toggle: 'disabled' };
  if (isZhipu && /^glm-5\.[34](?:-|$)/.test(id)) {
    if (depth === 'default') return { preserveThinkingHistory: true };
    if (depth === 'off') {
      return { ...cannotTurnOff, preserveThinkingHistory: true };
    }
    return { toggle: 'enabled', effort: ranked[depth] };
  }
  if (isZhipu && /^glm-5\.2(?:-|$)/.test(id)) {
    if (depth === 'default') return { preserveThinkingHistory: true };
    return depth === 'off' ? { toggle: 'disabled' } : {
      toggle: 'enabled', effort: depth === 'high' ? 'max' : 'high',
      ...(depth === 'low' && { hint: '此模型的最低可用思考深度为 High。' }),
    };
  }
  if (isZhipu && /^glm-(?:4\.[567]v?|5(?:\.[01]|v)?)(?:-|$)/.test(id)) {
    if (depth === 'default') return { preserveThinkingHistory: true };
    return depth === 'off' ? { toggle: 'disabled' } : {
      toggle: 'enabled', hint: '此模型支持开启思考，Low、Medium 和 High 均会开启。',
    };
  }
  if (/^deepseek-reasoner(?:-|$)/.test(id)) {
    if (depth === 'default') return { preserveThinkingHistory: true };
    return depth === 'off'
      ? { ...cannotTurnOff, preserveThinkingHistory: true }
      : { preserveThinkingHistory: true, hint: 'DeepSeek Reasoner 始终开启深度思考。' };
  }
  if (endpoint?.origin === 'https://api.deepseek.com' && /^deepseek-(?:flash|v4(?:\.1)?-(?:pro|flash))$/.test(id)) {
    if (depth === 'default') return {};
    return { effort: depth === 'off' ? 'none' : ranked[depth] };
  }
  const isGrok = profile.protocol === 'xai_grok' || endpoint?.origin === 'https://api.x.ai';
  if (isGrok && /^grok-4\.(?:[567]|20-multi-agent)(?:-|$)/.test(id)) {
    if (depth === 'default') return {};
    return depth === 'off' ? cannotTurnOff : { effort: depth };
  }
  if (isGrok && /^grok-4\.3(?:-|$)/.test(id)) {
    if (depth === 'default') return {};
    return depth === 'high'
      ? { effort: 'medium', hint: '此模型的最高可用思考深度为 Medium。' }
      : { effort: depth === 'off' ? 'none' : depth };
  }
  const isOpenAI = profile.protocol === 'openai_native' || endpoint?.origin === 'https://api.openai.com';
  if (isOpenAI && /^(?:gpt-5(?:\.[1245])?(?:-(?:mini|nano))?|o[13]|o[34]-mini)(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
    if (depth === 'default') return /^gpt-5\.5(?:-|$)/.test(id) ? openAiDirect : {};
    if (depth === 'off') return /^gpt-5\.[1245](?:-|$)/.test(id) ? { effort: 'none' } : cannotTurnOff;
    return /^gpt-5\.[45](?:-|$)/.test(id)
      ? { ...openAiDirect, effort: depth }
      : { effort: depth, withoutSampling: true };
  }
  if (isOpenAI && /^gpt-4o(?:-|$)/.test(id)) {
    return depth === 'default' ? {} : { hint: '此模型没有独立的思考深度，将使用服务默认值。' };
  }
  if (endpoint?.protocol === 'http:' && endpoint.port === '11434' &&
    /^(?:localhost|127\.0\.0\.1)$/.test(endpoint.hostname) && /^(?:qwen3(?:\.[56]|-vl)?|deepseek-r1|gpt-oss)(?::|$)/.test(id)) {
    if (depth === 'default') return {};
    return {
      effort: depth === 'off' ? (id.startsWith('gpt-oss') ? 'low' : 'none') : depth,
      hint: depth === 'off' && id.startsWith('gpt-oss')
        ? '此本地模型无法关闭思考，Off 会使用 Low。'
        : 'Ollama 会按本地模型支持的档位处理。',
    };
  }
  return unavailable;
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined;
}

export function savedThinkingDepth(extraBody: Record<string, unknown>): ModelThinkingDepth {
  const generation = jsonObject(extraBody.generationConfig ?? extraBody.generation_config);
  const thinking = jsonObject(generation?.thinkingConfig ?? generation?.thinking_config);
  const effort = extraBody.reasoning_effort ?? thinking?.thinkingLevel ?? thinking?.thinking_level;
  const toggle = jsonObject(extraBody.thinking)?.type;
  if (toggle === 'disabled') return 'off';
  switch (typeof effort === 'string' ? effort.toLowerCase() : effort) {
    case 'none': return 'off';
    case 'minimal':
    case 'low': return 'low';
    case 'medium': return 'medium';
    case 'high':
    case 'xhigh':
    case 'max': return 'high';
  }
  if ((thinking?.thinkingBudget ?? thinking?.thinking_budget) === 0) return 'off';
  return toggle === 'enabled' ? 'medium' : 'default';
}

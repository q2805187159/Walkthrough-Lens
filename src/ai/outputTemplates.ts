/**
 * 预设 Skill 角色注册表（V2：5 个内置 Skill + 自定义 Skill）。
 * 默认首选 `builtin:auto-smart`（智能识别），按录屏意图自动选择最佳组件组合。
 */
import { OutputTemplatePresetSchema, type OutputTemplatePreset } from '../types/schema';
import { chromeLocalKeyValueStorage, withStorageLock, type KeyValueStorage } from '../storage/kvStorage';
import { updateSettings } from '../storage/settings';

const STORAGE_KEY = 'wl:outputTemplates';
export const DEFAULT_OUTPUT_TEMPLATE_ID = 'builtin:auto-smart';

const LEGACY_TEMPLATE_ALIASES: Record<string, string> = {
  'builtin:walkthrough-review': 'builtin:bug-diagnosis',
  'builtin:sop-tutorial': 'builtin:sop-guide',
  'builtin:free-chat': 'builtin:auto-smart',
};

export function resolveOutputTemplate(
  templates: readonly OutputTemplatePreset[],
  requestedId: string,
  recorded?: OutputTemplatePreset,
): OutputTemplatePreset | undefined {
  if (recorded?.id === requestedId) return recorded;
  const direct = templates.find(({ id }) => id === requestedId);
  if (direct) return direct;
  const aliasedId = LEGACY_TEMPLATE_ALIASES[requestedId];
  if (aliasedId) {
    const aliased = templates.find(({ id }) => id === aliasedId);
    if (aliased) return aliased;
  }
  return templates.find(({ id }) => id === DEFAULT_OUTPUT_TEMPLATE_ID) ?? templates[0];
}

function defaultStorage(): KeyValueStorage {
  return chromeLocalKeyValueStorage();
}

async function loadCustom(storage: KeyValueStorage): Promise<OutputTemplatePreset[]> {
  const raw = await storage.get<OutputTemplatePreset[]>(STORAGE_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const r = OutputTemplatePresetSchema.safeParse(item);
    return r.success ? [r.data] : [];
  });
}

async function persistCustom(
  storage: KeyValueStorage,
  templates: OutputTemplatePreset[],
): Promise<void> {
  await storage.set(STORAGE_KEY, templates);
}

export async function listOutputTemplates(
  storage: KeyValueStorage = defaultStorage(),
): Promise<OutputTemplatePreset[]> {
  return [...BUILT_IN_OUTPUT_TEMPLATES, ...(await loadCustom(storage))];
}

export async function saveOutputTemplate(
  template: unknown,
  storage: KeyValueStorage = defaultStorage(),
): Promise<OutputTemplatePreset> {
  const r = OutputTemplatePresetSchema.safeParse(template);
  if (!r.success) {
    throw new Error(`[wl:templates] OutputTemplatePreset 不合法：${r.error.message}`);
  }
  if (r.data.builtIn) {
    throw new Error('[wl:templates] 内置模板不可覆盖（built-in 不可变）');
  }
  return withStorageLock(storage, STORAGE_KEY, async () => {
    const custom = await loadCustom(storage);
    await persistCustom(storage, [...custom.filter((t) => t.id !== r.data.id), r.data]);
    return r.data;
  });
}

export async function deleteOutputTemplate(
  id: string,
  storage: KeyValueStorage = defaultStorage(),
): Promise<void> {
  if (BUILT_IN_OUTPUT_TEMPLATES.some((t) => t.id === id)) {
    throw new Error('[wl:templates] 内置模板不可删除');
  }
  await withStorageLock(storage, STORAGE_KEY, async () => {
    const custom = await loadCustom(storage);
    await persistCustom(storage, custom.filter((t) => t.id !== id));
    await updateSettings(
      (settings) =>
        settings.defaultOutputTemplateId === id
          ? { defaultOutputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID }
          : undefined,
      storage,
    );
  });
}

/* ------------------------------ 5 个内置预设 Skill ------------------------------ */

function builtIn(
  input: Parameters<typeof OutputTemplatePresetSchema.parse>[0],
): OutputTemplatePreset {
  return OutputTemplatePresetSchema.parse(input);
}

export const BUILT_IN_OUTPUT_TEMPLATES: OutputTemplatePreset[] = [
  builtIn({
    id: 'builtin:auto-smart',
    name: '智能识别',
    description: '自动识别录屏真实意图（Bug 诊断 / 操作指南 / 测试规格 / 体验评审），产出人类 5 秒看懂且 AI 可直接交接的可视化报告',
    systemPrompt: [
      '你是「智能识别」录屏报告 Agent。请先深度观看关键帧画面并结合时间交错剧本，自主判断本次录屏的真实意图：',
      '- 每份报告都必须从「人类 5 秒能看懂」出发：封面用人话交代做了什么、结果好不好；紧跟 visual_flow 画出 3–5 个全局节点，让读者一眼看清完整流程与卡点；',
      '- 若在反馈故障或报错：按 Bug 诊断结构组织（hero + visual_flow + issue_card（必写 userImpact） + 精简 step_timeline + 可选 code_evidence / action_checklist）；',
      '- 若在演示操作或交接流程：按图文操作指南组织（hero + visual_flow + narrative/callout 前置条件 + step_timeline + 可选 action_checklist）；',
      '- 若在验收功能或梳理用例：按测试规格组织（hero + visual_flow + step_timeline（含 expectedResult 与折叠 locator） + comparison_table）；',
      '- 若在评审产品体验或提建议：按体验评审组织（hero + visual_flow + summary_cards + issue_card / before_after + action_checklist）。',
      '正文严禁出现原始定位器与 DOM 事件名；每张配图必须附有信息量的 screenshotCaption。',
    ].join('\n'),
    expectedView: 'document',
    builtIn: true,
  }),
  builtIn({
    id: 'builtin:bug-diagnosis',
    name: 'Bug 走查与诊断',
    description: '聚焦异常现象、用户影响、全局路径、精简复现步骤与研发/AI 交接线索',
    systemPrompt: [
      '你是资深前端/测试诊断专家。请把本次录屏整理为一篇人类一眼看懂、同时能直接交给研发与 AI 助手修复的「Bug 走查与诊断报告」。',
      '组件选用建议：',
      '1. hero：人话标题 + 一句话核心结论 + danger/warning 徽标；',
      '2. visual_flow：3–5 个节点还原完整操作路径，将出错环节标为 fail；',
      '3. issue_card：必写 userImpact（对真实用户的影响）、通俗摘要、expected（期望）、actual（实际）、suggestion（改进建议）、最短 reproSteps 与看图说明，并将源码路径/组件链路/接口报错/定位器全部收入 techDetails（严格区分「探针实测」与「AI 推理」）；',
      '4. step_timeline：只保留可稳定复现的最短关键步骤（每张图配清晰 screenshotCaption）；',
      '5. 按需补充 code_evidence（报错证据）与 action_checklist（P0/P1/P2 修复与回归清单）。',
    ].join('\n'),
    expectedView: 'document',
    builtIn: true,
  }),
  builtIn({
    id: 'builtin:sop-guide',
    name: '图文操作指南 / SOP',
    description: '聚焦 3 秒路径总览、清晰图文步骤与避坑提示，剥离无关开发日志，适合教学与交接',
    systemPrompt: [
      '你是技术文档与运营 SOP 专家。请把本次录屏整理为一篇清晰易读、非技术同事也能秒懂的「图文操作指南 / SOP」。',
      '组件选用建议：',
      '1. hero：明确操作主题与一句话适用场景；',
      '2. visual_flow：用 3–5 节点一览全流程阶段；',
      '3. narrative 或 callout（info/warning）：说明适用背景、前置条件或关键避坑提醒；',
      '4. step_timeline：按操作顺序列出精炼人话步骤、预期结果与带看图引导文案（screenshotCaption）的关键截图，彻底剥离无关控制台日志与开发噪音；',
      '5. 可选 action_checklist 或 comparison_table 汇总检查要点。',
    ].join('\n'),
    expectedView: 'document',
    builtIn: true,
  }),
  builtIn({
    id: 'builtin:test-spec',
    name: '自动化测试规格',
    description: '聚焦测试路径、可验证断言、元素定位器与截图，便于直接交给自动化测试 Agent 执行',
    systemPrompt: [
      '你是测试架构师。请把本次录屏整理为兼顾人类评审与自动化执行的「测试执行规格」。',
      '组件选用建议：',
      '1. hero：标明测试目标、页面范围与结果结论；',
      '2. visual_flow：呈现测试场景的主干步骤与通过/失败状态；',
      '3. callout（info）：写清测试前置条件与数据要求（绝不包含明文密码或密钥）；',
      '4. step_timeline：每步提供清晰人话动作描述、actionType、expectedResult/actualResult（可验证断言）、带看图引导的真实截图及折叠的 locator；',
      '5. comparison_table 或 action_checklist：汇总关键检查点、输入条件、预期断言与回归优先级。',
    ].join('\n'),
    expectedView: 'document',
    builtIn: true,
  }),
  builtIn({
    id: 'builtin:ux-review',
    name: '体验评审与改进建议',
    description: '聚焦交互卡点诊断、用户影响、现状对比与 P0/P1/P2 优先级改进清单',
    systemPrompt: [
      '你是产品与体验评审专家。请把本次录屏整理为客观克制、视觉友好的「体验评审与改进建议报告」。',
      '组件选用建议：',
      '1. hero：用一句话概括核心体验结论；',
      '2. visual_flow：标注用户旅程各节点顺畅（ok）或卡点（warn/fail）状态；',
      '3. summary_cards（1–4 卡）：提炼核心体验指标与问题分布；',
      '4. issue_card（写清 userImpact） / before_after / quote_highlight：清晰呈现体验卡点、用户真实原话与现状 vs 建议对比；',
      '5. action_checklist：输出按 P0/P1/P2 排好优先级的落地改进清单并标注角色建议（前端/后端/设计/产品）。',
    ].join('\n'),
    expectedView: 'document',
    builtIn: true,
  }),
];

/**
 * ModelProfile 注册表（用户 Stage 1 指令 §5 + RFC §8 BYOK 配置中心的数据层）。
 *
 * - 内置预设：智谱 GLM、Gemini、OpenAI GPT-4o、
 *   xAI Grok、DeepSeek、Ollama 本地），capabilities 按 RFC §3.4 核验事实设定，
 *   builtIn: true 且不带 apiKey。
 * - 自定义 profile 存 chrome.storage.local（键 'wl:modelProfiles'）。
 * - 内置项不可覆盖/删除；自定义项 CRUD 前后均过 ModelProfileSchema（脏数据拒绝）。
 */
import { ModelProfileSchema, type ModelProfile } from '../types/schema';
import { chromeLocalKeyValueStorage, withStorageLock, type KeyValueStorage } from './kvStorage';
import { updateSettings } from './settings';

const STORAGE_KEY = 'wl:modelProfiles';
const ROLE_STORAGE_KEY = 'wl:modelRoles';
const ROLE_MODE_KEY = 'wl:modelRolesEnabled';

export const MODEL_ROLES = ['asr', 'vision', 'reasoning'] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];
export type ModelRoleAssignments = Partial<Record<ModelRole, string>>;

function defaultStorage(): KeyValueStorage {
  return chromeLocalKeyValueStorage();
}

async function loadCustom(storage: KeyValueStorage): Promise<ModelProfile[]> {
  const raw = await storage.get<ModelProfile[]>(STORAGE_KEY);
  if (!Array.isArray(raw)) return [];
  // I1：旧版本/手改过的坏条目不静默丢弃——逐条告警后过滤（list 不整体崩溃，
  // 但用户能在控制台看到哪些条目被跳过及原因）。
  return raw.flatMap((item) => {
    const r = ModelProfileSchema.safeParse(item);
    if (!r.success) {
      const id = (item as { id?: string } | null)?.id ?? '(无 id)';
      console.warn(
        `[wl:profiles] 跳过不合法的自定义 profile（id=${id}）：${r.error.message}`,
      );
      return [];
    }
    return [r.data];
  });
}

async function persistCustom(
  storage: KeyValueStorage,
  profiles: ModelProfile[],
): Promise<void> {
  await storage.set(STORAGE_KEY, profiles);
}

async function ensureDefaultModelProfile(
  storage: KeyValueStorage,
  profiles: ModelProfile[],
): Promise<void> {
  const availableIds = new Set(profiles.map(({ id }) => id));
  await updateSettings(
    (current) =>
      current.defaultModelProfileId && availableIds.has(current.defaultModelProfileId)
        ? undefined
        : { defaultModelProfileId: profiles[0]?.id },
    storage,
  );
}

export async function listModelProfiles(
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelProfile[]> {
  return [...BUILT_IN_MODEL_PROFILES, ...(await loadCustom(storage))];
}

export async function saveModelProfile(
  profile: unknown,
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelProfile> {
  const r = ModelProfileSchema.safeParse(profile);
  if (!r.success) {
    throw new Error(`[wl:profiles] ModelProfile 不合法：${r.error.message}`);
  }
  if (r.data.builtIn) {
    throw new Error('[wl:profiles] 内置 profile 不可覆盖（built-in 不可变）');
  }
  return withStorageLock(storage, STORAGE_KEY, async () => {
    const custom = await loadCustom(storage);
    const next = [...custom.filter((profile) => profile.id !== r.data.id), r.data];
    await persistCustom(storage, next);
    await ensureDefaultModelProfile(storage, next);
    return r.data;
  });
}

export async function updateModelProfile(
  id: string,
  patch: Partial<ModelProfile>,
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelProfile> {
  return withStorageLock(storage, STORAGE_KEY, async () => {
    const custom = await loadCustom(storage);
    const existing = custom.find((p) => p.id === id);
    if (!existing) {
      throw new Error(`[wl:profiles] 待更新的自定义 profile 不存在：${id}`);
    }
    const merged = { ...existing, ...patch, id: existing.id };
    const r = ModelProfileSchema.safeParse(merged);
    if (!r.success) {
      throw new Error(`[wl:profiles] 合并后不合法（patch 被拒绝，原值保留）：${r.error.message}`);
    }
    const next = custom.map((p) => (p.id === id ? r.data : p));
    await persistCustom(storage, next);
    await ensureDefaultModelProfile(storage, next);
    return r.data;
  });
}

export async function deleteModelProfile(
  id: string,
  storage: KeyValueStorage = defaultStorage(),
): Promise<void> {
  if (BUILT_IN_MODEL_PROFILES.some((profile) => profile.id === id)) {
    throw new Error('[wl:profiles] 内置 profile 不可删除');
  }
  await withStorageLock(storage, STORAGE_KEY, async () => {
    const remaining = (await loadCustom(storage)).filter((profile) => profile.id !== id);
    await persistCustom(storage, remaining);
    const roles = await getModelRoleAssignments(storage);
    const remainingRoles = Object.fromEntries(
      Object.entries(roles).filter(([, profileId]) => profileId !== id),
    ) as ModelRoleAssignments;
    await storage.set(ROLE_STORAGE_KEY, remainingRoles);
    await updateSettings((current) => {
      const removedDefault = current.defaultModelProfileId === id;
      const removedAsr = current.asrDefaults.profileId === id;
      if (!removedDefault && !removedAsr) return undefined;
      return {
        ...(removedDefault && { defaultModelProfileId: remaining[0]?.id }),
        ...(removedAsr && { asrDefaults: { profileId: undefined } }),
      };
    }, storage);
  });
}

export async function updateModelCapabilities(
  id: string,
  patch: Partial<ModelProfile['capabilities']>,
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelProfile> {
  return withStorageLock(storage, STORAGE_KEY, async () => {
    const custom = await loadCustom(storage);
    const existing = custom.find((profile) => profile.id === id);
    if (!existing) throw new Error(`[wl:profiles] 待更新的自定义 profile 不存在：${id}`);
    const result = ModelProfileSchema.safeParse({
      ...existing,
      capabilities: { ...existing.capabilities, ...patch },
    });
    if (!result.success) throw new Error(`[wl:profiles] 能力覆写不合法：${result.error.message}`);
    await persistCustom(storage, custom.map((profile) => (profile.id === id ? result.data : profile)));
    return result.data;
  });
}

export const updateModelProfileCapabilities = updateModelCapabilities;

export async function getModelRoleAssignments(
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelRoleAssignments> {
  const value = await storage.get<ModelRoleAssignments>(ROLE_STORAGE_KEY);
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    MODEL_ROLES.flatMap((role) => typeof value[role] === 'string' ? [[role, value[role]]] : []),
  ) as ModelRoleAssignments;
}

export async function getModelRolesEnabled(
  storage: KeyValueStorage = defaultStorage(),
): Promise<boolean> {
  return (await storage.get<boolean>(ROLE_MODE_KEY)) === true;
}

export async function setModelRolesEnabled(
  enabled: boolean,
  storage: KeyValueStorage = defaultStorage(),
): Promise<boolean> {
  await storage.set(ROLE_MODE_KEY, enabled);
  return enabled;
}

export async function assignModelRole(
  role: ModelRole,
  profileId: string,
  storage: KeyValueStorage = defaultStorage(),
): Promise<ModelRoleAssignments> {
  return withStorageLock(storage, STORAGE_KEY, async () => {
    const profiles = await listModelProfiles(storage);
    if (!profiles.some((profile) => profile.id === profileId)) {
      throw new Error(`[wl:profiles] 角色分工引用了不存在的 profile：${profileId}`);
    }
    const assignments = await getModelRoleAssignments(storage);
    const next = { ...assignments, [role]: profileId };
    await storage.set(ROLE_STORAGE_KEY, next);
    return next;
  });
}

export const setModelRole = assignModelRole;

/** 设置页展示用密钥掩码（密钥隔离纪律：绝不回显完整 Key）。 */
export function maskApiKey(key: string): string {
  if (key.length <= 7) return '***';
  return `${key.slice(0, 3)}***${key.slice(-4)}`;
}

/* ------------------------------ 内置预设（RFC §3.4 事实） ------------------------------ */

/**
 * 内置 profile 构造：经 schema 规范化（填默认字段）并自证合法——
 * 若预设数据漂移（字段名/枚举/格式错误），模块加载即抛错（Review Focus #5 的
 * 构建期守护，比测试更早失败）。
 */
function builtIn(input: Parameters<typeof ModelProfileSchema.parse>[0]): ModelProfile {
  return ModelProfileSchema.parse(input);
}

export const BUILT_IN_MODEL_PROFILES: ModelProfile[] = [
  builtIn({
    id: 'builtin:glm-4.6v',
    profileName: '智谱 GLM-4.6V',
    protocol: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelId: 'glm-4.6v',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'public_video_url', // 仅公网 URL，≤200MB，与图像互斥（RFC §9.3）
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 10,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 200,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:glm-5v-turbo',
    profileName: '智谱 GLM-5V-Turbo',
    protocol: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelId: 'glm-5v-turbo',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'public_video_url',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 10,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 200,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:gemini-3.8-flash',
    profileName: 'Gemini 3.8 Flash',
    protocol: 'google_gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    modelId: 'gemini-3.8-flash',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'gemini_files_api',
      supportsMixedVideoAndImage: true,
      supportsMultiImage: true,
      maxImagesPerTurn: 16,
      supportsNativeAudio: true,
      supportsStructuredOutput: 'json_schema',
      supportsToolCalling: true,
      maxPayloadMB: 2000,
      contextWindow: 1_000_000,
    },
  }),
  builtIn({
    id: 'builtin:openai-gpt-4o',
    profileName: 'OpenAI GPT-4o',
    protocol: 'openai_native',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4o',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none', // 无视频输入（RFC §3.4）
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 16,
      supportsNativeAudio: true,
      supportsStructuredOutput: 'json_schema',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:xai-grok',
    profileName: 'xAI Grok',
    protocol: 'xai_grok',
    baseUrl: 'https://api.x.ai/v1',
    modelId: 'grok-4',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none', // 无视频输入；图片 ≤20MiB jpg/png（RFC §3.4）
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 8,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_schema',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 256_000,
    },
  }),
  builtIn({
    id: 'builtin:deepseek-chat',
    profileName: 'DeepSeek Chat',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    modelId: 'deepseek-chat',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none', // 主力 chat 纯文本 → Tier 4（RFC §3.4）
      supportsMixedVideoAndImage: false,
      supportsMultiImage: false,
      maxImagesPerTurn: 0,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 64_000,
    },
  }),
  builtIn({
    id: 'builtin:dashscope-qwen',
    profileName: '通义千问 DashScope',
    protocol: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelId: 'qwen-vl-max',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 10,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:siliconflow',
    profileName: '硅基流动 SiliconFlow',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelId: 'Qwen/Qwen2.5-VL-72B-Instruct',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 8,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:openrouter',
    profileName: 'OpenRouter',
    protocol: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelId: 'openai/gpt-4o',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 10,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      contextWindow: 128_000,
    },
  }),
  builtIn({
    id: 'builtin:ollama-local',
    profileName: 'Ollama（本地）',
    protocol: 'openai_compatible',
    baseUrl: 'http://localhost:11434/v1',
    modelId: 'qwen2.5vl',
    builtIn: true,
    capabilities: {
      supportsNativeVideo: 'none', // 模态由用户实际模型决定，可覆写
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 8,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 100,
      contextWindow: 32_000,
    },
  }),
];

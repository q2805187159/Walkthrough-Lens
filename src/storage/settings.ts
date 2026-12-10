import { z } from 'zod';
import { ASR_PRESETS } from '../asr/presets';
import { chromeLocalKeyValueStorage, withStorageLock, type KeyValueStorage } from './kvStorage';

export const SETTINGS_STORAGE_KEY = 'wl:settings';
export const LEGACY_PRIVACY_STORAGE_KEY = 'wl:privacyRedactionEnabled';

const nonempty = z.string().trim().min(1);
const AgentRetrySettingsSchema = z.object({
  enabled: z.boolean().default(true),
  maxRetries: z.number().int().min(0).max(8).default(5),
  baseDelayMs: z.number().int().min(200).max(15_000).default(1_500),
  maxDelayMs: z.number().int().min(1_000).max(60_000).default(30_000),
  streamIdleTimeoutMs: z.number().int().min(15_000).max(180_000).default(60_000),
});
const AgentContextSettingsSchema = z.object({
  autoCompactEnabled: z.boolean().default(true),
  autoCompactThresholdRatio: z.number().min(0.5).max(0.95).default(0.78),
  keepRecentTokens: z.number().int().min(2_000).max(64_000).default(12_000),
  pruneOldToolOutputs: z.boolean().default(true),
  keepImageTurns: z.number().int().min(0).max(5).default(1),
  maxAgentTurns: z.number().int().min(6).max(40).default(20),
});
const AsrSettingsSchema = z.object({
  mode: z.enum(['cloud', 'reuse_profile', 'local_whisper']).default('local_whisper'),
  preset: z.enum(['openai', 'groq', 'siliconflow', 'dashscope', 'zhipu', 'gemini', 'custom']).default('openai'),
  baseUrl: z.url().default(ASR_PRESETS.openai.baseUrl),
  modelId: nonempty.default(ASR_PRESETS.openai.modelId),
  apiKey: z.string().optional(),
  profileId: nonempty.optional(),
  reuseModelId: nonempty.optional(),
});
const SettingsSchema = z.object({
  defaultModelProfileId: nonempty.optional(),
  defaultOutputTemplateId: nonempty.default('builtin:auto-smart'),
  preferredMicDeviceId: nonempty.optional(),
  countdownEnabled: z.boolean().default(true),
  liveCaptionEnabled: z.boolean().default(true),
  autoOpenSidePanelOnFinish: z.boolean().default(true),
  autoProcessOnFinish: z.enum(['auto', 'prompt_first']).default('prompt_first'),
  privacyRedactionEnabled: z.boolean().default(true),
  retentionDays: z.number().int().positive().default(7),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  localRepoRootPath: nonempty.optional(),
  asrDefaults: AsrSettingsSchema.prefault({}),
  agentRetry: AgentRetrySettingsSchema.prefault({}),
  contextConfig: AgentContextSettingsSchema.prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
type SettingsPatch = Partial<Omit<Settings, 'asrDefaults' | 'agentRetry' | 'contextConfig'>> & {
  asrDefaults?: Partial<Settings['asrDefaults']>;
  agentRetry?: Partial<Settings['agentRetry']>;
  contextConfig?: Partial<Settings['contextConfig']>;
};

// Preserve the valid fields of a partial or older settings record.
function validFields(shape: z.ZodRawShape, raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(shape).flatMap(([key, schema]) => {
      if (!(key in record)) return [];
      const result = (schema as z.ZodType).safeParse(record[key]);
      return result.success ? [[key, result.data]] : [];
    }),
  );
}

export function parseSettings(raw: unknown, legacyPrivacy?: unknown): Settings {
  const rawRecord = z.record(z.string(), z.unknown()).safeParse(raw);
  const record = rawRecord.success ? rawRecord.data : {};
  const fields = validFields(SettingsSchema.omit({ asrDefaults: true, agentRetry: true, contextConfig: true }).shape, record);
  const asrFields = validFields(AsrSettingsSchema.shape, record.asrDefaults);
  const retryFields = validFields(AgentRetrySettingsSchema.shape, record.agentRetry);
  const contextFields = validFields(AgentContextSettingsSchema.shape, record.contextConfig);
  const preset = AsrSettingsSchema.shape.preset.parse(asrFields.preset);
  const endpoint = preset === 'custom' ? ASR_PRESETS.openai : ASR_PRESETS[preset];
  return SettingsSchema.parse({
    privacyRedactionEnabled:
      fields.privacyRedactionEnabled ?? (typeof legacyPrivacy === 'boolean' ? legacyPrivacy : undefined),
    ...fields,
    asrDefaults: { baseUrl: endpoint.baseUrl, modelId: endpoint.modelId, ...asrFields },
    agentRetry: retryFields,
    contextConfig: contextFields,
  });
}

export async function getSettings(storage: KeyValueStorage = chromeLocalKeyValueStorage()): Promise<Settings> {
  const [raw, legacyPrivacy] = await Promise.all([
    storage.get<unknown>(SETTINGS_STORAGE_KEY),
    storage.get<unknown>(LEGACY_PRIVACY_STORAGE_KEY),
  ]);
  return parseSettings(raw, legacyPrivacy);
}

export async function updateSettings(
  patch: SettingsPatch | ((current: Settings) => SettingsPatch | undefined),
  storage: KeyValueStorage = chromeLocalKeyValueStorage(),
): Promise<Settings> {
  return withStorageLock(storage, SETTINGS_STORAGE_KEY, async () => {
    const current = await getSettings(storage);
    const changes = typeof patch === 'function' ? patch(current) : patch;
    if (!changes) return current;
    const next = SettingsSchema.parse({
      ...current,
      ...changes,
      asrDefaults: { ...current.asrDefaults, ...changes.asrDefaults },
      agentRetry: { ...current.agentRetry, ...changes.agentRetry },
      contextConfig: { ...current.contextConfig, ...changes.contextConfig },
    });
    await storage.set(SETTINGS_STORAGE_KEY, next);
    return next;
  });
}

export function selectModelProfileId(
  profiles: ReadonlyArray<{ id: string; builtIn: boolean }>,
  defaultId?: string,
  currentChoice?: string,
): string {
  const saved = profiles.filter(({ builtIn }) => !builtIn);
  if (currentChoice && saved.some(({ id }) => id === currentChoice)) return currentChoice;
  if (defaultId && saved.some(({ id }) => id === defaultId)) return defaultId;
  return saved[0]?.id ?? '';
}

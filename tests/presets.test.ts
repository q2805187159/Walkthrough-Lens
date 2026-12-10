import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN_OUTPUT_TEMPLATES, deleteOutputTemplate, listOutputTemplates, saveOutputTemplate } from '../src/ai/outputTemplates';
import {
  BUILT_IN_MODEL_PROFILES,
  deleteModelProfile,
  listModelProfiles,
  maskApiKey,
  saveModelProfile,
  updateModelProfile,
  getModelRolesEnabled,
  setModelRolesEnabled,
  assignModelRole,
  getModelRoleAssignments,
} from '../src/storage/modelProfiles';
import { ModelProfileSchema, OutputTemplatePresetSchema } from '../src/types/schema';
import { getSettings, updateSettings } from '../src/storage/settings';
import type { KeyValueStorage } from '../src/storage/kvStorage';

/** 内存版 KeyValueStorage（Review Focus #1 的坏数据/持久化语义用）。 */
class MemoryStorage implements KeyValueStorage {
  store = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }
  async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.store.delete(key);
  }
}

const validUuid = '0190a5e6-0000-7000-8000-000000000001';

function makeProfile(overrides: Record<string, unknown> = {}) {
  return {
    id: validUuid,
    profileName: '我的中转',
    protocol: 'openai_compatible',
    baseUrl: 'https://relay.example.com/v1',
    modelId: 'glm-4.6v',
    ...overrides,
  };
}

describe('内置预设数据合法性（Review Focus #5：数据漂移守护）', () => {
  it('每个内置 ModelProfile 通过自身 schema parse', () => {
    expect(BUILT_IN_MODEL_PROFILES.length).toBeGreaterThanOrEqual(7);
    for (const p of BUILT_IN_MODEL_PROFILES) {
      const r = ModelProfileSchema.safeParse(p);
      if (!r.success) throw new Error(`${p.profileName}: ${r.error.message}`);
      expect(r.data.builtIn).toBe(true);
      expect(r.data.apiKey).toBeUndefined(); // 内置预设不带密钥
    }
  });


  it('uses the current Gemini main-model preset for new connections', () => {
    expect(BUILT_IN_MODEL_PROFILES.find(({ id }) => id === 'builtin:gemini-3.8-flash')).toMatchObject({
      profileName: 'Gemini 3.8 Flash',
      modelId: 'gemini-3.8-flash',
      protocol: 'google_gemini',
    });
    expect(BUILT_IN_MODEL_PROFILES.find(({ id }) => id === 'builtin:gemini-2.5-pro')).toBeUndefined();
  });
  it('内置预设 baseUrl 全部为官方端点或留空', () => {
    const officialHosts = new Set([
      'open.bigmodel.cn',
      'generativelanguage.googleapis.com',
      'api.openai.com',
      'api.x.ai',
      'api.deepseek.com',
      'dashscope.aliyuncs.com',
      'api.siliconflow.cn',
      'openrouter.ai',
      'localhost',
    ]);
    for (const profile of BUILT_IN_MODEL_PROFILES) {
      if (!profile.baseUrl) continue; // 留空表示由用户自行填写端点
      const { hostname } = new URL(profile.baseUrl);
      expect(officialHosts.has(hostname), `${profile.id} 指向非官方端点：${hostname}`).toBe(true);
    }
  });

  it('每个内置 OutputTemplate 通过自身 schema parse', () => {
    expect(BUILT_IN_OUTPUT_TEMPLATES.length).toBeGreaterThanOrEqual(5);
    for (const t of BUILT_IN_OUTPUT_TEMPLATES) {
      const r = OutputTemplatePresetSchema.safeParse(t);
      if (!r.success) throw new Error(`${t.name}: ${r.error.message}`);
      expect(r.data.builtIn).toBe(true);
    }
  });

  it('包含 V2 全部 5 个内置 Skill 且以智能识别为默认首选', () => {
    expect(BUILT_IN_OUTPUT_TEMPLATES.map((t) => t.id)).toEqual([
      'builtin:auto-smart',
      'builtin:bug-diagnosis',
      'builtin:sop-guide',
      'builtin:test-spec',
      'builtin:ux-review',
    ]);
  });

  it('Gemini 预设标 gemini_files_api；GLM 预设标 public_video_url；DeepSeek 主力为文本', () => {
    const gemini = BUILT_IN_MODEL_PROFILES.find((p) => p.protocol === 'google_gemini');
    expect(gemini?.capabilities.supportsNativeVideo).toBe('gemini_files_api');
    const glm = BUILT_IN_MODEL_PROFILES.filter((p) => ['glm-4.6v', 'glm-5v-turbo'].includes(p.modelId));
    expect(glm.length).toBeGreaterThanOrEqual(2);
    for (const g of glm) expect(g.capabilities.supportsNativeVideo).toBe('public_video_url');
    const deepseek = BUILT_IN_MODEL_PROFILES.find((p) =>
      String(p.modelId).startsWith('deepseek'),
    );
    expect(deepseek?.capabilities.supportsNativeVideo).toBe('none');
  });

  it('includes DashScope, SiliconFlow, OpenRouter presets and enables tool calling on Ollama', () => {
    const dashscope = BUILT_IN_MODEL_PROFILES.find((p) => p.id === 'builtin:dashscope-qwen');
    expect(dashscope).toMatchObject({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      protocol: 'openai_compatible',
      capabilities: expect.objectContaining({ supportsMultiImage: true, supportsToolCalling: true }),
    });
    const siliconflow = BUILT_IN_MODEL_PROFILES.find((p) => p.id === 'builtin:siliconflow');
    expect(siliconflow).toMatchObject({
      baseUrl: 'https://api.siliconflow.cn/v1',
      protocol: 'openai_compatible',
      capabilities: expect.objectContaining({ supportsMultiImage: true, supportsToolCalling: true }),
    });
    const openrouter = BUILT_IN_MODEL_PROFILES.find((p) => p.id === 'builtin:openrouter');
    expect(openrouter).toMatchObject({
      baseUrl: 'https://openrouter.ai/api/v1',
      protocol: 'openai_compatible',
      capabilities: expect.objectContaining({ supportsMultiImage: true, supportsToolCalling: true }),
    });
    const ollama = BUILT_IN_MODEL_PROFILES.find((p) => p.id === 'builtin:ollama-local');
    expect(ollama?.capabilities.supportsToolCalling).toBe(true);
  });
});

describe('modelProfiles CRUD（内存 storage）', () => {
  it('sets the first custom model as default and repairs references on deletion', async () => {
    const kv = new MemoryStorage();
    const secondId = '0190a5e6-0000-7000-8000-000000000009';
    await saveModelProfile(makeProfile(), kv);
    await saveModelProfile(makeProfile({ id: secondId }), kv);
    expect((await getSettings(kv)).defaultModelProfileId).toBe(validUuid);
    await updateSettings({ asrDefaults: { profileId: validUuid } }, kv);
    await deleteModelProfile(validUuid, kv);
    expect((await getSettings(kv)).defaultModelProfileId).toBe(secondId);
    expect((await getSettings(kv)).asrDefaults.profileId).toBeUndefined();
    await deleteModelProfile(secondId, kv);
    expect((await getSettings(kv)).defaultModelProfileId).toBeUndefined();
  });

  it('preserves concurrently created models and assigns the first as default', async () => {
    const kv = new MemoryStorage();
    const secondId = '0190a5e6-0000-7000-8000-000000000009';
    await Promise.all([
      saveModelProfile(makeProfile(), kv),
      saveModelProfile(makeProfile({ id: secondId }), kv),
    ]);
    expect((await listModelProfiles(kv)).filter(({ builtIn }) => !builtIn).map(({ id }) => id))
      .toEqual([validUuid, secondId]);
    expect((await getSettings(kv)).defaultModelProfileId).toBe(validUuid);
  });

  it('repairs an obsolete default when the first usable connection is saved', async () => {
    const kv = new MemoryStorage();
    await updateSettings({ defaultModelProfileId: 'builtin:openai-gpt-4o' }, kv);
    await saveModelProfile(makeProfile(), kv);
    expect((await getSettings(kv)).defaultModelProfileId).toBe(validUuid);
  });

  it('chooses a default when upgrading an existing profile created before settings', async () => {
    const kv = new MemoryStorage();
    await kv.set('wl:modelProfiles', [makeProfile()]);
    await updateModelProfile(validUuid, { profileName: '已迁移模型' }, kv);
    expect((await getSettings(kv)).defaultModelProfileId).toBe(validUuid);
  });

  it('persists advanced role mode independently from role assignments', async () => {
    const kv = new MemoryStorage();
    expect(await getModelRolesEnabled(kv)).toBe(false);
    await setModelRolesEnabled(true, kv);
    expect(await getModelRolesEnabled(kv)).toBe(true);
  });
  it('save → list 出现且持久于同一 storage 实例', async () => {
    const kv = new MemoryStorage();
    const before = await listModelProfiles(kv);
    await saveModelProfile(makeProfile(), kv);
    const after = await listModelProfiles(kv);
    expect(after.length).toBe(before.length + 1);
    expect(after.find((p) => p.id === validUuid)?.profileName).toBe('我的中转');
    // 二次 list（读取路径走 storage）仍在
    const again = await listModelProfiles(kv);
    expect(again.find((p) => p.id === validUuid)).toBeDefined();
  });

  it('坏 profile（protocol 非法）被拒绝，storage 不被污染', async () => {
    const kv = new MemoryStorage();
    await expect(saveModelProfile(makeProfile({ protocol: 'anthropic' } as never), kv)).rejects.toThrow();
    const after = await listModelProfiles(kv);
    expect(after.find((p) => p.id === validUuid)).toBeUndefined();
  });

  it('storage 中已存在坏条目时 list 跳过并告警（I1：不静默）', async () => {
    const kv = new MemoryStorage();
    // 直接向 storage 注入：一条合法 + 一条坏（模拟旧版本/手改数据）。
    await kv.set('wl:modelProfiles', [
      makeProfile({ id: '0190a5e6-0000-7000-8000-000000000009', profileName: '好条目' }),
      makeProfile({ id: 'bad-1', protocol: 'anthropic' }),
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const list = await listModelProfiles(kv);
      expect(list.find((p) => p.profileName === '好条目')).toBeDefined();
      expect(list.find((p) => (p as unknown as { id: string }).id === 'bad-1')).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/跳过不合法.*bad-1/);
    } finally {
      warn.mockRestore();
    }
  });

  it('内置 profile 不可被覆盖保存（reject）', async () => {
    const kv = new MemoryStorage();
    const builtin = BUILT_IN_MODEL_PROFILES[0]!;
    await expect(
      saveModelProfile({ ...builtin, profileName: '篡改' } as never, kv),
    ).rejects.toThrow(/built-in|内置/i);
  });

  it('update 合并 patch 后整体仍需过 schema', async () => {
    const kv = new MemoryStorage();
    await saveModelProfile(makeProfile(), kv);
    await updateModelProfile(validUuid, { modelId: 'glm-5v-turbo' }, kv);
    const updated = (await listModelProfiles(kv)).find((p) => p.id === validUuid);
    expect(updated?.modelId).toBe('glm-5v-turbo');
    // patch 后非法字段 → 整体拒绝且原值不变
    await expect(
      updateModelProfile(validUuid, { baseUrl: 'not-a-url' } as never, kv),
    ).rejects.toThrow();
    const kept = (await listModelProfiles(kv)).find((p) => p.id === validUuid);
    expect(kept?.baseUrl).toBe('https://relay.example.com/v1');
  });

  it('delete 移除自定义；内置 profile 拒绝删除', async () => {
    const kv = new MemoryStorage();
    await saveModelProfile(makeProfile(), kv);
    await deleteModelProfile(validUuid, kv);
    expect((await listModelProfiles(kv)).find((p) => p.id === validUuid)).toBeUndefined();
    const builtin = BUILT_IN_MODEL_PROFILES[0]!;
    await expect(deleteModelProfile(builtin.id, kv)).rejects.toThrow(/built-in|内置/i);
  });

  it('deleting a profile removes stale advanced role assignments', async () => {
    const kv = new MemoryStorage();
    await saveModelProfile(makeProfile(), kv);
    await assignModelRole('vision', validUuid, kv);
    await deleteModelProfile(validUuid, kv);
    expect(await getModelRoleAssignments(kv)).toEqual({});
  });
});

describe('outputTemplates CRUD', () => {
  const tpl = {
    id: 'custom:my-sop',
    name: '我的SOP',
    systemPrompt: '按 SOP 教程结构整理',
    expectedView: 'document',
    builtIn: false,
  };

  it('save → list；delete 移除；内置删除被拒', async () => {
    const kv = new MemoryStorage();
    await saveOutputTemplate(tpl as never, kv);
    expect((await listOutputTemplates(kv)).find((t) => t.id === tpl.id)).toBeDefined();
    await deleteOutputTemplate(tpl.id, kv);
    expect((await listOutputTemplates(kv)).find((t) => t.id === tpl.id)).toBeUndefined();
    const builtin = BUILT_IN_OUTPUT_TEMPLATES[0]!;
    await expect(deleteOutputTemplate(builtin.id, kv)).rejects.toThrow(/built-in|内置/i);
  });

  it('坏模板（expectedView 非法）被拒绝', async () => {
    const kv = new MemoryStorage();
    await expect(
      saveOutputTemplate({ ...tpl, expectedView: 'canvas' } as never, kv),
    ).rejects.toThrow();
  });
});

describe('maskApiKey', () => {
  it('空/短密钥全掩码；长密钥保留头 3 尾 4', () => {
    expect(maskApiKey('')).toBe('***');
    expect(maskApiKey('abc')).toBe('***');
    expect(maskApiKey('abcd')).toBe('***');
    expect(maskApiKey('abcde1234')).toBe('abc***1234');
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-***cdef');
  });
});

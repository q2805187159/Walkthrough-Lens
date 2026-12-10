import { describe, expect, it } from 'vitest';
import { BUILT_IN_OUTPUT_TEMPLATES, deleteOutputTemplate, resolveOutputTemplate, saveOutputTemplate } from '../src/ai/outputTemplates';
import type { KeyValueStorage } from '../src/storage/kvStorage';
import { getSettings, updateSettings } from '../src/storage/settings';
import { WalkthroughSessionSchema } from '../src/types/schema';

const template = { id: 'example-custom-template', name: 'Custom', description: '', expectedView: 'document', systemPrompt: 'original instruction', builtIn: false } as const;

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
}

describe('session template retention', () => {
  it('falls back only when the requested template is missing and has no session snapshot', () => {
    expect(resolveOutputTemplate(BUILT_IN_OUTPUT_TEMPLATES, template.id, template)).toEqual(template);
    expect(resolveOutputTemplate(BUILT_IN_OUTPUT_TEMPLATES, template.id)?.id).toBe('builtin:auto-smart');
    expect(resolveOutputTemplate([...BUILT_IN_OUTPUT_TEMPLATES, { ...template, systemPrompt: 'changed' }], template.id, template)?.systemPrompt).toBe('original instruction');
    expect(resolveOutputTemplate(BUILT_IN_OUTPUT_TEMPLATES, 'builtin:sop-guide', template)?.id).toBe('builtin:sop-guide');
  });

  it('preserves the optional snapshot when parsing session data', () => {
    expect(WalkthroughSessionSchema.parse({
      id: crypto.randomUUID(), mode: 'screen', outputTemplateId: template.id,
      outputTemplateSnapshot: template, startedAt: 1, status: 'ready',
      pageContext: { url: 'https://example.test', viewport: { width: 800, height: 600 } },
    }).outputTemplateSnapshot).toEqual(template);
  });

  it('repairs the saved default after deleting a template', async () => {
    const storage = memoryStorage();
    await saveOutputTemplate(template, storage);
    await updateSettings({ defaultOutputTemplateId: template.id }, storage);
    await deleteOutputTemplate(template.id, storage);
    expect((await getSettings(storage)).defaultOutputTemplateId).toBe('builtin:auto-smart');
  });
});

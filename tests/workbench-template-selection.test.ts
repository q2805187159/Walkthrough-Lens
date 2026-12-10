import { describe, expect, it } from 'vitest';
import { workbenchTemplateSelection } from '../entrypoints/sidepanel/hooks/useWorkbenchModel';
import type { OutputTemplatePreset } from '../src/types/schema';

const factory = (id: string, name: string): OutputTemplatePreset => ({
  id, name, description: '', systemPrompt: 'Summarize', expectedView: 'document', builtIn: id.startsWith('builtin:'),
});
const fallback = factory('builtin:auto-smart', '智能识别');
const custom = factory('custom:mine', 'Recorded instructions');
const last = factory('builtin:test-spec', 'Test cases');

describe('workbench recording template selection', () => {
  it('keeps using the snapshot when the recorded template was edited or deleted', () => {
    const choice = workbenchTemplateSelection([fallback, last], last.id, undefined, { id: custom.id, snapshot: custom });
    expect(choice.selectedId).toBe(custom.id);
    expect(choice.options).toContainEqual(custom);
    expect(workbenchTemplateSelection([fallback, factory(custom.id, 'New instructions')], fallback.id, undefined, { id: custom.id, snapshot: custom }).options).toContainEqual(custom);
  });

  it('gives an explicit session choice priority and falls back after old templates disappear', () => {
    expect(workbenchTemplateSelection([fallback, last], fallback.id, last.id, { id: custom.id, snapshot: custom }).selectedId).toBe(last.id);
    expect(workbenchTemplateSelection([fallback, last], last.id, undefined, { id: custom.id }).selectedId).toBe(last.id);
  });
});

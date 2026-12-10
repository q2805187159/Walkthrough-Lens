import { describe, expect, it } from 'vitest';
import { exportOutputTemplate, importOutputTemplate } from '../src/export/templates';
import type { OutputTemplatePreset } from '../src/types/schema';

const template: OutputTemplatePreset = {
  id: 'custom:00000000-0000-4000-8000-000000000001',
  name: 'Release notes',
  description: 'Summarize a walkthrough for release notes',
  systemPrompt: 'Write concise release notes from the recording.',
  expectedView: 'document',
  builtIn: false,
};

describe('output template portability', () => {
  it('round trips a validated custom template as readable JSON', () => {
    const exported = exportOutputTemplate(template);

    expect(JSON.parse(exported)).toMatchObject({
      name: 'Release notes',
      expectedView: 'document',
    });
    expect(importOutputTemplate(exported)).toEqual(template);
  });

  it.each([
    '{',
    JSON.stringify({ ...template, builtIn: true }),
    JSON.stringify({ ...template, name: '' }),
  ])('rejects invalid or built-in template imports %s', (input) =>
    expect(() => importOutputTemplate(input)).toThrow(),
  );

  it('does not export built-in templates', () => {
    expect(() => exportOutputTemplate({ ...template, builtIn: true })).toThrow();
  });
});

import { OutputTemplatePresetSchema, type OutputTemplatePreset } from '../types/schema';

export function exportOutputTemplate(template: OutputTemplatePreset): string {
  const parsed = OutputTemplatePresetSchema.parse(template);
  if (parsed.builtIn || parsed.id.startsWith('builtin:')) {
    throw new Error('内置模板不可导出为可编辑副本');
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

export function importOutputTemplate(json: string): OutputTemplatePreset {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('模板文件不是有效 JSON');
  }
  const parsed = OutputTemplatePresetSchema.parse(value);
  if (parsed.builtIn || parsed.id.startsWith('builtin:')) {
    throw new Error('不能导入或覆盖内置模板');
  }
  return parsed;
}

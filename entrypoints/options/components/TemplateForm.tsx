import type { OutputTemplatePreset } from '../../../src/types/schema';

interface TemplateFormProps {
  template: OutputTemplatePreset;
  onChange(template: OutputTemplatePreset): void;
  onSubmit(): void;
  onCancel(): void;
}

const field = 'mt-1 min-h-11 w-full rounded-lg border px-3';

export function TemplateForm({ template, onChange, onSubmit, onCancel }: TemplateFormProps) {
  return (
    <form
      className="grid gap-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label className="text-sm">
        Skill 名称
        <input
          className={field}
          required
          maxLength={80}
          placeholder="例如：交付复盘 / 竞品拆解"
          value={template.name}
          onChange={(event) => onChange({ ...template, name: event.target.value })}
        />
      </label>
      <label className="text-sm">
        Skill 说明
        <input
          className={field}
          placeholder="一句话描述该角色的适用场景与输出重点"
          value={template.description}
          onChange={(event) => onChange({ ...template, description: event.target.value })}
        />
      </label>
      <label className="text-sm">
        系统提示词
        <textarea
          className={`${field} min-h-28 p-3`}
          required
          placeholder="描述角色目标、重点提取内容和偏好的报告组件结构…"
          value={template.systemPrompt}
          onChange={(event) =>
            onChange({ ...template, systemPrompt: event.target.value, expectedView: 'document' })
          }
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary min-h-11 px-4" type="submit">
          保存 Skill
        </button>
        <button className="btn btn-secondary min-h-11 px-4" type="button" onClick={onCancel}>
          关闭编辑
        </button>
      </div>
    </form>
  );
}

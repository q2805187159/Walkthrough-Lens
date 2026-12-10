import { useEffect, useState } from 'react';
import {
  DEFAULT_OUTPUT_TEMPLATE_ID,
  deleteOutputTemplate,
  listOutputTemplates,
  saveOutputTemplate,
} from '../../../src/ai/outputTemplates';
import { exportOutputTemplate, importOutputTemplate } from '../../../src/export/templates';
import { getSettings, updateSettings } from '../../../src/storage/settings';
import type { OutputTemplatePreset } from '../../../src/types/schema';
import { TemplateForm } from './TemplateForm';

const emptyTemplate = (): OutputTemplatePreset => ({
  id: crypto.randomUUID(),
  name: '',
  description: '',
  systemPrompt: '',
  expectedView: 'document',
  builtIn: false,
});

export function TemplateLibraryTab() {
  const [templates, setTemplates] = useState<OutputTemplatePreset[]>([]);
  const [defaultTemplateId, setDefaultTemplateId] = useState<string>(DEFAULT_OUTPUT_TEMPLATE_ID);
  const [selected, setSelected] = useState<OutputTemplatePreset>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function refresh() {
    const [items, settings] = await Promise.all([
      listOutputTemplates(),
      getSettings().catch(() => undefined),
    ]);
    setTemplates(items);
    if (settings?.defaultOutputTemplateId) {
      setDefaultTemplateId(settings.defaultOutputTemplateId);
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.all([listOutputTemplates(), getSettings().catch(() => undefined)])
      .then(([items, settings]) => {
        if (!active) return;
        setTemplates(items);
        if (settings?.defaultOutputTemplateId) {
          setDefaultTemplateId(settings.defaultOutputTemplateId);
        }
      })
      .catch(() => {
        if (active) setError('无法读取预设 Skill 角色库');
      });
    return () => {
      active = false;
    };
  }, []);

  function edit(template: OutputTemplatePreset) {
    setSelected(template);
    setConfirmDeleteId(undefined);
    setError('');
    setStatus('');
  }

  async function setAsDefault(template: OutputTemplatePreset) {
    setError('');
    setStatus('');
    try {
      const saved = await updateSettings({ defaultOutputTemplateId: template.id });
      setDefaultTemplateId(saved.defaultOutputTemplateId);
      setStatus(`已将「${template.name}」设为默认 Skill`);
    } catch {
      setError('无法更新默认 Skill');
    }
  }

  async function save() {
    if (!selected) return;
    setError('');
    setStatus('');
    try {
      const saved = await saveOutputTemplate({
        ...selected,
        name: selected.name.trim(),
        systemPrompt: selected.systemPrompt.trim(),
        expectedView: 'document',
      });
      setSelected(saved);
      await refresh();
      setStatus('Skill 已保存');
    } catch {
      setError('请填写 Skill 名称和系统提示词，再保存。');
    }
  }

  async function remove(template: OutputTemplatePreset) {
    try {
      await deleteOutputTemplate(template.id);
      if (defaultTemplateId === template.id) {
        const updated = await updateSettings({ defaultOutputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID });
        setDefaultTemplateId(updated.defaultOutputTemplateId);
      }
      if (selected?.id === template.id) setSelected(undefined);
      setConfirmDeleteId(undefined);
      await refresh();
      setStatus('Skill 已删除');
    } catch {
      setError('无法删除该 Skill');
    }
  }

  async function importFile(file?: File) {
    if (!file) return;
    setError('');
    try {
      const [imported, available] = await Promise.all([
        file.text().then(importOutputTemplate),
        listOutputTemplates(),
      ]);
      const collision = available.some(({ id }) => id === imported.id);
      const saved = await saveOutputTemplate(
        collision
          ? { ...imported, id: crypto.randomUUID(), name: `${imported.name.slice(0, 76)} 副本` }
          : imported,
      );
      await refresh();
      setSelected(saved);
      setStatus('Skill 已导入');
    } catch {
      setError('导入失败，请选择有效的自定义 Skill JSON。');
    }
  }

  function exportTemplate(template: OutputTemplatePreset) {
    const copy = template.builtIn ? { ...template, builtIn: false, id: crypto.randomUUID() } : template;
    const url = URL.createObjectURL(new Blob([exportOutputTemplate(copy)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${template.name.replace(/[\\/:*?"<>|]/g, '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="space-y-4 rounded-lg border bg-white p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">预设 Skill 角色库</h2>
          <p className="mt-1 text-sm text-neutral-600">
            管理 AI 整理录屏时使用的分析角色与报告结构偏好，可将任意角色设为默认。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="btn btn-secondary btn-inline cursor-pointer">
            导入 Skill
            <input
              className="sr-only"
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                void importFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            className="btn btn-primary btn-inline"
            onClick={() => edit(emptyTemplate())}
          >
            新建 Skill
          </button>
        </div>
      </header>
      <ul className="divide-y divide-neutral-200">
        {templates.map((template) => {
          const isDefault = template.id === defaultTemplateId;
          return (
            <li key={template.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span>{template.name}</span>
                    {isDefault && <span className="badge badge-brand">默认</span>}
                    {template.builtIn && <span className="badge badge-neutral">内置</span>}
                  </p>
                  {template.description && (
                    <p className="mt-0.5 text-sm text-neutral-600">{template.description}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm text-blue-800">
                  {!isDefault && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void setAsDefault(template)}
                    >
                      设为默认
                    </button>
                  )}
                  {!template.builtIn && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => edit(template)}>
                      编辑
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      edit({
                        ...template,
                        id: crypto.randomUUID(),
                        name: `${template.name.slice(0, 76)} 副本`,
                        builtIn: false,
                      })
                    }
                  >
                    复制
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => exportTemplate(template)}>
                    导出
                  </button>
                  {!template.builtIn &&
                    (confirmDeleteId === template.id ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void remove(template)}
                        >
                          确认删除？
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setConfirmDeleteId(undefined)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm text-red-800"
                        onClick={() => setConfirmDeleteId(template.id)}
                      >
                        删除
                      </button>
                    ))}
                </div>
              </div>
              {template.builtIn && (
                <details className="rounded border px-3 py-2 text-xs text-neutral-600">
                  <summary className="cursor-pointer font-medium">查看内置提示词（只读）</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs text-[var(--text-primary)]">
                    {template.systemPrompt}
                  </pre>
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {selected && (
        <TemplateForm
          template={selected}
          onChange={setSelected}
          onSubmit={() => void save()}
          onCancel={() => setSelected(undefined)}
        />
      )}
      {status && (
        <p role="status" className="text-sm text-neutral-700">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}

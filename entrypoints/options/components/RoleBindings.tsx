import { useEffect, useState } from 'react';
import { makeEnvelope } from '../../../src/shared/protocol';
import type { ModelProfileSummary } from '../../../src/shared/analysisProtocol';
import {
  getModelRoleAssignments,
  getModelRolesEnabled,
  setModelRolesEnabled,
  type ModelRole,
  type ModelRoleAssignments,
} from '../../../src/storage/modelProfiles';

const ROLES = [
  { id: 'asr', label: 'ASR' },
  { id: 'vision', label: '视觉拆解' },
  { id: 'reasoning', label: '推理整理' },
] as const;

export function RoleBindings({
  profiles,
  editingProfileId,
}: {
  profiles: ModelProfileSummary[];
  editingProfileId?: string;
}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [savingMode, setSavingMode] = useState(false);
  const [assignments, setAssignments] = useState<ModelRoleAssignments>({});
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    void Promise.all([getModelRolesEnabled(), getModelRoleAssignments()])
      .then(([value, roles]) => {
        if (!active) return;
        setEnabled(value);
        setAssignments(roles);
      })
      .catch(() => {
        if (active) setStatus('无法读取角色分工');
      });
    return () => {
      active = false;
    };
  }, []);

  async function bind(role: ModelRole, profileId: string) {
    try {
      const result = (await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'assign-model-role', { role, profileId }),
      )) as { profileId?: string } | undefined;
      if (result?.profileId !== profileId) throw new Error('未保存角色');
      setAssignments((previous) => ({ ...previous, [role]: profileId }));
      setStatus(`${role} 已指定`);
    } catch {
      setStatus('无法保存角色分工');
    }
  }

  return (
    <section className="space-y-3 rounded-lg border bg-white p-4 sm:p-5">
      <h2 className="font-semibold">高级角色分工</h2>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled ?? false}
          disabled={enabled === undefined || savingMode}
          onChange={(event) => {
            const next = event.target.checked;
            const previous = enabled;
            setEnabled(next);
            setSavingMode(true);
            setStatus('');
            void setModelRolesEnabled(next)
              .catch(() => {
                setEnabled(previous);
                setStatus('无法保存角色分工设置');
              })
              .finally(() => setSavingMode(false));
          }}
        />
        启用高级角色分工
      </label>
      {enabled && (
        <div className="grid gap-3 sm:grid-cols-3">
          {ROLES.map(({ id, label }) => (
            <label key={id} className="text-sm">
              {label} 连接
              <select
                disabled={profiles.length === 0}
                value={profiles.some((profile) => profile.id === assignments[id]) ? assignments[id] : ''}
                className="mt-1 min-h-11 w-full rounded-lg border px-2"
                onChange={(event) => void bind(id, event.target.value)}
              >
                <option value="" disabled>
                  {profiles.length > 0 ? '选择连接' : '请先保存连接'}
                </option>
                {profiles.map(({ id: profileId, profileName }) => (
                  <option key={profileId} value={profileId}>
                    {profileName}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {enabled && editingProfileId && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>将当前连接指定给</span>
          {ROLES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="min-h-10 rounded-lg border px-3 text-blue-800 hover:bg-blue-50"
              onClick={() => void bind(id, editingProfileId)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {status && (
        <p role="status" className="text-sm text-neutral-700">
          {status}
        </p>
      )}
    </section>
  );
}

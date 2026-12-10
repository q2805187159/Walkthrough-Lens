import type { HeaderRow } from './ModelProfileForm';

export function HeaderFields({ rows, onChange }: { rows: HeaderRow[]; onChange: (rows: HeaderRow[]) => void }) {
  function change(id: string, patch: Partial<Pick<HeaderRow, 'name' | 'value'>>) {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="text-sm font-medium">自定义 Headers</legend>
      {rows.map((row, index) => (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" key={row.id}>
          <label className="text-xs text-neutral-700">
            Header 名称
            <input
              aria-label={`Header 名称 ${index + 1}`}
              className="mt-1 min-h-11 w-full rounded-lg border px-3 text-base"
              value={row.name}
              onChange={(event) => change(row.id, { name: event.target.value })}
            />
          </label>
          <label className="text-xs text-neutral-700">
            Header 值
            <input
              aria-label={`Header 值 ${index + 1}`}
              type={
                /authorization|token|secret|password|api.?key|cookie|credential/i.test(row.name)
                  ? 'password'
                  : 'text'
              }
              autoComplete="off"
              className="mt-1 min-h-11 w-full rounded-lg border px-3 text-base"
              value={row.value}
              onChange={(event) => change(row.id, { value: event.target.value })}
            />
          </label>
          <button
            type="button"
            className="self-end rounded-lg px-3 py-2 text-sm text-red-800"
            aria-label={`删除 Header ${index + 1}`}
            onClick={() => onChange(rows.filter(({ id }) => id !== row.id))}
          >
            删除
          </button>
        </div>
      ))}
      <button
        type="button"
        className="w-fit rounded-lg border px-3 py-2 text-sm"
        onClick={() => onChange([...rows, { id: crypto.randomUUID(), name: '', value: '' }])}
      >
        添加 Header
      </button>
    </fieldset>
  );
}

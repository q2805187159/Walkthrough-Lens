import { useId, useState, type FormEvent } from 'react';
import { ModelThinkingDepthSchema, type ModelProfile, type ModelThinkingDepth } from '../../../src/types/schema';
import { modelThinkingParameters, savedThinkingDepth } from '../../../src/shared/modelThinking';
import { CapabilityFields } from './CapabilityFields';
import { HeaderFields } from './HeaderFields';
import './model-connections.css';

export type HeaderRow = { id: string; name: string; value: string };
export type ConnectionDraft = Pick<
  ModelProfile,
  'profileName' | 'protocol' | 'baseUrl' | 'modelId' | 'capabilities' | 'thinkingDepth'
> & {
  apiKey: string;
  headers: HeaderRow[];
  extraBody: string;
  timeoutSeconds: string;
};

export const PROTOCOL_LABELS = {
  openai_compatible: 'OpenAI-Compatible',
  openai_native: 'OpenAI',
  google_gemini: 'Gemini',
  xai_grok: 'xAI Grok',
} as const;

export function requestOverrides(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Extra Body 必须是 JSON 对象');
  }
  return Object.fromEntries(Object.entries(parsed));
}

const fieldClass = 'input mt-1';
const secondary = 'btn btn-secondary btn-inline';

interface ModelProfileFormProps {
  draft: ConnectionDraft;
  change<K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]): void;
  savedKey: boolean;
  originChanged?: boolean;
  models: string[];
  busy: boolean;
  checking: boolean;
  status: string;
  error: string;
  onSave(event: FormEvent<HTMLFormElement>): void;
  onCheck(kind: 'list' | 'probe'): void;
  onCancelCheck(): void;
}

export function ModelProfileForm({
  draft,
  change,
  savedKey,
  originChanged = false,
  models,
  busy,
  checking,
  status,
  error,
  onSave,
  onCheck,
  onCancelCheck,
}: ModelProfileFormProps) {
  const [showKey, setShowKey] = useState(false);
  const depthId = useId();
  let overrides: Record<string, unknown> | undefined;
  try {
    overrides = requestOverrides(draft.extraBody);
  } catch {
    /* Invalid optional JSON is surfaced to the user in the form. */
  }
  const depth = draft.thinkingDepth ?? savedThinkingDepth(overrides ?? {});
  const depthHint = draft.thinkingDepth === undefined && depth !== 'default'
    ? '此连接沿用已保存的思考设置。改选档位后会使用新设置。'
    : draft.modelId.trim() ? modelThinkingParameters(draft, depth).hint : undefined;

  return (
    <form className="space-y-4 rounded-lg border bg-white p-4 sm:p-5" onSubmit={onSave}>
      <h2 className="text-lg font-semibold">主模型连接</h2>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="text-sm">
          配置名称
          <input
            className={fieldClass}
            value={draft.profileName}
            required
            onChange={(event) => change('profileName', event.target.value)}
          />
        </label>
        <label className="text-sm">
          协议
          <select
            className={fieldClass}
            value={draft.protocol}
            onChange={(event) => change('protocol', event.target.value as ConnectionDraft['protocol'])}
          >
            {Object.entries(PROTOCOL_LABELS).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Base URL
          <input
            className={fieldClass}
            type="url"
            value={draft.baseUrl}
            required
            onChange={(event) => change('baseUrl', event.target.value)}
          />
        </label>
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">
            主模型 ID
            <input
              className={fieldClass}
              value={draft.modelId}
              required
              onChange={(event) => change('modelId', event.target.value)}
            />
          </label>
          <button type="button" className={secondary} aria-label="拉取模型列表" disabled={checking} onClick={() => onCheck('list')}>
            探测
          </button>
          {models.length > 0 && (
            <label className="w-full text-sm">
              选择模型
              <select
                className={fieldClass}
                value={models.includes(draft.modelId) ? draft.modelId : ''}
                onChange={(event) => change('modelId', event.target.value)}
              >
                <option value="" disabled>
                  从返回的模型列表选择
                </option>
                {models.map((model) => (
                  <option key={model}>{model}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
          <label className="min-w-40 flex-1 text-sm">
            API Key
            <input
              className={fieldClass}
              type={showKey ? 'text' : 'password'}
              autoComplete="new-password"
              value={draft.apiKey}
              onChange={(event) => change('apiKey', event.target.value)}
            />
          </label>
          <button type="button" className={secondary} aria-pressed={showKey} onClick={() => setShowKey(!showKey)}>
            {showKey ? '隐藏密钥' : '显示新输入密钥'}
          </button>
          {savedKey && <p className="w-full text-sm text-neutral-700">密钥已保存。留空可沿用。</p>}
          {originChanged && !draft.apiKey.trim() && (
            <p className="w-full text-xs text-[var(--warning-text)]">
              服务域名已变更，为保护密钥安全，原已保存密钥不会自动复用；如需鉴权请填写新密钥。
            </p>
          )}
        </div>
        <div className="sm:col-span-2">
          <CapabilityFields value={draft.capabilities} onChange={(value) => change('capabilities', value)} />
        </div>
        <div className="min-w-0 text-sm sm:col-span-2">
          <span id={depthId} className="field-label">思考深度</span>
          <div className="thinking-segments" role="radiogroup" aria-labelledby={depthId}
            aria-describedby={depthHint ? `${depthId}-hint` : undefined}>
            {ModelThinkingDepthSchema.options.map((value) => (
              <label className="thinking-segment" key={value}>
                <input type="radio" name="thinkingDepth" value={value} checked={depth === value}
                  onChange={(event) => change('thinkingDepth', event.currentTarget.value as ModelThinkingDepth)} />
                <span>{value.charAt(0).toUpperCase() + value.slice(1)}</span>
              </label>
            ))}
          </div>
          {depthHint && <p id={`${depthId}-hint`} className="mt-1 text-sm text-neutral-700">{depthHint}</p>}
        </div>
        <label className="text-sm">
          请求超时（秒）
          <input
            type="number"
            min={15}
            max={300}
            step="any"
            required
            className={fieldClass}
            value={draft.timeoutSeconds}
            onChange={(event) => change('timeoutSeconds', event.target.value)}
          />
        </label>
        <details className="rounded-lg border p-3 sm:col-span-2">
          <summary>高级请求选项</summary>
          <div className="mt-3 grid gap-3">
            <HeaderFields rows={draft.headers} onChange={(rows) => change('headers', rows)} />
            <label className="text-sm">
              可选 Extra Body JSON
              <textarea
                aria-label="Extra Body JSON"
                aria-invalid={!overrides}
                aria-describedby={!overrides ? 'extra-body-error' : undefined}
                className={`${fieldClass} min-h-20 font-mono`}
                value={draft.extraBody}
                onChange={(event) => change('extraBody', event.target.value)}
              />
            </label>
            {!overrides && (
              <p className="text-sm text-red-700" id="extra-body-error">
                请输入有效的 JSON 对象。
              </p>
            )}
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <button
            type="submit"
            className="btn btn-primary btn-inline px-4 font-medium"
            disabled={!overrides}
          >
            保存连接
          </button>
          <button
            type="button"
            className={secondary}
            disabled={!overrides || checking}
            onClick={() => onCheck('probe')}
          >
            测试连通性
          </button>
          {checking && (
            <button type="button" className={secondary} onClick={onCancelCheck}>
              取消检测
            </button>
          )}
        </div>
      </fieldset>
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
    </form>
  );
}

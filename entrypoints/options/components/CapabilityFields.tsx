import { useState } from 'react';
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  type ModelCapabilityProfile,
} from '../../../src/types/schema';

const MIN_OUTPUT_TOKENS = 1024;
const MAX_OUTPUT_TOKENS = 131_072;
const MIN_CONTEXT_WINDOW = 4_096;
const MAX_CONTEXT_WINDOW = 2_000_000;

export function CapabilityFields({
  value: capabilities,
  onChange,
}: {
  value: ModelCapabilityProfile;
  onChange: (value: ModelCapabilityProfile) => void;
}) {
  function update<K extends keyof ModelCapabilityProfile>(key: K, next: ModelCapabilityProfile[K]) {
    onChange({ ...capabilities, [key]: next });
  }
  const resolvedTokens = capabilities.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const [prevPropTokens, setPrevPropTokens] = useState(resolvedTokens);
  const [maxTokensText, setMaxTokensText] = useState(String(resolvedTokens));

  const resolvedContext = capabilities.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const [prevPropContext, setPrevPropContext] = useState(resolvedContext);
  const [contextText, setContextText] = useState(String(resolvedContext));

  if (resolvedTokens !== prevPropTokens) {
    setPrevPropTokens(resolvedTokens);
    setMaxTokensText(String(resolvedTokens));
  }
  if (resolvedContext !== prevPropContext) {
    setPrevPropContext(resolvedContext);
    setContextText(String(resolvedContext));
  }

  function commitContextWindow() {
    const trimmed = contextText.trim();
    if (!trimmed) {
      update('contextWindow', undefined);
      setPrevPropContext(DEFAULT_CONTEXT_WINDOW);
      setContextText(String(DEFAULT_CONTEXT_WINDOW));
      return;
    }
    const parsed = Number(trimmed);
    const clamped = Number.isFinite(parsed)
      ? Math.min(MAX_CONTEXT_WINDOW, Math.max(MIN_CONTEXT_WINDOW, Math.round(parsed)))
      : DEFAULT_CONTEXT_WINDOW;
    setPrevPropContext(clamped);
    setContextText(String(clamped));
    if (clamped !== capabilities.contextWindow) {
      update('contextWindow', clamped);
    }
  }

  function commitMaxTokens() {
    const trimmed = maxTokensText.trim();
    if (!trimmed) {
      update('maxOutputTokens', undefined);
      setPrevPropTokens(DEFAULT_MAX_OUTPUT_TOKENS);
      setMaxTokensText(String(DEFAULT_MAX_OUTPUT_TOKENS));
      return;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed >= MIN_OUTPUT_TOKENS && parsed <= MAX_OUTPUT_TOKENS) {
      const normalized = Math.round(parsed);
      setPrevPropTokens(normalized);
      setMaxTokensText(String(normalized));
      if (normalized !== capabilities.maxOutputTokens) {
        update('maxOutputTokens', normalized);
      }
      return;
    }
    const clamped = Number.isFinite(parsed)
      ? Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, Math.round(parsed)))
      : DEFAULT_MAX_OUTPUT_TOKENS;
    setPrevPropTokens(clamped);
    setMaxTokensText(String(clamped));
    update('maxOutputTokens', clamped);
  }

  return (
    <fieldset className="grid gap-3 rounded-md border border-neutral-200 p-3 sm:grid-cols-2">
      <legend className="px-1 text-sm font-semibold">模型能力</legend>
      <label className="text-sm">
        原生视频
        <select
          className="input mt-1"
          value={capabilities.supportsNativeVideo}
          onChange={(event) =>
            update('supportsNativeVideo', event.target.value as ModelCapabilityProfile['supportsNativeVideo'])
          }
        >
          <option value="none">不支持</option>
          <option value="gemini_files_api">Gemini Files API</option>
          <option value="public_video_url">公网视频 URL</option>
        </select>
      </label>
      <label className="text-sm">
        结构化输出
        <select
          className="input mt-1"
          value={capabilities.supportsStructuredOutput}
          onChange={(event) =>
            update(
              'supportsStructuredOutput',
              event.target.value as ModelCapabilityProfile['supportsStructuredOutput'],
            )
          }
        >
          <option value="prompt_fallback">提示词回退</option>
          <option value="json_object">JSON Object</option>
          <option value="json_schema">JSON Schema</option>
        </select>
      </label>
      <label className="text-sm">
        每轮最多图片（0–24）{' '}
        <span aria-hidden="true" className="font-mono">
          {capabilities.maxImagesPerTurn}
        </span>
        <input
          aria-label="每轮最多图片（0–24）"
          className="mt-1 min-h-9 w-full"
          type="range"
          min={0}
          max={24}
          value={Math.min(24, capabilities.maxImagesPerTurn)}
          onChange={(event) => update('maxImagesPerTurn', event.target.valueAsNumber)}
        />
      </label>
      <label className="text-sm">
        最大请求体（MB）
        <input
          className="input mt-1"
          type="number"
          min={1}
          value={capabilities.maxPayloadMB}
          onChange={(event) => update('maxPayloadMB', Math.max(1, Number(event.target.value)))}
        />
      </label>
      <label className="text-sm">
        上下文窗口上限（4096–2000000）
        <input
          aria-label="上下文窗口上限（4096–2000000）"
          className="input mt-1"
          type="text"
          inputMode="numeric"
          value={contextText}
          onChange={(event) => setContextText(event.target.value.replace(/[^\d]/g, ''))}
          onBlur={commitContextWindow}
        />
      </label>
      <p className="text-sm text-neutral-700">
        决定上下文占用仪表盘与自动压缩触发预算（默认 {DEFAULT_CONTEXT_WINDOW}，Gemini 约 1000000）。
      </p>
      <label className="text-sm">
        最大输出 Token 上限（1024–131072）
        <input
          aria-label="最大输出 Token 上限（1024–131072）"
          aria-describedby="max-output-tokens-hint"
          className="input mt-1"
          type="text"
          inputMode="numeric"
          value={maxTokensText}
          onChange={(event) => setMaxTokensText(event.target.value.replace(/[^\d]/g, ''))}
          onBlur={commitMaxTokens}
        />
      </label>
      <p id="max-output-tokens-hint" className="text-sm text-neutral-700">
        单次回复的输出 Token 上限（失焦时校验 1024–131072）。思考模型会占用部分输出额度，建议 ≥ 16384；留空时使用默认值 {DEFAULT_MAX_OUTPUT_TOKENS}。
      </p>
      {(
        [
          ['supportsMixedVideoAndImage', '混合视频与图片'],
          ['supportsMultiImage', '多图输入'],
          ['supportsNativeAudio', '原生音频'],
          ['supportsToolCalling', '工具调用'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="flex min-h-9 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={capabilities[key]}
            onChange={(event) => update(key, event.target.checked)}
          />
          {label}
        </label>
      ))}
      {capabilities.supportsNativeVideo === 'public_video_url' && (
        <p className="text-sm text-neutral-700 sm:col-span-2">
          智谱 GLM 的公网视频请求会单独发送，图片在后续回合发送。
        </p>
      )}
    </fieldset>
  );
}

const SENSITIVE_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '[TOKEN]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[API_KEY]'],
  [/\b(?:gsk_|hf_|xai-|gh[pousr]_|github_pat_|sk[-_])[0-9A-Za-z_-]{16,}/g, '[API_KEY]'],
  [
    /(\b(?:api[_-]?key|access[_-]?token|token)["']?\s*[:=]\s*["']?)[0-9A-Za-z._~+/-]{12,}=*/gi,
    '$1[API_KEY]',
  ],
  [/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]'],
  [/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/g, '[PHONE]'],
  [
    /(?<!\d)[1-9]\d{5}(?:(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]|\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3})(?!\d)/g,
    '[ID_CARD]',
  ],
  [/(?<![0-9a-fA-F-])\d(?:[ -]?\d){15,18}(?![0-9a-fA-F-])/g, '[BANK_CARD]'],
];

/** Redacts common personal identifiers and credentials in text sent to cloud models. */
export function redactSensitiveText(text: string, enabled = true): string {
  if (!enabled) return text;
  return SENSITIVE_PATTERNS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
}

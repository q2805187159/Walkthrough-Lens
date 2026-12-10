export type SensitiveCategory =
  | 'password'
  | 'bearer-token'
  | 'jwt'
  | 'provider-token'
  | 'api-secret'
  | 'private-key'
  | 'email'
  | 'phone'
  | 'id-card'
  | 'bank-card';

export interface SensitiveFinding {
  category: SensitiveCategory;
  count: number;
  /** 已打码的安全上下文预览片段（最多 3 条），绝不返回明文敏感值 */
  samples: string[];
}

const DATA_IMAGE_RE = /data:image\/(?:png|webp|jpeg|jpg|gif);base64,[A-Za-z0-9+/_=-]+/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (Number.isNaN(n)) return false;
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

const patterns: Array<{ category: SensitiveCategory; expression: RegExp }> = [
  {
    category: 'private-key',
    expression: /-----BEGIN\s+(?:[A-Z0-9]+\s+)*PRIVATE KEY-----/g,
  },
  {
    category: 'password',
    expression:
      /(?:\b(?:password|passwd|pwd)\b|密码)["']?\s*[:=：]\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"',;&}]+))/gi,
  },
  {
    category: 'bearer-token',
    expression: /\bBearer\s+([A-Za-z0-9._~+\x2f-]{16,}=*)/gi,
  },
  {
    category: 'jwt',
    expression: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    category: 'provider-token',
    expression:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z_-]{16,}|hf_[0-9A-Za-z_-]{16,}|xai-[0-9A-Za-z_-]{16,})\b/g,
  },
  {
    category: 'api-secret',
    expression:
      /\b(?:api[ _-]?key|(?:access|refresh|auth)[_-]?token|client[_-]?secret|token|secret)\b["']?\s*[:=：]\s*["']?([^\s"',;&}]{8,})/gi,
  },
  {
    category: 'email',
    expression: /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: 'phone',
    expression: /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/g,
  },
  {
    category: 'id-card',
    expression:
      /(?<!\d)[1-9]\d{5}(?:(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]|\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3})(?!\d)/g,
  },
  {
    category: 'bank-card',
    expression: /(?<!\d)\d(?:[ -]?\d){15,18}(?!\d)/g,
  },
];

function isRedacted(value: string): boolean {
  return /^(?:\[redacted\]|redacted|\[api_key\]|\[token\]|\[email\]|\[phone\]|\[id_card\]|\[bank_card\]|\*{3,})$/i.test(
    value.trim(),
  );
}

function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 8) return '****';
  if (clean.includes('@')) {
    const [user = '', domain = ''] = clean.split('@');
    const visibleUser = user.length > 2 ? `${user.slice(0, 2)}***` : '***';
    return `${visibleUser}@${domain}`;
  }
  return `${clean.slice(0, 4)}****${clean.slice(-3)}`;
}

function buildMaskedSample(
  fullText: string,
  matchIndex: number,
  matchedText: string,
  secret: string,
): string {
  const maskedValue = maskSecret(secret);
  const replaced = matchedText.includes(secret)
    ? matchedText.replace(secret, maskedValue)
    : maskedValue;
  const start = Math.max(0, matchIndex - 12);
  const end = Math.min(fullText.length, matchIndex + matchedText.length + 12);
  const prefix = fullText.slice(start, matchIndex).replace(/\s+/g, ' ');
  const suffix = fullText.slice(matchIndex + matchedText.length, end).replace(/\s+/g, ' ');
  const preview = `${start > 0 ? '…' : ''}${prefix}${replaced}${suffix}${end < fullText.length ? '…' : ''}`;
  return preview.trim().slice(0, 80);
}

export function scanSensitiveText(value: string): SensitiveFinding[] {
  const sanitized = value.replace(DATA_IMAGE_RE, '[IMAGE_DATA]').replace(UUID_RE, '[UUID]');
  const findings = new Map<SensitiveCategory, { count: number; samples: string[] }>();

  for (const { category, expression } of patterns) {
    expression.lastIndex = 0;
    for (const match of sanitized.matchAll(expression)) {
      const secret = match[1] ?? match[2] ?? match[3] ?? match[0];
      if (isRedacted(secret)) continue;
      if (category === 'bank-card') {
        const digits = secret.replace(/\D/g, '');
        if (
          digits.length < 16 ||
          digits.length > 19 ||
          !/^[3-6]/.test(digits) ||
          !passesLuhn(digits)
        ) {
          continue;
        }
      }
      const entry = findings.get(category) ?? { count: 0, samples: [] };
      entry.count += 1;
      if (entry.samples.length < 3) {
        const sample = buildMaskedSample(sanitized, match.index ?? 0, match[0], secret);
        if (!entry.samples.includes(sample)) entry.samples.push(sample);
      }
      findings.set(category, entry);
    }
  }

  return [...findings.entries()].map(([category, { count, samples }]) => ({
    category,
    count,
    samples,
  }));
}

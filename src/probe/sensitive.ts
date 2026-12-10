export interface SensitiveFieldLike {
  type?: string;
  autocomplete?: string;
  value?: string;
  dataset?: Record<string, string | undefined>;
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export const REDACTED_INPUT = '[REDACTED]';

export function isSensitiveField(element: SensitiveFieldLike): boolean {
  const type = element.type?.toLowerCase();
  const autocomplete = (element.autocomplete ?? element.getAttribute?.('autocomplete') ?? '').toLowerCase();
  return (
    type === 'password' ||
    autocomplete.split(/\s+/).some((token) =>
      token.startsWith('cc-') || token === 'current-password' || token === 'new-password',
    ) ||
    element.dataset?.sensitive !== undefined ||
    element.hasAttribute?.('data-sensitive') === true ||
    element.closest?.('[data-sensitive]') != null
  );
}

export function redactInputValue(element: SensitiveFieldLike): string {
  return isSensitiveField(element) ? REDACTED_INPUT : (element.value ?? '');
}

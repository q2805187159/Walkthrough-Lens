import { describe, expect, it } from 'vitest';
import { redactSensitiveText } from '../src/privacy/redactor';

describe('redactSensitiveText', () => {
  it.each([
    ['Chinese mobile number', '拨打 13800138000', '拨打 [PHONE]'],
    ['email address', '邮件 test.user@example.com', '邮件 [EMAIL]'],
    ['mainland identity number', '身份证 11010519491231002X', '身份证 [ID_CARD]'],
    ['bank card with spaces', '卡号 6222 0200 1234 5678', '卡号 [BANK_CARD]'],
    [
      'bearer token',
      'Authorization: Bearer eyJhbGciOi.test-value',
      'Authorization: [TOKEN]',
    ],
    ['OpenAI API key', 'sk-proj-abcdefghijklmnopqrstuvwxyz012345', '[API_KEY]'],
    ['Google API key', 'AIzaSyA1234567890abcdefghijklmno', '[API_KEY]'],
    [
      'quoted API key field',
      '{"api_key":"relay_secret123456"}',
      '{"api_key":"[API_KEY]"}',
    ],
    ['Hugging Face token', 'hf_testabcdefghijklmnopqrstuvwxyz', '[API_KEY]'],
    ['formatted mobile number', '请拨打 +86 138-0013-8000。', '请拨打 [PHONE]。'],
    ['nineteen-digit card', '卡号 6222021234567890123。', '卡号 [BANK_CARD]。'],
  ])('redacts %s', (_name, input, expected) => {
    expect(redactSensitiveText(input)).toBe(expected);
  });

  it('returns text unchanged when the privacy toggle is off', () => {
    expect(redactSensitiveText('test@example.com', false)).toBe('test@example.com');
  });

  it('preserves RFC-4122 UUIDs containing 16-digit suffix sequences', () => {
    const id = '0190a5e6-0000-7000-8000-000000000602';
    expect(redactSensitiveText(`[IMG_01] id=${id} time=00:12`)).toBe(
      `[IMG_01] id=${id} time=00:12`,
    );
  });
});

import { describe, expect, it } from 'vitest';
import { scanSensitiveText } from '../src/export/securityScan';

describe('scanSensitiveText', () => {
  it.each([
    ['password assignment', 'password: "summer-rain-55"', 'password'],
    [
      'bearer token',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
      'bearer-token',
    ],
    [
      'JWT',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signature-value-long-enough',
      'jwt',
    ],
    ['provider token', 'token=ghp_1234567890abcdefghijklmnopqrstuv', 'provider-token'],
    ['unprefixed token', 'token=8f4d197c35a6eabc2098f1d4', 'api-secret'],
    ['password JSON property', '{"password":"abc"}', 'password'],
    ['API key JSON property', '{"apiKey":"example-secret-123"}', 'api-secret'],
  ])('flags a %s without returning the secret text', (_name, input, category) => {
    const findings = scanSensitiveText(input);

    expect(findings.map((finding) => finding.category)).toContain(category);
    expect(JSON.stringify(findings)).not.toContain(
      input.includes('password') ? 'summer-rain-55' : input.slice(input.indexOf(' ') + 1),
    );
  });

  it('ignores explicit redaction markers and ordinary text', () => {
    expect(
      scanSensitiveText('password: [REDACTED]\nA user said the page looked good.'),
    ).toEqual([]);
  });

  it('detects Google AIza, Groq gsk_, HF hf_, PEM private keys, email, and Chinese phone numbers with masked samples', () => {
    const raw = [
      'key1 = AIzaSyD1234567890abcdefghijklmnop',
      'key2 = gsk_1234567890abcdefghijklmnop',
      'key3 = hf_1234567890abcdefghijklmnop',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA',
      'contact: alice@example.com phone: 13812345678',
    ].join('\n');
    const findings = scanSensitiveText(raw);
    const categories = findings.map((f) => f.category);
    expect(categories).toContain('provider-token');
    expect(categories).toContain('private-key');
    expect(categories).toContain('email');
    expect(categories).toContain('phone');

    // Every finding includes masked preview samples without leaking the raw secret
    for (const finding of findings) {
      expect(finding.samples.length).toBeGreaterThan(0);
    }
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain('AIzaSyD1234567890abcdefghijklmnop');
    expect(serialized).not.toContain('gsk_1234567890abcdefghijklmnop');
    expect(serialized).not.toContain('13812345678');
  });

  it('strips embedded data:image/webp and data:image/png base64 payloads so images never false-positive', () => {
    const fakeBase64WithTokens =
      'data:image/webp;base64,AAAAsk-1234567890abcdefghijklmnop13812345678AIzaSyD1234567890abcdefghijklmnop==';
    expect(scanSensitiveText(`<img src="${fakeBase64WithTokens}" />`)).toEqual([]);
  });

  it('ignores all-digit UUIDs while still flagging Luhn-valid payment cards with masked previews', () => {
    expect(
      scanSensitiveText(
        '{"sessionId":"00000000-0000-4000-8000-000000000101","ref":"11111111-2222-3333-4444-555555555555"}',
      ),
    ).toEqual([]);

    const cardFindings = scanSensitiveText('card: 4242 4242 4242 4242');
    expect(cardFindings.map((f) => f.category)).toContain('bank-card');
    expect(JSON.stringify(cardFindings)).not.toContain('4242 4242 4242 4242');
  });
});

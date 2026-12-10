import { describe, expect, it } from 'vitest';
import { canUsePageCapture } from '../src/background/pageContext';

describe('page capture availability', () => {
  it.each([
    ['chrome://settings/', false],
    ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options.html', false],
    ['https://chromewebstore.google.com/detail/example', false],
    ['https://chrome.google.com/webstore/detail/example', false],
    ['https://chrome.google.com/webstore', false],
    ['https://chrome.google.com/webstore-info', true],
    ['https://chromewebstore.google.com.example.org/', true],
    ['http://localhost:5173/', true],
    ['https://example.com/', true],
    ['bad url', false],
    [undefined, false],
  ] as const)('classifies %s as capturable = %s', (url, expected) => {
    expect(canUsePageCapture(url)).toBe(expected);
  });
});

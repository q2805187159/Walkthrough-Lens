import { describe, expect, it } from 'vitest';
import { codeLocationLabel, vscodeLocationHref } from '../src/shared/codeLocationLinks';

describe('VS Code location links', () => {
  it('opens an encoded Windows path with the line inside the configured root', () => {
    expect(vscodeLocationHref('C:\\Work Space\\Repo', 'src\\入口.ts', 12))
      .toBe('vscode://file/C:/Work%20Space/Repo/src/%E5%85%A5%E5%8F%A3.ts:12');
    expect(vscodeLocationHref('C:\\Work Space\\Repo', 'c:/work space/repo/src/main.ts', 12))
      .toBe('vscode://file/C:/Work%20Space/Repo/src/main.ts:12');
  });

  it('handles POSIX paths and excludes paths outside the root', () => {
    expect(vscodeLocationHref('/Users/dev/Repo/', 'src/a#b.vue', 3))
      .toBe('vscode://file/Users/dev/Repo/src/a%23b.vue:3');
    expect(vscodeLocationHref('/Users/dev/Repo', '/Users/dev/Repo-other/file.ts')).toBeUndefined();
    expect(vscodeLocationHref('/Users/dev/Repo', '../private.ts')).toBeUndefined();
    expect(vscodeLocationHref('C:\\Work\\Repo', 'D:/secrets.ts')).toBeUndefined();
    expect(vscodeLocationHref('C:\\Work\\Repo', '.. /private.ts')).toBeUndefined();
    expect(vscodeLocationHref('/repo', 'https://example.com/source.ts')).toBeUndefined();
    expect(vscodeLocationHref('/repo', 'src/%2e%2e/secret.ts')).toBeUndefined();
  });

  it('preserves a usable copy label without a configured root', () => {
    expect(codeLocationLabel('src/App.tsx', 8)).toBe('src/App.tsx:8');
    expect(codeLocationLabel('src/App.tsx', 0)).toBe('src/App.tsx');
    expect(vscodeLocationHref(undefined, 'src/App.tsx')).toBeUndefined();
  });
});

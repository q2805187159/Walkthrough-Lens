import { describe, expect, it } from 'vitest';
import { findLicenseViolations, isAllowedLicense, isAllowedProductionLicense } from '../src/shared/licenseCheck';

describe('isAllowedLicense', () => {
  it.each([
    ['MIT', true],
    ['Apache-2.0', true],
    ['ISC', true],
    ['BSD-2-Clause', true],
    ['BSD-3-Clause', true],
    ['(MIT OR GPL-3.0-or-later)', true], // jszip 双许可：MIT 分支可行使
    ['(MIT AND Zlib)', true],
    ['(MIT AND GPL-3.0)', false],
    ['(MIT OR GPL-3.0) AND (GPL-3.0 OR GPL-2.0)', false],
    ['Zlib', true],
    ['GPL-3.0', false],
    ['AGPL-3.0', false],
    ['LGPL-2.1', false],
    ['UNKNOWN', false],
    ['', false],
  ])('isAllowedLicense(%j) → %s', (name, expected) => {
    expect(isAllowedLicense(name)).toBe(expected);
  });
});

describe('findLicenseViolations', () => {
  it('报告 GPL 依赖但不误报 jszip 双许可', () => {
    const violations = findLicenseViolations({
      wxt: 'MIT',
      jszip: '(MIT OR GPL-3.0-or-later)',
      pako: '(MIT AND Zlib)',
      'some-gpl-lib': 'GPL-3.0',
      react: 'MIT',
    });
    expect(violations).toEqual(['some-gpl-lib']);
  });

  it('空依赖表返回空数组', () => {
    expect(findLicenseViolations({})).toEqual([]);
  });

  it('全部合法时返回空数组', () => {
    expect(
      findLicenseViolations({ wxt: 'MIT', zod: 'MIT', idb: 'ISC' }),
    ).toEqual([]);
  });
});

describe('isAllowedProductionLicense', () => {
  it('selects the permissive branch when a runtime package also offers MPL', () => {
    expect(isAllowedProductionLicense('dompurify', '(MPL-2.0 OR Apache-2.0)')).toBe(true);
    expect(isAllowedProductionLicense('dompurify', '(MPL-2.0 AND Apache-2.0)')).toBe(false);
  });

  it('limits the existing standalone MPL exception to the build tool', () => {
    expect(isAllowedProductionLicense('lightningcss', 'MPL-2.0')).toBe(true);
    expect(isAllowedProductionLicense('runtime-mpl', 'MPL-2.0')).toBe(false);
  });

  it('放行 pi 懒加载 provider SDK 的公有领域传递依赖（tslib 0BSD / fast-sha256 Unlicense）', () => {
    expect(isAllowedProductionLicense('tslib', '0BSD')).toBe(true);
    expect(isAllowedProductionLicense('fast-sha256', 'Unlicense')).toBe(true);
    // 放行范围仅限这两个精确标识，GPL/LGPL 系仍然拒绝。
    expect(isAllowedProductionLicense('anything', 'GPL-3.0')).toBe(false);
    expect(isAllowedProductionLicense('anything', 'LGPL-2.1')).toBe(false);
    expect(isAllowedProductionLicense('anything', '0BSD OR GPL-3.0')).toBe(true);
    expect(isAllowedProductionLicense('anything', '(Unlicense AND GPL-2.0)')).toBe(false);
  });
});
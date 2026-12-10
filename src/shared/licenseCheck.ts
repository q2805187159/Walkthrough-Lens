/**
 * 依赖许可证白名单检查（AGENTS.md §7 许可证红线的代码化）。
 *
 * 规则（RFC §3.2 GPL 政策）：
 * - 精确匹配 MIT / Apache-2.0 / ISC / Zlib / BlueOak-1.0.0（宽松许可）；
 * - BSD-2-Clause / BSD-3-Clause 前缀匹配；
 * - MPL-2.0 允许（弱文件级传染、非 GPL 系；仅出现在构建工具链传递依赖，
 *   不进扩展运行时 bundle——Stage 1 Ruling，ledger 记录）；
 * - SPDX "OR" 表达式：任一许可分支允许即可（如 jszip 可择一行使 MIT）；
 * - SPDX "AND" 表达式：每个许可分支都必须允许（如 pako 的 MIT AND Zlib）；
 * - 其余（GPL/AGPL/LGPL/未知/空）一律拒绝。
 *
 * 2026-12-03 裁定（RFC 附录 B）：**0BSD** 与 **Unlicense** 放行。二者为公有领域/BSD 系宽松许可，
 * 仅由 `@earendil-works/pi-ai` 的懒加载 provider SDK（`@anthropic-ai/sdk → standardwebhooks → fast-sha256`、
 * `tslib`）传递引入；源头 LICENSE 原文已核验（tslib 为 Microsoft 0BSD，fast-sha256 为 Unlicense 公有领域）。
 * 这些 SDK 位于 Vite 动态 `import()` 之后，不进扩展 bundle；零 copyleft。
 */

const EXACT_ALLOWED = new Set(['MIT', 'Apache-2.0', 'ISC', 'Zlib', 'BlueOak-1.0.0', '0BSD', 'Unlicense']);
const PREFIX_ALLOWED = ['BSD-2-Clause', 'BSD-3-Clause'];

function isAllowedBranch(license: string, allowBuildLicense: boolean): boolean {
  const trimmed = license.trim();
  if (trimmed === 'MPL-2.0') return allowBuildLicense;
  if (EXACT_ALLOWED.has(trimmed)) return true;
  return PREFIX_ALLOWED.some((p) => trimmed.startsWith(p));
}

export function isAllowedLicense(name: string, allowBuildLicense = true): boolean {
  const tokens = name.match(/[^\s()]+|[()]/g) ?? [];
  let index = 0;

  function branch(): boolean {
    const token = tokens[index++];
    if (token === '(') {
      const allowed = expression();
      if (tokens[index++] !== ')') throw new Error('unbalanced license expression');
      return allowed;
    }
    if (!token || token === ')' || token === 'AND' || token === 'OR') {
      throw new Error('missing license');
    }
    return isAllowedBranch(token, allowBuildLicense);
  }

  function conjunction(): boolean {
    let allowed = branch();
    while (tokens[index] === 'AND') {
      index++;
      allowed = branch() && allowed;
    }
    return allowed;
  }

  function expression(): boolean {
    let allowed = conjunction();
    while (tokens[index] === 'OR') {
      index++;
      allowed = conjunction() || allowed;
    }
    return allowed;
  }

  try {
    const allowed = expression();
    return index === tokens.length && allowed;
  } catch {
    return false;
  }
}

/** lightningcss is a CSS build tool. Runtime packages must offer a permissive branch. */
export function isAllowedProductionLicense(packageName: string, license: string): boolean {
  return isAllowedLicense(license, packageName === 'lightningcss');
}

export function findLicenseViolations(
  licensesByPkg: Record<string, string>,
): string[] {
  return Object.entries(licensesByPkg)
    .filter(([, license]) => !isAllowedLicense(license))
    .map(([pkg]) => pkg);
}

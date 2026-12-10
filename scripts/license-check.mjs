#!/usr/bin/env node
/**
 * pnpm license:check —— 依赖许可证审计（AGENTS.md §7 红线的门禁入口）。
 *
 * 审计范围裁定（I3）：**只审 --prod（运行时依赖树）**。理由：许可传染的载体是
 * 被打进扩展 bundle 的代码；构建工具链（dev/prod 树中的构建器传递依赖）不出现在
 * .output/chrome-mv3 运行时产物中，其许可（含 CC-BY-4.0 数据包、MPL-2.0 工具）
 * 不构成传染义务。运行时树全覆盖、零遗漏。
 * pnpm licenses 命令本身失败时 fail-closed（M14）。
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAllowedProductionLicense } from '../src/shared/licenseCheck.ts';

const cwd = fileURLToPath(new URL('..', import.meta.url));

function readLicensesFromPnpm() {
  const stdout = execFileSync('pnpm', ['licenses', 'list', '--json', '--prod'], {
    encoding: 'utf-8',
    cwd,
    shell: process.platform === 'win32',
  });
  /** @type {Record<string, Array<{name: string, versions: string[], licenses: string}>>} */
  const parsed = JSON.parse(stdout);
  /** @type {Record<string, string[]>} */
  const licensesByPkg = {};
  // 同包多版本可能不同许可：聚合而非覆盖（I3 附带）。
  for (const [license, entries] of Object.entries(parsed)) {
    for (const entry of entries) {
      (licensesByPkg[entry.name] ??= []).push(license);
    }
  }
  return licensesByPkg;
}

const licensesByPkg = readLicensesFromPnpm(); // 失败即抛错退出（fail-closed）
const violations = Object.entries(licensesByPkg)
  .filter(([pkg, licenses]) => licenses.some((license) => !isAllowedProductionLicense(pkg, license)))
  .map(([pkg, licenses]) => `${pkg} (${licenses.join(' / ')})`);

if (violations.length > 0) {
  console.error('❌ 许可证违规（零 GPL 红线，见 AGENTS.md §7）：');
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(
  `✅ license:check 通过（${Object.keys(licensesByPkg).length} 个运行时依赖全部过白名单；dev 工具链按 I3 裁定豁免）`,
);

# Stage 6 Export Protocol Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver four browser-side export forms, final text privacy confirmation, Stage 6 E2E evidence, installation ZIP, and README guidance.

**Architecture:** Keep export serialization, ZIP generation, HTML generation, and sensitive text scanning in `src/export/`. The Side Panel loads session artifacts through existing IndexedDB APIs, prepares the selected artifact before a native confirmation dialog, then copies or downloads only after confirmation.

**Tech Stack:** TypeScript, React, Vitest, Playwright Chromium, approved `jszip@3.10.2`, WXT `zip` command.

**Spec:** `docs/superpowers/specs/2026-12-01-stage6-export-design.md`

## Global Constraints

- Preserve existing Stage 4–5 uncommitted work.
- Keep all recording and model data local and do not add a backend.
- Use `jszip@3.10.2` under its MIT license option and run `pnpm license:check`.
- Any behavior change starts with a failing test.
- Do not claim macOS validation without an actual macOS run.

## Review Focus

- Missing screenshot IDs in Markdown remain visible as text and do not create broken ZIP links. Test this in Task 1.
- User Markdown cannot inject HTML or script into the standalone report. Test this in Task 1.
- Passwords, bearer tokens, JWTs, and common API token prefixes are detected without exposing their values. Test this in Task 2.
- Template imports cannot replace built-ins or persist invalid structures. Test this in Task 2.
- Export cannot occur until the user checks the privacy confirmation. Test this in Task 3.

---

### Task 1: Browser Export Protocol

**Files:**
- Create `src/export/markdown.ts`
- Create `src/export/archive.ts`
- Create `src/export/htmlReport.ts`
- Create `src/export/images.ts`
- Create `src/export/types.ts`
- Test `tests/export-markdown.test.ts`
- Test `tests/export-archive.test.ts`
- Test `tests/export-html.test.ts`
- Modify `package.json` and `pnpm-lock.yaml`

**Interfaces:**
- `createChecklistMarkdown(items: StructuredItem[], screenshots: ExportScreenshot[], mode: ScreenshotLinkMode): string`
- `createDocumentMarkdown(document: GeneratedDocument | undefined, screenshots: ExportScreenshot[], mode: 'data' | 'files'): string`
- `preparePngScreenshots(screenshots: ScreenshotRecord[], includeDataUrl?: boolean): Promise<ExportScreenshot[]>`
- `createSessionArchive(input: SessionExportData): Promise<Blob>`
- `createStandaloneHtml(input: SessionExportData): string`
- `ExportScreenshot` carries `id`, `fileName`, `timestampMs`, dimensions, PNG `blob`, and data URL.
- `SessionExportData` carries session metadata, events, transcripts, all items, optional current document, and normalized screenshots.

- [x] Write failing tests for status filtering, source labels, complete document references, and missing screenshot handling.
- [x] Run `pnpm exec vitest run tests/export-markdown.test.ts` and verify the expected export functions are missing.
- [x] Implement Markdown serializers with the two image-reference modes.
- [x] Run the Markdown test and verify it passes.
- [x] Write failing tests that open the ZIP, check `REPORT.md`, `data.json`, PNG paths, and timeline fields.
- [x] Run `pnpm exec vitest run tests/export-archive.test.ts` and verify it fails for missing archive generation.
- [x] Verify the registry metadata and package LICENSE for `jszip@3.10.2`, then add the exact dependency.
- [x] Implement PNG normalization and ZIP generation.
- [x] Run the archive test and verify it passes.
- [x] Write failing tests for standalone HTML filtering, embedded images, and escaped hostile Markdown.
- [x] Run `pnpm exec vitest run tests/export-html.test.ts` and verify it fails for missing report output.
- [x] Implement a fixed-tag Markdown renderer and standalone report filter.
- [x] Run all three export test files and verify they pass.

### Task 2: Sensitive Scan and Template Portability

**Files:**
- Create `src/export/securityScan.ts`
- Create `src/export/templates.ts`
- Test `tests/export-security.test.ts`
- Test `tests/export-templates.test.ts`
- Modify `src/ai/outputTemplates.ts` only if a missing registry operation blocks the import flow.

**Interfaces:**
- `scanSensitiveText(value: string): SensitiveFinding[]`
- `exportOutputTemplate(template: OutputTemplatePreset): string`
- `importOutputTemplate(json: string): OutputTemplatePreset`

- [x] Write tests for password assignments, bearer tokens, JWTs, common provider tokens, and safe prose.
- [x] Run the focused test and verify detection fails because the scanner does not exist.
- [x] Implement category-only, value-masked findings.
- [x] Run the focused test and verify it passes.
- [x] Write tests for valid round-trip imports, invalid JSON/schema, and built-in template rejection.
- [x] Run the focused test and verify it fails because import/export helpers do not exist.
- [x] Implement schema-validated JSON portability while retaining existing storage CRUD.
- [x] Run both Task 2 test files and verify they pass.

### Task 3: Side Panel Export Controls and Privacy Gate

**Files:**
- Create `entrypoints/sidepanel/ExportControls.tsx`
- Modify `entrypoints/sidepanel/Workbench.tsx`
- Modify `wxt.config.ts` only if the required `clipboardWrite` permission is absent.
- Test `tests/export-controls.test.tsx` if the current test environment supports React DOM, otherwise cover this flow in Playwright.

- [x] Add a failing UI or E2E test proving export requires the checkbox.
- [x] Add one-click copy, ZIP, HTML, and custom template import/export controls for the current session.
- [x] Load full session metadata, events, transcripts, and screenshot references from existing storage APIs.
- [x] Add `Ctrl+Shift+C` handling for the focused Workbench and make it copy the active checklist/document/chat as Markdown.
- [x] Add a native privacy `<dialog>` that lists finding categories without echoing secret values and requires a checked attestation.
- [x] Run the targeted UI/E2E test and verify copy/download actions work only after confirmation.

### Task 4: Stage 6 E2E Regression and Report

**Files:**
- Create or extend `e2e/80-stage6-export.spec.ts`
- Create `docs/e2e-verification-report.md`
- Update `docs/superpowers/plans/2026-12-01-stage6-export-e2e.progress.md`

- [x] Map each requested scenario A–D to an existing automated test or add a focused Playwright test.
- [x] Run the relevant existing capture/probe/workbench tests and new export E2E tests.
- [x] Verify the ZIP opens in Chromium automation, every Markdown screenshot reference exists, and each PNG decodes.
- [x] Verify standalone HTML opens as a `file:` URL with no missing embedded images and the filter changes visible items.
- [x] Record command, date, browser, scenario, outcome, and any environment limit for A–D.
- [x] Record macOS as unverified unless a macOS runner is actually available.

### Task 5: README and Installable Package

**Files:**
- Create `README.md`

- [x] Document install from the generated ZIP, BYOK model setup, local-only export, four export forms, and privacy confirmation.
- [x] Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`, `pnpm build`, and `pnpm license:check`.
- [x] Run `pnpm zip` and confirm the generated MV3 archive contains the extension manifest and installable assets.
- [x] Recheck the Stage 6 acceptance list against the verification report and progress ledger.

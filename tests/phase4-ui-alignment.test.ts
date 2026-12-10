import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTPUT_TEMPLATE_ID } from '../src/ai/outputTemplates';
import { CAPSULE_CSS } from '../src/probe/capsule-ui';
import { RecordingSetup } from '../entrypoints/popup/RecordingSetup';
import { SettingsNav } from '../entrypoints/options/components/SettingsNav';
import { TemplateLibraryTab } from '../entrypoints/options/components/TemplateLibraryTab';
import { TemplateForm } from '../entrypoints/options/components/TemplateForm';

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fg: string, bg: string): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('Phase 4: Popup, Capsule, and Options V2 alignment', () => {
  it('aligns Popup RecordingSetup to 预设 Skill and removes hardcoded bg-white on selects', () => {
    const html = renderToStaticMarkup(
      createElement(RecordingSetup, {
        micDeviceId: '',
        micDevices: [],
        micGranted: true,
        micLevel: 0,
        measure: false,
        silentRecording: false,
        setSilentRecording: vi.fn(),
        setMicDeviceId: vi.fn(),
        setMeasure: vi.fn(),
        templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
        templates: [
          { id: 'builtin:auto-smart', name: '智能识别' },
          { id: 'builtin:bug-diagnosis', name: 'Bug 故障诊断' },
        ],
        setTemplateId: vi.fn(),
        goal: '',
        setGoal: vi.fn(),
        countdownEnabled: true,
        setCountdownEnabled: vi.fn(),
        busy: false,
        protectedPage: false,
        start: vi.fn(async () => undefined),
        finishOpensPanel: true,
        setFinishOpensPanel: vi.fn(),
        recentSessions: [],
        openRecent: vi.fn(),
      }),
    );

    expect(html).toContain('预设 Skill');
    expect(html).not.toContain('整理模板');
    expect(html).toContain('智能识别');
    expect(html).toContain('当前标签页');
    expect(html).toContain('桌面或全屏');
    expect(html).not.toContain('bg-white');
  });

  it('defaults PopupApp state to DEFAULT_OUTPUT_TEMPLATE_ID (builtin:auto-smart)', () => {
    const source = readFileSync(resolve('entrypoints/popup/App.tsx'), 'utf8');
    expect(source).toContain('DEFAULT_OUTPUT_TEMPLATE_ID');
    expect(source).not.toContain("useState('builtin:walkthrough-review')");
  });

  it('upgrades Options navigation, library tab, and form copy to 预设 Skill 角色库', () => {
    const navHtml = renderToStaticMarkup(
      createElement(SettingsNav, { activeTab: 'templates', onChange: vi.fn() }),
    );
    expect(navHtml).toContain('预设 Skill');
    expect(navHtml).toContain('aria-label="预设 Skill"');
    expect(navHtml).toContain('aria-label="转写设置"');
    expect(navHtml).toContain('aria-label="隐私录制"');
    expect(navHtml).toContain('aria-label="模型连接"');
    expect(navHtml).not.toContain('输出模板');

    const tabHtml = renderToStaticMarkup(createElement(TemplateLibraryTab));
    expect(tabHtml).toContain('预设 Skill 角色库');
    expect(tabHtml).toContain('新建 Skill');
    expect(tabHtml).toContain('导入 Skill');
    expect(tabHtml).not.toContain('通用模板库');

    const formHtml = renderToStaticMarkup(
      createElement(TemplateForm, {
        template: {
          id: 'custom:test',
          name: '交付复盘',
          description: '总结核心进展',
          systemPrompt: '聚焦关键决策',
          expectedView: 'document',
          builtIn: false,
        },
        onChange: vi.fn(),
        onSubmit: vi.fn(),
        onCancel: vi.fn(),
      }),
    );
    expect(formHtml).toContain('Skill 名称');
    expect(formHtml).toContain('Skill 说明');
    expect(formHtml).toContain('系统提示词');
    expect(formHtml).toContain('保存 Skill');
    expect(formHtml).not.toContain('输出视图');
    expect(formHtml).not.toContain('事项清单');
  });

  it('aligns floating capsule CSS to V2 dark graphite tokens with zero rem units', () => {
    expect(CAPSULE_CSS).not.toMatch(/\drem\b/);
    expect(CAPSULE_CSS).toContain('#0B0E14');
    expect(CAPSULE_CSS).toContain('#12161F');
    expect(CAPSULE_CSS).toContain('#F1F5F9');
    expect(CAPSULE_CSS).toContain('#10B981');
    expect(CAPSULE_CSS).toContain('#EF4444');
    expect(CAPSULE_CSS).toContain('#3B82F6');
  });

  it('verifies V2 light & dark core token pairs satisfy WCAG AA (>= 4.5:1) contrast', () => {
    const styleCss = readFileSync(resolve('src/style.css'), 'utf8');
    // Light mode (§5.3)
    expect(styleCss).toContain('--surface-0: #F6F8FB');
    expect(styleCss).toContain('--surface-1: #FFFFFF');
    expect(styleCss).toContain('--surface-2: #F1F5F9');
    expect(styleCss).toContain('--brand:   #2563EB');
    // Dark mode (§5.3)
    expect(styleCss).toContain('--surface-0: #0B0E14');
    expect(styleCss).toContain('--surface-1: #12161F');
    expect(styleCss).toContain('--surface-2: #1A202C');
    expect(styleCss).toContain('--brand:   #3B82F6');

    // Light pairs
    expect(contrastRatio('#0F172A', '#F6F8FB')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#475569', '#F6F8FB')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#475569', '#F1F5F9')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#FFFFFF', '#2563EB')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#1D4ED8', '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    // Dark pairs (V3 Phase 7: dark --text-inverse is #FFFFFF, dark primary button bg --accent is #2563EB -> 5.17:1 WCAG AA)
    expect(styleCss).toContain('@layer base');
    expect(styleCss).toContain('--wl-radius-lg: 14px');
    expect(styleCss).not.toMatch(/@theme static\s*\{[\s\S]*--radius-lg:/);
    expect(styleCss).not.toContain('--text-inverse:   #0B0E14');
    expect(styleCss).toContain('--accent:        #2563EB');

    const componentsCss = readFileSync(resolve('src/ui/components.css'), 'utf8');
    expect(componentsCss).toContain('@layer components');
    expect(componentsCss).not.toMatch(/\.btn:disabled\s*\{[^}]*pointer-events:\s*none/);

    expect(contrastRatio('#F1F5F9', '#0B0E14')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#94A3B8', '#0B0E14')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#94A3B8', '#12161F')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#94A3B8', '#1A202C')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#FFFFFF', '#2563EB')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#93C5FD', '#12161F')).toBeGreaterThanOrEqual(4.5);
  });

  it('resolves and applies unified extension theme via themeSync', async () => {
    const { resolveThemePreference, applyThemePreference } = await import('../src/shared/themeSync');
    expect(resolveThemePreference('dark', false)).toBe('dark');
    expect(resolveThemePreference('light', true)).toBe('light');
    expect(resolveThemePreference('system', true)).toBe('dark');
    expect(resolveThemePreference('system', false)).toBe('light');

    const classes = new Set<string>();
    const fakeRoot = {
      dataset: {} as Record<string, string>,
      style: { colorScheme: '' },
      classList: {
        toggle(token: string, force?: boolean) {
          if (force) classes.add(token);
          else classes.delete(token);
          return classes.has(token);
        },
      },
    };
    expect(applyThemePreference('dark', fakeRoot as unknown as HTMLElement, false)).toBe('dark');
    expect(fakeRoot.dataset.theme).toBe('dark');
    expect(fakeRoot.style.colorScheme).toBe('dark');
    expect(classes.has('dark')).toBe(true);
    expect(applyThemePreference('light', fakeRoot as unknown as HTMLElement, true)).toBe('light');
    expect(fakeRoot.dataset.theme).toBe('light');
    expect(fakeRoot.style.colorScheme).toBe('light');
    expect(classes.has('dark')).toBe(false);
  });

  it('subscribes to storage and media theme changes via subscribeExtensionTheme and renders safe report markdown', async () => {
    const { subscribeExtensionTheme } = await import('../src/shared/themeSync');
    const { renderReportMarkdown } = await import('../src/shared/reportMarkdown');
    const classes = new Set<string>();
    const fakeRoot = {
      dataset: {} as Record<string, string>,
      style: { colorScheme: '' },
      classList: {
        toggle(token: string, force?: boolean) {
          if (force) classes.add(token);
          else classes.delete(token);
          return classes.has(token);
        },
      },
    };
    let mediaHandler: (() => void) | undefined;
    let storageHandler: ((changes: Record<string, unknown>, area: string) => void) | undefined;
    const mediaState = { matches: false };
    let storedTheme: 'system' | 'light' | 'dark' = 'system';
    vi.stubGlobal('document', { documentElement: fakeRoot });
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return mediaState.matches;
      },
      addEventListener: (_: string, fn: () => void) => {
        mediaHandler = fn;
      },
      removeEventListener: () => {
        mediaHandler = undefined;
      },
    }));
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async () => ({ 'wl:settings': { theme: storedTheme } }),
          set: async () => undefined,
          remove: async () => undefined,
        },
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>, area: string) => void) => {
            storageHandler = fn;
          },
          removeListener: () => {
            storageHandler = undefined;
          },
        },
      },
    });
    try {
      const seen: string[] = [];
      const stopOverride = subscribeExtensionTheme((t) => seen.push(t), { overrideTheme: 'dark' });
      expect(seen).toEqual(['dark']);
      stopOverride();

      const stop = subscribeExtensionTheme((t) => seen.push(t));
      await vi.waitFor(() => expect(seen).toEqual(['dark', 'light']));
      mediaState.matches = true;
      mediaHandler?.();
      expect(seen.at(-1)).toBe('dark');
      storedTheme = 'light';
      storageHandler?.({ 'wl:settings': { newValue: { theme: 'light' } } }, 'local');
      await vi.waitFor(() => expect(seen.at(-1)).toBe('light'));
      stop();
      expect(mediaHandler).toBeUndefined();
      expect(storageHandler).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }

    const html = renderReportMarkdown(
      [
        '<div>raw</div>',
        '![Valid](ref-1)',
        '![Blocked](ref-bad)',
        '[Safe](https://example.com) [Unsafe](javascript:alert(1))',
      ].join('\n\n'),
      (href) =>
        href === 'ref-1'
          ? { src: 'data:image/png;base64,AAAA', width: 320, height: 180, id: 'img-1' }
          : { src: 'https://evil.test/x.png' },
    );
    expect(html).toContain('&lt;div&gt;raw&lt;/div&gt;');
    expect(html).toContain('data-screenshot-id="img-1"');
    expect(html).toContain('Blocked');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('javascript:');
  });
});

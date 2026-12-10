import { fakeBrowser } from '@webext-core/fake-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionStore, sessionArea } from '../src/state/sessionStore';
import { makeSnapshot } from '../src/state/recorderState';

/**
 * 真实 chrome.storage.session 适配层的契约测试（Stage 2 真机 bug 回归）。
 *
 * 真机 bug：sessionArea 的 set 写成 area.set(key, value)（两参），真 Chrome 抛
 * 「No matching signature」——快照持久化从未工作过。fake-browser 不校验签名，
 * 所以这里断言的是**行为契约**：经适配层写入后，必须能按同一个 key 读回原值。
 */
describe('sessionArea（真实 chrome.storage.session 适配，fake-browser 驱动）', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', { storage: fakeBrowser.storage });
  });

  it('save → load round-trip：值按 key 存入 storage.session 且原样读回', async () => {
    const store = createSessionStore(sessionArea());
    const snap = makeSnapshot('recording', '0190a5e6-0000-7000-8000-000000000001');
    await store.save(snap);
    const loaded = await store.load();
    expect(loaded).toEqual(snap);
  });

  it('存储里的实际形状是 { [key]: value }（真 Chrome API 契约）', async () => {
    const area = sessionArea();
    await area.set('wl:x', { a: 1 });
    const raw = await fakeBrowser.storage.session.get('wl:x');
    expect(raw).toEqual({ 'wl:x': { a: 1 } }); // 不是被存成别的 key
  });

  it('clear 后读不回', async () => {
    const store = createSessionStore(sessionArea());
    await store.save(makeSnapshot('idle'));
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it('缺 chrome.storage.session → 抛可辨识错误（不静默）', () => {
    vi.stubGlobal('chrome', {});
    expect(() => sessionArea()).toThrow(/storage\.session/);
  });
});

describe('Phase 6 smart session naming & history filtering', () => {
  it('auto-fills unnamed session title from pageContext.title on finish and from hero.title on first report', async () => {
    const { resolveFinishSessionTitle } = await import('../src/background/wiring');
    const { resolveReportSessionTitle } = await import('../src/background/workbench');

    expect(
      resolveFinishSessionTitle({
        title: '未命名会话',
        pageContext: { title: '结账页面 - 演示商城' },
      }),
    ).toBe('结账页面 - 演示商城');

    // User-renamed title is preserved
    expect(
      resolveFinishSessionTitle({
        title: '自定义标题',
        pageContext: { title: '结账页面 - 演示商城' },
      }),
    ).toBe('自定义标题');

    // First report auto-updates default or pageContext-derived title
    expect(
      resolveReportSessionTitle(
        { title: '结账页面 - 演示商城', pageContext: { title: '结账页面 - 演示商城' } },
        '结账提交 500 故障诊断报告',
      ),
    ).toBe('结账提交 500 故障诊断报告');

    // Manual custom title is NOT overwritten by report hero title
    expect(
      resolveReportSessionTitle(
        { title: '老板要求重点看的问题', pageContext: { title: '结账页面 - 演示商城' } },
        '结账提交 500 故障诊断报告',
      ),
    ).toBeUndefined();
  });

  it('filters history sessions by report status and query, and cancels rename on Escape', async () => {
    const { filterHistorySessions, nextRenameStateOnKey } = await import(
      '../entrypoints/sidepanel/components/SessionHistory'
    );
    const s1 = {
      id: 's1',
      title: '结账 Bug 走查',
      mode: 'tab' as const,
      outputTemplateId: 'builtin:auto-smart',
      userGoalPrompt: '',
      pageContext: { url: 'https://shop.test/checkout', title: 'Checkout', viewport: { width: 1280, height: 720 }, userAgent: '', frameworkDetected: 'unknown' as const },
      startedAt: 1_765_000_000_000,
      durationMs: 12_000,
      status: 'ready' as const,
    };
    const s2 = {
      ...s1,
      id: 's2',
      title: '登录页体验复盘',
      mode: 'screen' as const,
    };
    const reported = new Set(['s1']);

    expect(filterHistorySessions([s1, s2], reported, 'all', '').map((s) => s.id)).toEqual(['s1', 's2']);
    expect(filterHistorySessions([s1, s2], reported, 'reported', '').map((s) => s.id)).toEqual(['s1']);
    expect(filterHistorySessions([s1, s2], reported, 'pending', '').map((s) => s.id)).toEqual(['s2']);
    expect(filterHistorySessions([s1, s2], reported, 'all', '登录').map((s) => s.id)).toEqual(['s2']);

    expect(nextRenameStateOnKey('Escape', 's1')).toBeUndefined();
    expect(nextRenameStateOnKey('Enter', 's1')).toBe('s1');
  });
});

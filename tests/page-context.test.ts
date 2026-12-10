import { describe, expect, it } from 'vitest';
import { buildPageContext } from '../src/background/pageContext';
import { WalkthroughSessionSchema } from '../src/types/schema';

describe('buildPageContext（SW 创建会话时的页面上下文采集）', () => {
  const tab = { url: 'https://example.com/app', title: '示例页' };

  it('content script 上报了视口 → 使用真实 viewport，且产物过 WalkthroughSession 的 pageContext schema', async () => {
    const ctx = await buildPageContext(tab, async () => ({ width: 1440, height: 900 }));
    expect(ctx.url).toBe('https://example.com/app');
    expect(ctx.title).toBe('示例页');
    expect(ctx.viewport).toEqual({ width: 1440, height: 900 });
    // 核心断言：拼进 session 后必须过 schema（真机 bug 的回归守护）
    const r = WalkthroughSessionSchema.safeParse({
      id: '0190a5e6-0000-7000-8000-000000000001',
      mode: 'tab',
      outputTemplateId: 't',
      pageContext: ctx,
      startedAt: 1,
      status: 'recording',
    });
    expect(r.success).toBe(true);
  });

  it('content script 不可达（chrome:// 页、无响应）→ 退回屏幕尺寸兜底，仍过 schema', async () => {
    const ctx = await buildPageContext(tab, async () => {
      throw new Error('Could not establish connection');
    }, () => ({ width: 1920, height: 1080 }));
    expect(ctx.viewport).toEqual({ width: 1920, height: 1080 });
    const r = WalkthroughSessionSchema.safeParse({
      id: '0190a5e6-0000-7000-8000-000000000001',
      mode: 'tab',
      outputTemplateId: 't',
      pageContext: ctx,
      startedAt: 1,
      status: 'recording',
    });
    expect(r.success).toBe(true);
  });

  it('content script 返回非法视口（0/负/非整数）→ 视为不可达走兜底', async () => {
    const ctx = await buildPageContext(tab, async () => ({ width: 0, height: -5 }), () => ({
      width: 1280,
      height: 720,
    }));
    expect(ctx.viewport).toEqual({ width: 1280, height: 720 });
  });

  it('tab.url 缺失（受保护页面）→ about:blank 兜底（仍过 schema 的 z.url()）', async () => {
    const ctx = await buildPageContext({ title: '' }, async () => ({ width: 800, height: 600 }));
    expect(ctx.url).toBe('about:blank');
    const r = WalkthroughSessionSchema.safeParse({
      id: '0190a5e6-0000-7000-8000-000000000001',
      mode: 'tab',
      outputTemplateId: 't',
      pageContext: ctx,
      startedAt: 1,
      status: 'recording',
    });
    expect(r.success).toBe(true); // 真机 e2e：无活动网页时会话创建曾被 z.url() 拒绝
  });

  it.each([
    ['chrome:// 页', 'chrome://newtab/'],
    ['edge:// 页', 'edge://extensions/'],
    ['扩展自身页', 'chrome-extension://abc/popup.html'],
  ])('不可录制地址 %s → about:blank', async (_, url) => {
    const ctx = await buildPageContext({ url, title: '' }, async () => ({ width: 800, height: 600 }));
    expect(ctx.url).toBe('about:blank');
  });

  it('绝不产出 width/height = 0 的 viewport（真机 bug 回归）', async () => {
    // 全部来源都不可用：content script 抛错且无屏幕兜底 → 必须仍有正数兜底
    const ctx = await buildPageContext(
      { url: 'https://x', title: '' },
      async () => {
        throw new Error('no cs');
      },
      () => undefined,
    );
    expect(ctx.viewport.width).toBeGreaterThan(0);
    expect(ctx.viewport.height).toBeGreaterThan(0);
  });
});

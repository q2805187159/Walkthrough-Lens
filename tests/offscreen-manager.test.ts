import { describe, expect, it } from 'vitest';
import { createOffscreenManager, type ChromeRuntimeLike } from '../src/background/offscreenManager';

/** chrome.runtime.getContexts / chrome.offscreen 的最小假件。 */
function makeRuntime(opts: { existing?: boolean; createFailsOnce?: boolean } = {}): ChromeRuntimeLike & {
  created: string[];
  closed: number;
} {
  const state = { created: [] as string[], closed: 0, failOnce: opts.createFailsOnce ?? false };
  return {
    getContexts: async () =>
      opts.existing
        ? [{ contextType: 'OFFSCREEN_DOCUMENT' as const, documentUrl: 'offscreen.html' }]
        : [],
    offscreen: {
      createDocument: async (params: { url: string; reasons: string[] }) => {
        if (state.failOnce) {
          state.failOnce = false;
          throw new Error('cannot create offscreen with reason X');
        }
        state.created.push(`${params.url}:${params.reasons.join('+')}`);
        opts.existing = true;
        return undefined;
      },
      closeDocument: async () => {
        state.closed += 1;
        opts.existing = false;
        return undefined;
      },
    },
    get created() {
      return state.created;
    },
    get closed() {
      return state.closed;
    },
  } as ChromeRuntimeLike & { created: string[]; closed: number };
}

describe('OffscreenManager（幂等）', () => {
  it('不存在时创建（带 reason）', async () => {
    const rt = makeRuntime();
    const m = createOffscreenManager(rt);
    await m.ensure('USER_MEDIA');
    expect((rt as { created: string[] }).created).toEqual(['offscreen.html:USER_MEDIA']);
  });

  it('已存在时复用不重复创建', async () => {
    const rt = makeRuntime({ existing: true });
    const m = createOffscreenManager(rt);
    await m.ensure('DISPLAY_MEDIA');
    expect((rt as { created: string[] }).created).toEqual([]);
  });

  it('并发 ensure 只创建一次', async () => {
    const rt = makeRuntime();
    const m = createOffscreenManager(rt);
    await Promise.all([m.ensure('USER_MEDIA'), m.ensure('USER_MEDIA'), m.ensure('USER_MEDIA')]);
    expect((rt as { created: string[] }).created.length).toBe(1);
  });

  it('reason 变化时不重建（同一文档复用，Chrome 单文档限制）', async () => {
    const rt = makeRuntime({ existing: true });
    const m = createOffscreenManager(rt);
    await m.ensure('DISPLAY_MEDIA');
    expect((rt as { created: string[] }).created).toEqual([]);
  });

  it('closeIfOpen 关闭已存在的文档', async () => {
    const rt = makeRuntime({ existing: true });
    const m = createOffscreenManager(rt);
    await m.closeIfOpen();
    expect((rt as { closed: number }).closed).toBe(1);
  });

  it('closeIfOpen 在文档不存在时是 no-op', async () => {
    const rt = makeRuntime();
    const m = createOffscreenManager(rt);
    await m.closeIfOpen();
    expect((rt as { closed: number }).closed).toBe(0);
  });
});

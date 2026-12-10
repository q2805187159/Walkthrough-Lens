/**
 * Offscreen Document 幂等管理（RFC §5.2：同一扩展仅允许 1 个 offscreen）。
 *
 * Chrome offscreen API 假件注入（测试用）；并发 ensure 用模块级 promise 去重。
 */
export interface OffscreenCreateParams {
  url: string;
  reasons: string[];
  justification: string;
}

export interface ChromeRuntimeLike {
  getContexts(): Promise<Array<{ contextType: string; documentUrl?: string }>>;
  offscreen: {
    createDocument(params: OffscreenCreateParams): Promise<void>;
    closeDocument(): Promise<void>;
  };
}

export interface OffscreenManager {
  ensure(reason: 'USER_MEDIA' | 'DISPLAY_MEDIA' | 'BLOBS'): Promise<void>;
  closeIfOpen(): Promise<void>;
}

const OFFSCREEN_URL = 'offscreen.html';
const JUSTIFICATION = 'Walkthrough Lens 录屏采集与转写引擎（RFC §5.2）';

/** 生产环境 chrome.runtime 适配。
 *
 * 直接用 @types/chrome 的真实签名——Stage 2 真机 bug 的共同根因是手写签名强转
 * （storage.set 两参 / getContexts 无参）：真 Chrome 抛「No matching signature」，
 * 而 fake-browser 不校验签名，Node 单测拦不住。用真实类型让编译器守住。
 */
export function chromeRuntime(): ChromeRuntimeLike {
  const chromeApi = (globalThis as unknown as { chrome?: typeof chrome }).chrome;
  const runtime = chromeApi?.runtime;
  const offscreen = chromeApi?.offscreen;
  if (!runtime?.getContexts || !offscreen?.createDocument || !offscreen?.closeDocument) {
    throw new Error('[wl:offscreen] chrome.offscreen API 不可用（非扩展环境？）');
  }
  const getContexts = runtime.getContexts.bind(runtime);
  const createDocument = offscreen.createDocument.bind(offscreen);
  const closeDocument = offscreen.closeDocument.bind(offscreen);
  return {
    // ContextFilter 必填：传合法的全量过滤（按 contextTypes 限定 offscreen）。
    getContexts: async () => {
      const contexts = await getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      return contexts.map((c) => ({ contextType: c.contextType, documentUrl: c.documentUrl }));
    },
    offscreen: {
      // reasons 需要 OffscreenReason 类型；createDocument 的 justification 必填。
      createDocument: (p) => createDocument({ url: p.url, reasons: p.reasons as chrome.offscreen.Reason[], justification: p.justification }),
      closeDocument: () => closeDocument(),
    },
  };
}

export function createOffscreenManager(rt: ChromeRuntimeLike): OffscreenManager {
  let creating: Promise<void> | null = null;

  async function isAlive(): Promise<boolean> {
    const contexts = await rt.getContexts();
    return contexts.some((c) => c.contextType === 'OFFSCREEN_DOCUMENT');
  }

  return {
    async ensure(reason) {
      if (await isAlive()) return; // 已存在（含 reason 不同）：单文档限制下复用
      if (creating) return creating; // 并发去重：只创建一次
      creating = (async () => {
        // 双检：等锁期间可能已被并发调用创建。
        if (await isAlive()) return;
        try {
          await rt.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: reason === 'BLOBS' ? ['BLOBS', 'WORKERS'] : [reason],
            justification: JUSTIFICATION,
          });
        } catch (err) {
          // 竞态下「已存在」错误：重查一次，仍不存在才上抛。
          if (!(await isAlive())) {
            throw new Error(
              `[wl:offscreen] 创建失败（reason=${reason}）：${err instanceof Error ? err.message : String(err)}`,
              { cause: err },
            );
          }
        } finally {
          creating = null;
        }
      })();
      return creating;
    },

    async closeIfOpen() {
      if (await isAlive()) {
        await rt.offscreen.closeDocument();
      }
    },
  };
}

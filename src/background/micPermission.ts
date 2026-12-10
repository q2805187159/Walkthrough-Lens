/**
 * 首次麦克风权限引导（用户 Stage 2 指令 §3 + 评审 I-1 重写）。
 *
 * 消息驱动（SW 禁区 #7：不用 setTimeout 轮询）：
 * 打开可见 permissions 页 → 挂起 Promise 等 mic-permission-result 回报
 * （onMicResult 由调用方接线）→ granted 通过 / denied 或超时抛错。
 * 超时兜底用 Promise.race + 延迟（setTimeout 仅作超时上限计时，无轮询循环；
 * SW 若被回收，该 Promise 随 SW 终止，start-session 的 preparing 快照已落
 * storage.session，下次唤醒由 recover 路径接手）。
 */
export type MicResult = { granted: boolean; error?: string };

export function createMicBootstrap(
  openPage: (url: string) => Promise<void>,
  onMicResult: (cb: (result: MicResult) => void) => void,
  timeoutMs = 120_000,
): () => Promise<void> {
  let pending: ((result: MicResult) => void) | null = null;

  onMicResult((result) => {
    pending?.(result);
    pending = null;
  });

  return async () => {
    // 先挂回执回调、再打开引导页：引导页可能在加载时立即回报（如已授权自动上报），
    // 若先开页后挂回调，快速回执会丢失导致永久挂起（装配层 e2e 测试抓到的真 bug）。
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending = null;
        reject(new Error(`[wl:mic] 麦克风权限引导超时（${timeoutMs}ms 内未收到回执）`));
      }, timeoutMs);
      pending = (result) => {
        clearTimeout(timer);
        if (result.granted) resolve();
        else reject(new Error(`[wl:mic] 麦克风权限被拒绝：${result.error ?? '未授权'}`));
      };
      void openPage('/permissions.html').catch((err: unknown) => {
        clearTimeout(timer);
        pending = null;
        reject(
          err instanceof Error
            ? new Error(`[wl:mic] 打开权限引导页失败：${err.message}`, { cause: err })
            : new Error(`[wl:mic] 打开权限引导页失败：${String(err)}`, { cause: err }),
        );
      });
    });
  };
}

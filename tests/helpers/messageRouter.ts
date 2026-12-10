/**
 * 测试工具：模拟 Chrome 扩展的「多上下文消息路由」。
 *
 * 真实 Chrome 语义：runtime.sendMessage 把消息投递给**除发送方之外**的所有扩展上下文
 * （SW / offscreen / popup / content script 各自独立）；任一 listener 返回非 undefined
 * 即作为响应。@webext-core/fake-browser 的 sendMessage 是无差别广播（会把消息投回
 * 发送方自己的 listener → 风暴），所以装配层测试用本工具做上下文隔离。
 */

type Listener = (raw: unknown, sender: chrome.runtime.MessageSender) => unknown;

const EXTENSION = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

export class MessageRouter {
  private contexts = new Map<string, Set<Listener>>();
  private senders = new Map<string, chrome.runtime.MessageSender>();

  /** 注册一个扩展上下文，返回该上下文的 runtime 子集。 */
  context(name: string, sender?: chrome.runtime.MessageSender): {
    onMessage: { addListener(l: Listener): void; removeAll(): void };
    sendMessage(raw: unknown): Promise<unknown>;
    name: string;
  } {
    if (sender) this.senders.set(name, sender);
    let set = this.contexts.get(name);
    if (!set) {
      set = new Set();
      this.contexts.set(name, set);
    }
    const own = set;
    return {
      name,
      onMessage: {
        addListener(l: Listener) {
          own.add(l);
        },
        removeAll() {
          own.clear();
        },
      },
      sendMessage: (raw) => this.dispatch(name, raw),
    };
  }

  /** 从 from 上下文发送：投递给其它所有上下文；按真实 Chrome 多 listener 语义决定响应。 */
  private async dispatch(from: string, raw: unknown): Promise<unknown> {
    // Chrome 多 listener 语义（真机实测，Stage 2 popup 闪烁 bug 的根因）：
    // listener 返回 false = 「不异步响应」。若某个同步 listener 在主 async listener
    // resolve 之前返回 false，且没有 listener 返回 true，sendMessage 可能立即以
    // undefined resolve——辅助 listener「return false」会抢占主 listener 的响应。
    // 建模：任何同步 listener 返回 false 且没有同步具体响应 → 响应为 undefined
    // （即使存在 async listener）。产品纪律：不处理的消息必须返回 undefined。
    let syncResponse: unknown;
    let sawFalse = false;
    let sawTrue = false;
    const pending: Promise<unknown>[] = [];
    const listeners = [...this.contexts.entries()]
      .filter(([name]) => name !== from)
      .flatMap(([, set]) => [...set]);
    for (const l of listeners) {
      try {
        const sender = this.senders.get(from) ?? { id: EXTENSION, url: `chrome-extension://${EXTENSION}/${from}.html` };
        const r = l(raw, sender);
        if (r instanceof Promise) {
          pending.push(r);
        } else if (r === false) {
          sawFalse = true;
        } else if (r === true) {
          sawTrue = true;
        } else if (r !== undefined) {
          syncResponse = r;
        }
      } catch {
        // listener 抛错：与 Chrome 一致，不影响其它 listener
      }
    }
    if (listeners.length === 0) {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    }
    if (syncResponse !== undefined) return syncResponse;
    if (sawFalse && !sawTrue) {
      // 等 async 但不采纳：模拟抢占（真机表现为 sendMessage 返回 undefined/false）。
      await Promise.allSettled(pending);
      return undefined;
    }
    for (const r of await Promise.all(pending)) {
      if (r !== undefined && r !== false) return r;
    }
    return undefined;
  }

  reset(): void {
    this.contexts.clear();
  }
}

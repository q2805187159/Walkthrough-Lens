/**
 * Only the newest read updates the screen. Each caller still receives its own
 * committed result, unless the session has closed while the read was pending.
 */
export function createRefreshCoordinator<T>(apply: (value: T) => void) {
  let revision = 0;
  let closed = false;
  return {
    async run(read: () => Promise<T>): Promise<T | undefined> {
      const request = ++revision;
      const value = await read();
      if (closed) return undefined;
      if (request === revision) apply(value);
      return value;
    },
    close() { closed = true; },
  };
}

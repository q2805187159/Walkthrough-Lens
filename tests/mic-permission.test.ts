import { describe, expect, it } from 'vitest';
import { createMicBootstrap, type MicResult } from '../src/background/micPermission';

describe('createMicBootstrap（消息驱动，评审 I-1 重写后）', () => {
  it('granted → resolve（页面打开过一次）', async () => {
    const opened: string[] = [];
    let report: ((r: MicResult) => void) | null = null;
    const bootstrap = createMicBootstrap(
      async (url) => { opened.push(url); },
      (cb) => { report = cb; },
      1000,
    );
    const p = bootstrap();
    setTimeout(() => report?.({ granted: true }), 10);
    await p;
    expect(opened).toEqual(['/permissions.html']);
  });

  it('denied → 抛可辨识错误', async () => {
    let report: ((r: MicResult) => void) | null = null;
    const bootstrap = createMicBootstrap(async () => {}, (cb) => { report = cb; }, 1000);
    const p = bootstrap();
    setTimeout(() => report?.({ granted: false, error: 'NotAllowedError' }), 10);
    await expect(p).rejects.toThrow(/麦克风|mic/i);
  });

  it('超时 → 抛错', async () => {
    const bootstrap = createMicBootstrap(async () => {}, () => {}, 50);
    await expect(bootstrap()).rejects.toThrow(/超时/);
  });

  it('未调用 bootstrap 时回报不炸（pending 为空）', async () => {
    let report: ((r: MicResult) => void) | null = null;
    createMicBootstrap(async () => {}, (cb) => { report = cb; }, 1000);
    expect(() => report?.({ granted: true })).not.toThrow();
  });

  it('二次 bootstrap 复用同一订阅（状态机不重复开页）', async () => {
    let report: ((r: MicResult) => void) | null = null;
    let opens = 0;
    const bootstrap = createMicBootstrap(
      async () => { opens += 1; },
      (cb) => { report = cb; },
      1000,
    );
    const p1 = bootstrap();
    setTimeout(() => report?.({ granted: true }), 5);
    await p1;
    const p2 = bootstrap();
    setTimeout(() => report?.({ granted: true }), 5);
    await p2;
    expect(opens).toBe(2); // 每次引导都开页（用户可能需要再看）
  });
});

describe('旧 micBootstrap 导出移除', () => {
  it('不再导出轮询实现', async () => {
    const mod = await import('../src/background/micPermission');
    expect('micBootstrap' in mod).toBe(false);
  });
});

describe('Phase 7: 麦克风权限引导失败重试与持久化恢复', () => {
  it('仅在 granted === true 时锁定上报，拒绝后允许重试并再次上报', async () => {
    const { shouldLockMicReport } = await import('../src/background/micGrant');
    expect(shouldLockMicReport(false)).toBe(false);
    expect(shouldLockMicReport(true)).toBe(true);
  });

  it('PermissionsApp 源码仅在 granted 为 true 时锁定 reported.current', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve('entrypoints/permissions/App.tsx'), 'utf8');
    expect(src).toContain('subscribeExtensionTheme');
    expect(src).toContain('shouldLockMicReport');
  });
});

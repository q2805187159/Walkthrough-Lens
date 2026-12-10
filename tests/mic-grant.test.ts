import { describe, expect, it, vi } from 'vitest';
import { grantMicrophone, isMicPermissionGranted } from '../src/background/micGrant';

/**
 * 麦克风授权（Stage 2 真机根因实验结论）：
 * 麦克风是 origin 级 Web 内容权限（chrome-extension://<id>），不是 chrome.permissions——
 * `audioCapture` 不是合法扩展权限（真机：「Only permissions specified in the manifest may
 * be requested」）。可见扩展页在用户手势内 getUserMedia 成功 → 按 origin 记录 →
 * offscreen 同 origin 共享（Playwright 真机实验验证：before=prompt/NotAllowed，
 * after=granted/ok）。
 */
describe('isMicPermissionGranted', () => {
  it('查询 navigator.permissions 的 microphone 态', async () => {
    const query = vi.fn(async () => ({ state: 'granted' as PermissionState }));
    expect(await isMicPermissionGranted(query)).toBe(true);
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });
  });

  it('prompt/denied → false；API 抛错 → false（不炸）', async () => {
    expect(await isMicPermissionGranted(async () => ({ state: 'prompt' }))).toBe(false);
    expect(await isMicPermissionGranted(async () => ({ state: 'denied' }))).toBe(false);
    expect(
      await isMicPermissionGranted(async () => {
        throw new Error('unsupported');
      }),
    ).toBe(false);
  });
});

describe('grantMicrophone（用户手势内 getUserMedia → origin 级授权）', () => {
  it('getUserMedia 成功 → granted，且立即停掉 tracks（实际采集在 offscreen）', async () => {
    const stop = vi.fn();
    const gum = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
    const result = await grantMicrophone(gum);
    expect(result.granted).toBe(true);
    expect(gum).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('用户拒绝 → granted:false 且带原始错误名（可辨识）', async () => {
    const result = await grantMicrophone(async () => {
      const e = new Error('Permission dismissed');
      e.name = 'NotAllowedError';
      throw e;
    });
    expect(result.granted).toBe(false);
    expect(result.error).toMatch(/NotAllowedError/);
  });

  it('getUserMedia 抛非 Error 值 → 转字符串不炸', async () => {
    const result = await grantMicrophone(async () => {
      throw 'boom';
    });
    expect(result.granted).toBe(false);
    expect(result.error).toBe('boom');
  });

  it('gum 返回无 tracks 的流 → 仍 granted（不因 stop 失败误判）', async () => {
    const result = await grantMicrophone(async () => ({ getTracks: () => [] }));
    expect(result.granted).toBe(true);
  });
});

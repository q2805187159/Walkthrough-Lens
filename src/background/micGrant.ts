/**
 * 麦克风授权（Stage 2 真机根因实验结论，Playwright Chromium 验证）。
 *
 * 麦克风是 **origin 级 Web 内容权限**（chrome-extension://<id>），不是 chrome.permissions：
 * - `audioCapture` 不是合法的扩展权限（真机：「Only permissions specified in the manifest
 *   may be requested」；Chrome 官方屏幕捕获指南从未提及它；@types/chrome 无此定义）。
 * - 正确路径：可见扩展页在**用户手势内**调 `navigator.mediaDevices.getUserMedia` →
 *   Chrome 弹权限 prompt → 用户允许 → 按 origin 记录 → offscreen（同 origin）共享。
 * - 实验数据：授权前 offscreen `perm=prompt, gum=NotAllowedError: Permission dismissed`；
 *   授权后 `perm=granted, gum=ok`。
 * - offscreen 内未授权时 getUserMedia 会**永久挂起**（无可见 prompt）——所以引导页必须
 *   在录制开始前完成授权，且不能依赖 useEffect 的自动判定（只认按钮点击的结果）。
 */

export interface MicGrantResult {
  granted: boolean;
  error?: string;
}

type PermissionsQuery = (desc: { name: string }) => Promise<{ state: PermissionState }>;

export function shouldLockMicReport(granted: boolean): boolean {
  return granted === true;
}

export async function isMicPermissionGranted(query: PermissionsQuery): Promise<boolean> {
  try {
    return (await query({ name: 'microphone' })).state === 'granted';
  } catch {
    return false;
  }
}

export async function grantMicrophone(
  getUserMedia: () => Promise<{ getTracks(): Array<{ stop(): void }> }>,
): Promise<MicGrantResult> {
  try {
    const stream = await getUserMedia();
    // 授权即停：真实采集在 offscreen；这里只需要 origin 级授权被记录。
    for (const t of stream.getTracks()) {
      try {
        t.stop();
      } catch {
        // 个别 track stop 失败不影响授权结果
      }
    }
    return { granted: true };
  } catch (err) {
    const name = err instanceof Error ? `${err.name}: ` : '';
    return { granted: false, error: `${name}${err instanceof Error ? err.message : String(err)}` };
  }
}

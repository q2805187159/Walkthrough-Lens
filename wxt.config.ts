import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: '.',
  manifest: {
    name: 'Walkthrough Lens',
    description: '录屏走查：边录屏边口述，自动整理为带标注截图与复现步骤的清单',
    permissions: ['offscreen', 'sidePanel', 'tabCapture', 'storage', 'activeTab', 'tabs', 'clipboardWrite'],
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    host_permissions: [],
    commands: {
      'toggle-recording': { suggested_key: { default: 'Alt+Shift+R' }, description: '开始或完成录制' },
      'toggle-pause': { suggested_key: { default: 'Alt+Shift+P' }, description: '暂停或继续录制' },
      'mark-moment': { suggested_key: { default: 'Alt+Shift+M' }, description: '标记录制时刻' },
    },
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
});

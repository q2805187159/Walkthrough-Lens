# Stage 3 浏览器验收

运行 `pnpm build`，再运行 `pnpm test:e2e`。[Stage 3 浏览器测试](../e2e/40-stage3-capsule-probe.spec.ts) 通过真实 Chromium 扩展按钮启动标签页录制，使用假麦克风设备自动授予权限。标签页用例使用 `--auto-accept-camera-and-microphone-capture`，因为 Chromium 的通用假媒体权限界面会干扰标签页流兑换。

| 验收面 | 浏览器检查 |
| --- | --- |
| Shadow DOM | 在深色 React 19 和 Vue 3 页面比较尺寸、字号和 20px 底部间距，验证 0.78 淡出、悬停恢复、拖动吸附和暂停样式 |
| 录制控制 | 使用键盘暂停/继续，使用取消确认气泡的保留操作，检查页面合成事件不会执行录制控制 |
| 源码与事件 | 从扩展 IndexedDB 核对坐标、Playwright 定位器、React 原始文件与行号、Vue 组件路径、脱敏值和真实浏览器中的 fetch/XHR 500、控制台错误 |
| 标注 | 画笔释放后检查 PNG 与事件共享的截图 ID 和时间戳 |
| 生命周期 | 页面导航后恢复胶囊并写入导航事件，结束后检查原生方法引用，浏览器后退从 BFCache 恢复时也保持已结束状态 |
| 复杂网站 | 在公开 GitHub React 仓库将根字号改为 27px，核对胶囊的宽、高、控件字号和底部 20px 间距 |

2026-11-30 验收记录。全量 Vitest 28 个文件、383 项通过，Chromium 11 项通过。React 19.3.1 源码还原到 `CheckoutPanel.js:7`，Vue 3.5.22 捕获到 `src/VueCheckoutPanel.vue`。独立首次授权复测在全新 Chromium 配置下启动录制，等待 4.5 秒后在可见引导页授予麦克风权限，随后成功录制和收尾。GitHub 实测检查胶囊布局，500 与控制台报错由本地框架测试页产生。

用真实浏览器手工验收时，从 `chrome://extensions` 加载 `.output/chrome-mv3`，在普通网页点击扩展按钮并选择「录制当前标签页」。等待 6 秒后检查取消气泡，使用 Alt+V、Alt+M、Alt+D、Alt+P、Alt+S 分别验证静音、打点、画笔、暂停/继续、完成。Alt+Shift+D 开启方框。Chrome 内置页或应用商店的弹窗应提示改用桌面窗口/全屏。

源码还原依赖框架提供的开发元数据及页面可访问的 Source Map。对缺少映射的页面，事件保留可识别的组件名、定位器及独立的失败请求路径。事件与截图的时间戳从录制开始计时，胶囊显示扣除暂停时段的媒体时长。

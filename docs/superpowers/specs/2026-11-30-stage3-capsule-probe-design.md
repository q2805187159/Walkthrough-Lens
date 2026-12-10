# Stage 3 胶囊、标注与网页深度探针设计

## 意图

在录制期间提供不遮挡页面的快捷控制胶囊，同时把网页交互、源码线索、控制台异常和失败网络请求记录到现有 `CapturedEvent` 事件表。实现保持纯客户端、无 API Key 进入 content script 或 MAIN world，并沿用现有 `putEvent` 与 `CapturedEventSchema` 数据契约。

## 目标

- 用 WXT `createShadowRootUi` 渲染 Shadow DOM 胶囊，所有尺寸、间距、位置和动画时长使用 `px` 或无单位时间值。
- 支持默认底部居中、专用句柄拖拽、视口边界夹紧与左右贴边磁吸，3 秒无悬停透明度降为 `0.78`，悬停恢复 `1`。
- 提供呼吸灯和等宽计时器、四柱音波、静音、打点、临时画笔、暂停/继续、完成、取消二次确认和字幕占位。
- 采集 click、input、navigation、manual_mark、annotation_draw，并以 `data-walkthrough-ignore="true"` 过滤扩展自身事件。
- 生成 Playwright 语义定位器，优先级为 `data-testid`、`getByRole`、`getByLabel`、`getByText`、最短唯一 CSS。CSS 生成使用 RFC 锁定的 `@medv/finder`，缺少可用选择器时回退到本地唯一 CSS 算法。
- 在 MAIN world 只读探测 React 18、React 19、Vue 2/3，并安装可卸载的 console、异常、fetch、XHR 监听器。所有事件带相对录制起点的 `timestampMs`。
- 受保护页面由可见扩展页面提示用户切换到桌面窗口或全屏模式，因为 Chrome 不会向这些页面注入 content script。

## 非目标与约束

- 不在探针中写宿主 DOM，不改变宿主原生 console、fetch、XHR、onerror 或 unhandledrejection 的结果。
- 不在 content script 或探针中发起模型请求，不存储或读取 API Key。
- 不增加后端，不把 Blob 写入 `chrome.storage`，不引入 GPL/AGPL 代码。
- 不升级 IndexedDB schema。已有 `CapturedEvent`、`SourceHint`、`ErrorDetail` 和 `putEvent` 足以承载 Stage 3 数据。
- `chrome://`、`chrome-extension://`、Web Store 等页面不注入探针或胶囊。扩展入口在启动失败或检测到受保护 URL 时展示可见提示。

## 方案取舍

### 方案 A：入口文件内直接实现全部逻辑

实现快，但 DOM、Chrome API、持久化和 UI 状态会耦合在一个 content script 中，难以在 Node 测试环境覆盖 Source Map、脱敏和定位器，也容易违反入口薄壳与消息校验约束。

### 方案 B：纯函数核心 + 入口薄装配 + 独立胶囊 UI

把敏感字段判定、忽略过滤、定位器优先级、Source Map 栈帧解析、探针安装和卸载分别放入 `src/probe/`，`entrypoints/capsule.content.ts` 负责 WXT UI、浏览器事件和消息编排，`entrypoints/probe.content.ts` 只负责 MAIN world 绑定。该方案可用 Vitest 做高覆盖率单测，并保留真机装配测试入口。

### 方案 C：引入完整 UI/探针运行时框架

会增加依赖、bundle 体积和 MV3 生命周期风险，与当前最小依赖、无新后端约束冲突。

采用方案 B。`@medv/finder@4.0.2` 已核验 npm 元数据与分发包的 MIT 许可证。取消确认采用 Shadow DOM 内的原生 `<dialog>`，通过 `showModal()` 和 `close()` 兼容 Chrome 116。

## 组件与数据流

### Isolated world

`createShadowRootUi` 创建独立宿主。Background 仅向标签页录制所属的 `tabId` 投递胶囊状态与音量。事件采集器生成 `CapturedEvent`，通过 `session/*` 批量交给 Background 校验并写入 IndexedDB。采集器先应用忽略过滤与敏感脱敏，再计算坐标、bounding box 与定位器。画笔松手时由 Background 转交 Offscreen，从当前录制流提取 PNG 并写入 screenshots store，然后用返回的 `screenshotId` 关联 `annotation_draw`。临时标注于 2.5 秒后开始淡出。静音命令仅切换麦克风输入轨的 `enabled`。事件时间戳以录制开始的墙钟时间为基准，胶囊计时器显示扣除暂停段的媒体时长。

### Main world

探针通过 `window.postMessage` 发送带录制文档 nonce 的观测数据。React 查找 DOM 节点关联 fiber，优先读取 `_debugSource`，再遍历 `_debugStack` 中的应用栈帧，通过浏览器实际加载的同源脚本查找 Source Map。Vue 查找 `__vueParentComponent.type.__file` 或 `__vue__`。映射缺失时保留可识别的组件名和 DOM 定位器。`detach()` 恢复探针安装的原生方法引用，移除监听器并中止 Source Map 读取。

## 验收映射

- 定位器优先级、敏感输入和忽略过滤由纯函数表驱动单测覆盖。
- Source Map 栈帧解析覆盖 sourceMappingURL、sources/sourceRoot 和无映射降级。
- 探针安装/卸载覆盖 console.error、window.onerror、unhandledrejection、fetch 500、XHR 400 以及原生行为透传。
- 胶囊状态和全部 px 样式通过源码静态断言与 Chromium E2E 覆盖。E2E 页面设置非默认根字号，点击网页控件并制造 console.error 与 500 请求后，从 IndexedDB 读取事件并验证坐标、locator、source hint、timestamp 和 error detail。

# Walkthrough Lens 产品升级验收记录

验收日期为 2026-12-02。实施基线为 `d8b1413`。验证环境为 Windows 11 与 Chromium for Testing 159.0.8154.6。各批门禁和 SHA 记录在 [进度台账](superpowers/plans/2026-12-01-product-hardening.progress.md)。

## 强制真机验收

| 检查 | 已观察到的结果 | 证据 |
| --- | --- | --- |
| 流式首包、停止与断线 | 独立 Windows Chromium 进程，无 DevTools 或 CDP 连接。最终构建在服务端静默 35,241 ms 后收到两次正文增量和思考增量。主动停止和断开 Port 均关闭上游连接，重试完成。 | [流式 JSON](verification/product-hardening/batch6-native-stream.json) · [复现](../e2e/75-native-stream.spec.ts) |
| Windows 应用窗口 | 可见选窗页选择独立 WinForms 窗口。分辨率 982 × 616，写入三个 AV 分片。正常回放后分别定位到 1,800 和 6,798 ms，同一素材的截图匹配红、蓝场景。 | [选窗 JSON](verification/product-hardening/batch6-native-application-window.json) · [复现](../e2e/15-native-window.spec.ts) |
| 马赛克与导出 | 编辑器验证双 Canvas 与合成像素。ZIP 用同一截图 ID 的合成 PNG，离线 HTML 图像 bytes 与 ZIP 一致。默认剪贴板为 IMG 路径，显式选项生成 Base64。 | [编辑器](../e2e/65-screenshot-editor.spec.ts) · [导出](../e2e/80-stage6-export.spec.ts) |
| 一键整理与多轮 | Windows Chromium 实录使用保存的本地 HTTP ASR 和视觉模型。验证四步进度、探针与路径、键盘审核、语音、流式对话、文档版本、ZIP 引用及同会话手动抽帧。 | [工作台](../e2e/70-stage5-workbench.spec.ts) |
| 真实 BYOK | 真实模型列表包含 `glm-5.4`。扩展经受信 Background Port 向用户指定的兼容端点发送一次有输出上限的合成 PNG 请求。HTTP 200，收到 38 次文本增量，持久化正文同时匹配截图颜色和合成转写。 | [真实模型 JSON](verification/product-hardening/batch6-live-byok.json) · [复现](../e2e/90-live-byok.spec.ts) |
| 本地 WebGPU Whisper | 120 秒中英双语样本产生 12 段转写和四张关键帧。复测使用本轮下载的八条缓存记录，断网重跑的文稿与帧时间一致，清理后 48 个原分片仍在。首次网络下载在本机耗时约 331 秒，现分别展示下载和转写进度，并在停滞时提示可切换云端。 | [本地实测 JSON](verification/product-hardening/batch6-local-whisper.json) · [复现](../e2e/50-stage4-processing.spec.ts) |

## 用户规格对照

| 规格 | 验证方式 |
| --- | --- |
| §0 通用引擎和界面 | 用真实录制验证五个整理意图、模型及模板标签、能力和 Headers 表单、截图引用及流式回合。查看作用域下的组件布局和视觉记录。 |
| §1 六个问题 | Transport 和服务级用例覆盖实际附件索引、补帧、原生工具回合、异步错误与中止。浏览器实测 SSE。v2→v3、同 ID 标注、重抽保留马赛克、轻量剪贴板、归档像素和离线灯箱由单测和 E2E 覆盖。 |
| §2 数据和设置 | 构建断言检查真实清单及选项页、快捷键和选窗页。装配测试覆盖选麦、默认回退、保留期限和就绪消息。真实 Chromium 验证录制与设置。 |
| §3 四个界面 | Popup 倒计时和输入、胶囊暂停及导航续挂、主题与窄宽布局、工作台四视图与截图编辑分别有浏览器证据。本地字幕默认仅在环境支持时展示真实结果。 |
| §4 六批验收 | [进度台账](superpowers/plans/2026-12-01-product-hardening.progress.md) 记录各批 RED、GREEN、门禁和提交。 |

## 新旧界面

旧版截图使用冻结基线重新构建，并在 Windows Chromium 采集。五组旧版亮暗截图字节一致，旧 UI 对系统主题无响应。[基线截图清单](verification/product-hardening/baseline-captures.json)

| 界面 | 旧版 | 更新后 |
| --- | --- | --- |
| Popup 360px | [旧版](verification/product-hardening/baseline-popup-light-360.png) | [亮色 360px](verification/product-hardening/batch3-popup-light-360.png) · [暗色 320px](verification/product-hardening/batch3-popup-dark-320.png) |
| 录制胶囊 | [旧版 1280px](verification/product-hardening/baseline-capsule-light-1280.png) | [录制态 320px](verification/product-hardening/batch3-capsule-recording-320.png) · [暂停态 1280px](verification/product-hardening/batch3-capsule-paused-1280.png) |
| 设置 | [旧版 360px](verification/product-hardening/baseline-options-models-light-360.png) · [旧版 1168px](verification/product-hardening/baseline-options-models-light-1168.png) | [模型](verification/product-hardening/batch4-options-models-light-1168.png) · [ASR](verification/product-hardening/batch4-options-asr-dark-1168.png) · [隐私](verification/product-hardening/batch4-options-privacy-light-360.png) · [模板](verification/product-hardening/batch4-options-templates-dark-360.png) |
| 侧栏 | [旧版 320px](verification/product-hardening/baseline-workbench-light-320.png) · [旧版 400px](verification/product-hardening/baseline-workbench-dark-400.png) | [事项 320px](verification/product-hardening/batch5-sidepanel-checklist-320-light.png) · [文档 400px](verification/product-hardening/batch5-sidepanel-document-400-dark.png) · [对话 320px](verification/product-hardening/batch5-sidepanel-chat-320-light.png) · [时间轴 400px](verification/product-hardening/batch5-sidepanel-timeline-400-dark.png) |
| 编辑器 | 见旧版工作台 | [亮色 360px](verification/product-hardening/batch2-screenshot-editor-light-360.png) · [暗色 320px](verification/product-hardening/batch2-screenshot-editor-dark-320.png) |

工作台对比使用同一订单场景，旧版为英文合成内容，新版为中文合成内容。Visual Verdict 结合窄宽截屏、可访问名称、布局溢出和实际文字对比度验证。

## Tested

- `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm license:check`、`pnpm test:coverage`、`pnpm test:e2e` 和 `pnpm zip` 均退出 0。65 个文件共 677 个单测，默认 Chromium E2E 24/24，另有真实 BYOK 和本地 Whisper 两个专项通过。许可门禁核验 181 个运行时依赖。
- 核心行覆盖率为 `src/shared` 97.99%（244/249）、`src/ai` 92.94%（158/170）、`src/state` 100%（29/29）。均高于 85% 门禁。
- 本地 HTTP fixture 验证 ASR、Gemini 和 OpenAI-Compatible 格式、模型工具、错误和延迟。真实 Chromium 执行录制、分片、回放、抽帧、交互和导出。真实请求只使用合成内容。

## 交付

| 产物 | 路径或校验 |
| --- | --- |
| 解包扩展 | [`.output/chrome-mv3/`](../.output/chrome-mv3/) |
| 发布 ZIP | [`walkthrough-lens-0.1.0-chrome.zip`](../.output/walkthrough-lens-0.1.0-chrome.zip)，7,264,857 bytes。[SHA-256](../.output/walkthrough-lens-0.1.0-chrome.zip.sha256) |
| 样本导出 | [`walkthrough-handoff.zip`](verification/product-hardening/walkthrough-handoff.zip) · [`walkthrough-report.html`](verification/product-hardening/walkthrough-report.html) |

发布包的 40 个文件通过 CRC32，且与最新构建逐字节一致。解包后在 Windows Chromium 159 实际加载五个可见入口，无页面异常。SHA-256 为 `534b8b76c22ef441a3fb6998c368c8b11f8d9ac4131d1c06205181a981afabcf`。[发布包验证 JSON](verification/product-hardening/batch6-release-package.json)

## Not-tested

- macOS 未实测，本轮使用 Windows 11。
- 外部实测覆盖用户提供的 GLM-5.4。其他云厂商的账户、付费配额和原生视频服务采用协议 fixture 验证。
- Web Speech 使用本地识别协议夹具验证注入和隐藏行为。此环境未验证已安装语言包的语音识别准确性。

# Stage 2 手动验收清单（真实 Chrome 环境）

> 自动化已覆盖：状态机 58 用例、协议 17、恢复 7、引擎 8、分片 12、router 8、mic 4（套件 224）。
> 本清单覆盖浏览器绑定薄层（AudioContext 管线、真实 MediaRecorder、tabCapture/getDisplayMedia、
> SW 手动重启），需在 `chrome://extensions` 加载 `.output/chrome-mv3` 实测。

## 准备

1. `pnpm build` → Chrome `chrome://extensions` → 开发者模式 → 加载已解压 → 选 `.output/chrome-mv3`。
2. 准备一个会发声的网页（如 YouTube 视频）作被走查页。

## R16 spike（模式 B 主路径验证，最先做）

- [ ] 点工具栏图标 → 「录制桌面窗口/全屏」→ **预期：Chrome 屏幕选择器弹出**（offscreen 内 getDisplayMedia）。
- [ ] 选择「Chrome 标签页/窗口/整个屏幕」任一 → 录制开始。
- [ ] 若选择器未弹出（Chrome 限制 offscreen 触发）：记录现象，改用回退方案（在 permissions 引导页
      取流就地录制）——此为 RFC R16 预留分支，触发时回到计划补充实现。

## 验收 1：双音轨录制 1 分钟 + 暂停继续 + 回放（用户验收标准 §2）

- [ ] 打开含音频网页 → 工具栏 → 「录制当前标签页」。
- [ ] **预期**：自动打开权限引导页（首次）→ 授予麦克风 → 录制开始（popup 状态 recording）。
- [ ] 录制期间确认：网页声音**不被静音**（tab 音频直通 destination）。
- [ ] 中途「暂停」→ 喝口水 → 「继续」（popup）。
- [ ] 持续 1 分钟以上 → 「完成」。
- [ ] Side Panel 打开 → 历史会话出现该会话（时长 ≈ 有效录制时长，暂停段不计）→ 点「播放」。
- [ ] **预期**：回放视频音画同步（网页声音 + 讲解人声混合），可拖动进度条。
- [ ] DevTools → Application → IndexedDB → `walkthrough-lens` → mediaChunks：分片 ≥12 条（5s/片），
      track 字段含 `av` 与 `mic` 两轨。

## 验收 2：SW 手动重启恢复（用户验收标准 §3）

- [ ] 开始一次新录制（标签页模式）。
- [ ] 录制约 30 秒后：`chrome://extensions` → Walkthrough Lens 卡片 → 「Service Worker」链接点击
      （触发重启；或 devtools 断开）。
- [ ] **预期**：录制不中断（引擎在 offscreen，SW 重启不影响）。
- [ ] 再录 30 秒 → 「完成」→ Side Panel 播放完整 60 秒回放（前 30 秒 + 后 30 秒均在）。
- [ ] 进阶（模拟 offscreen 被杀）：录制中 `chrome://extensions` → 扩展「检查视图 offscreen.html」
      关闭该文档 → 点「完成」→ **预期**：SW 冷启动 reconcile 走 salvage，已录分片保留可回放。

## 验收 3：取消彻底释放（用户验收标准 §4）

- [ ] 开始录制 20 秒 → 「取消」。
- [ ] **预期**：popup 状态 cancelled；IndexedDB mediaChunks 该会话分片为 0；
      offscreen 文档关闭（chrome://extensions 检查视图不再显示 offscreen.html 或已刷新）。

## 已知限制（本 Stage 范围外）

- 暂停/继续的 popup 状态刷新依赖手动点状态按钮（胶囊 UI 在 Stage 3）。
- 回放为分片顺序拼接（WebM concat），极长录制的 seek 精度受限于 MediaRecorder 分片边界。
- 模式 B 的帧率固定 15fps（RFC §5.8 规格）。

# Stage 4 验收

## 使用

1. 录制完成后，在 Side Panel 的历史会话中选择「处理录制」。
2. 选择「独立云端配置」「复用主模型连接」或「本地 Whisper」。复用时可在扩展设置中保存主模型端点与密钥，再在 Side Panel 指定该端点支持的转写模型 ID。
3. 选择「开始处理」。云端配置需要端点域名授权。发生错误后可修改服务、模型或转写方式，再次处理同一会话。
4. 查看转写时间、关键帧与「原图」下载。选择 2×2 或 3×2 后生成故事板。
5. 本地 Whisper 首次下载权重，后续从扩展缓存加载。「清空模型缓存」只删除模型缓存。

文本脱敏开关默认开启，覆盖发往云端 ASR 的文本提示。云端转写会发送独立麦克风音轨。本地 Whisper 支持完全离线推理，首次准备模型文件需要网络。

## 可复现检查

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm test:coverage
pnpm license:check
pnpm build
pnpm test:e2e
```

Chromium 夹具测试使用 PATH 中带 VP9 和 Opus 编码支持的 FFmpeg。它生成 120 秒 WebM，注入点击、打点、控制台错误和 HTTP 500 事件。HTTP 模拟服务覆盖端点失败后的重试、OpenAI-Compatible 时间戳、智谱 WAV 分片和主模型密钥复用。测试对 48 个原始分片逐一比较 SHA-256。

如需跑真实本地推理，准备一份带中英口述的两分钟 WAV。当前测试布局在第 15.7 秒注入点击，请在该时间附近放置一段口述。首次需要 Hugging Face 模型下载网络，后续测试通过 Chromium 模拟断网再跑一遍。

```powershell
$env:WL_STAGE4_SPEECH_WAV = (Resolve-Path '.omx/stage4-evidence/bilingual-120s-source.wav').Path
pnpm test:e2e e2e/50-stage4-processing.spec.ts --output .omx/stage4-verified
```

本次语音夹具使用 Windows Microsoft Huihui Desktop 与 Microsoft Zira Desktop 生成。中文在 4、28、56、94 秒开始，英文在 15、39、72、112 秒开始。扩展的本地推理测试使用从该 WAV 编码的独立麦克风 WebM 轨。

## 服务能力

- OpenAI Whisper 和 Groq Whisper 优先请求 `verbose_json`、段落和词级时间戳。兼容端点明确拒绝该格式时，以同一配置重试 JSON。
- 智谱 GLM-ASR 使用最长 29 秒的 WAV 分片，普通 JSON 文本按分片时间范围展示。 [智谱语音转文本](https://docs.bigmodel.cn/api-reference/模型-api/语音转文本)
- Gemini Transcribe 通过 Files 和 Interactions API 请求原生词级时间标注，结束时尝试删除临时文件。通用 Gemini 音频模型的文本使用分片范围。 [Gemini Transcribe](https://ai.google.dev/gemini-api/docs/transcribe)
- Background 单次云端请求限时 25 秒，超时、限速及服务端错误在同一端点按 500 毫秒、1 秒退避。 [Chrome Service Worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

## 2026-11-30 验收记录

- `pnpm test` 与 `pnpm test:coverage` 各通过 444 项。核心目录覆盖率门禁通过。lint、类型检查、扩展构建与 165 项运行时依赖许可检查通过。最终常规 Chromium 套件 13 项通过，另有一次真实本地推理验收通过。
- 真机 Chromium 本地推理使用 WebGPU。120 秒中英合成录屏生成 12 个转写段落、64 个词级时间戳、4 张关键帧，帧时间分别为 00:05、00:15.7、00:29 和 00:41。模拟断网后再次处理，转写文本与帧时间一致。清除 7 个文件所在的模型缓存后仍保留 48 个原始分片。Whisper Tiny 在合成样本中存在术语识别误差。 [本地推理记录](../.omx/stage4-evidence/local-whisper-evidence.json)
- 模拟云端在 HTTP 401 后切换端点，恢复生成 5 个转写段落和 4 张帧，随后完成 116 秒位置的按需补帧。故事板尺寸为 1336×872，输入原帧为 1360×768 PNG，模型图长边为 1280px WebP。主模型复用使用设置中保存的凭据完成请求。 [测试故事板](../.omx/stage4-evidence/stage-4-storyboard.webp)
- 360px 侧栏和设置页验证无横向溢出。侧栏截图确认网格标签在同一行，故事板编号、时间、点击圈与元素边框可辨认。 [侧栏截图](../.omx/stage4-evidence/stage-4-side-panel.png) · [设置页截图](../.omx/stage4-evidence/model-profile-settings-narrow.png)
- 外部云 API 的协议通过模拟请求与响应验证。本次实测覆盖了本地模型下载与推理，云服务实测需要相应服务的有效凭据。

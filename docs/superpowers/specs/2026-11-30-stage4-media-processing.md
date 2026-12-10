# Stage 4 媒体处理设计

录制完成后，Side Panel 提供显式处理入口。可选择本地转写、独立云端配置或复用设置页保存的主模型连接。Background 代理云端请求并仅上传独立麦克风轨。智谱将转码后的 WAV 按 29 秒切分，Gemini 使用兼容的 WAV。OpenAI-Compatible 优先请求词级与段落时间戳，Gemini Transcribe 从 API 返回的词级标注重建段落。仅返回文本的 Provider 使用整段音频范围展示。

Offscreen 负责语音解码、Whisper Worker 和视频寻址。Worker 以 16kHz PCM 检测语音区间，按区间识别语言，优先 WebGPU，初始化或推理失败时回落 WASM。运行时随扩展打包，模型权重首次使用时缓存，可从 Side Panel 清理。失败重试读取相同原始分片，成功后事务替换派生结果。

关键帧依次考虑人工事件、错误、语音期间交互、桌面场景变化和语音中点。候选在 1.5 秒内合并。自动帧以每分钟 6 张为目标，留有多个同优先级候选时沿全程选取。原图为全尺寸 PNG，模型图为带标注的长边 1280px 以内 WebP。故事板支持 2×2 和 3×2，最后一张可使用部分格子。补帧按媒体时间寻址，在 Offscreen 中落库并以截图 ID 引用。

隐私开关控制云端请求中的用户文本。本地转写的网络操作只用于首次获取模型资产，推理输入为本地 PCM。

接口依据见 [OpenAI 语音转写](https://platform.openai.com/docs/guides/speech-to-text)、[Groq 语音转写](https://console.groq.com/docs/speech-to-text)、[智谱语音转文本](https://docs.bigmodel.cn/api-reference/模型-api/语音转文本)、[Gemini Transcribe](https://ai.google.dev/gemini-api/docs/transcribe) 和 [Transformers.js ASR](https://huggingface.co/docs/transformers.js/api/pipelines)。

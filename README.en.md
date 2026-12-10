<div align="center">

# 🔍 Walkthrough Lens

**Screen-record your walkthroughs, narrate as you go — get an annotated, reproducible step-by-step report.**

*录屏走查 → 带标注截图与复现步骤的 AI 工作清单。*

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/q2805187159/Walkthrough-Lens/actions/workflows/ci.yml/badge.svg)](https://github.com/q2805187159/Walkthrough-Lens/actions/workflows/ci.yml)
[![Chrome](https://img.shields.io/badge/Chrome-116%2B-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tests](https://img.shields.io/badge/Tests-Vitest%20%2B%20Playwright-6E9F18?logo=vitest&logoColor=white)](#-development)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#-contributing)

[简体中文](README.md) | **English**

Walkthrough Lens is a pure client-side Chromium extension (MV3) with no backend: record a walkthrough of any webpage or desktop app while narrating out loud, and it automatically assembles your narration, key frames, and in-page clues into a checklist with annotated screenshots, reproduction steps, and suspected code locations. Your model keys stay yours (BYOK).

</div>

---

## ✨ Why Walkthrough Lens

Filing a bug, verifying a feature, writing an SOP, or compiling a competitive UX review always ends the same way: record a video, then spend another hour writing the document. Walkthrough Lens merges the two steps into one:

```
 🎙️ Record + Narrate        🤖 AI Assembly              📋 Deliver
┌──────────────┐   ┌───────────────────┐   ┌──────────────────┐
│ Floating pill │ → │ Transcription +    │ → │ Markdown / ZIP /   │
│ Hotkey-driven │   │ key frames + clues │   │ HTML reports with  │
│ workflow      │   │ smart multimodal   │   │ annotated shots    │
└──────────────┘   └───────────────────┘   └──────────────────┘
```

**30-second live demo** (real recording pipeline: popup launch → floating-pill marks → auto processing → workbench report):

![Walkthrough Lens live demo: record a walkthrough and assemble an annotated report](docs/media/demo-recording.gif)

## 🌟 Key Features

- **🎥 Floating pill + keyboard-first flow** — never leave the page you are testing: the floating pill controls record/pause/mark, with global hotkeys `Alt+Shift+R / P / M`.
- **🗣️ Narration transcribed automatically** — cloud ASR (OpenAI Whisper, Groq, Zhipu GLM-ASR, Gemini Audio with word-level timestamps) switchable with **local WebGPU Whisper** (`@huggingface/transformers`, works offline).
- **🧠 Four-tier multimodal routing** — picks a path that matches your model's abilities: native video → key-frame images → transcript text → plain-text fallback. One recording, useful output on any model.
- **🤖 Multi-turn Agent workbench** — refine output through conversation; real token accounting, automatic context compaction, checkpoint recovery, and upstream retry keep long tasks alive.
- **🔬 Read-only page probes** — React/Vue component-tree lookup, console errors, and network events. Checklist items distinguish "probe-verified" from "AI-inferred" code locations.
- **🛡️ Privacy built in** — keys stay local; every AI request is proxied by the Background worker straight to your configured endpoint; exports are scanned locally for passwords, Bearer tokens, JWTs, and API keys; no server, no telemetry.
- **📦 Three delivery channels** — copy Markdown, download a delivery ZIP (`REPORT.md` + `data.json` + `screenshots/`), or a single-file offline HTML report; output templates support JSON import/export and custom editing.
- **🔌 BYOK with ten official presets** — Zhipu GLM, Gemini, OpenAI, xAI Grok, DeepSeek, Qwen (DashScope), SiliconFlow, OpenRouter, and local Ollama fill in with one click; any OpenAI-compatible endpoint works out of the box.

## 🏗️ Architecture at a Glance

Six cooperating MV3 contexts. All AI requests go through the Service Worker proxy — content scripts never touch keys:

```mermaid
flowchart TB
    subgraph Page["Web page / Desktop app"]
        L3["L3 Floating pill<br/>capsule.content · event capture"]
        L4["L4 Read-only probe<br/>probe.content · MAIN world"]
    end
    subgraph Extension["Walkthrough Lens extension"]
        L1["L1 Background SW<br/>state machine · BYOK proxy"]
        L2["L2 Offscreen document<br/>MediaRecorder · ASR engine"]
        L5["L5 Side Panel workbench<br/>multi-turn agent · review & export"]
        L6[("L6 IndexedDB<br/>chunks · frames · sessions")]
    end
    User(["User narration + actions"]) --> L3
    L3 --> L1
    L1 --> L2
    L2 --> L6
    L4 -.read-only capture.-> Page
    L4 --> L1
    L1 -- "transcript / frames / video (routed by tier)" --> AI(["Your model endpoint"])
    L6 --> L5
    AI --> L5
    L5 --> Out(["Markdown · ZIP · HTML"])
```

- **Key isolation** — keys live only in the extension's local configuration and are proxied through L1; content scripts (L3/L4) have zero access.
- **Least privilege** — no site is pre-authorized; saving an endpoint URL requests `chrome.permissions` for that origin only, dynamically.
- **Crash resilience** — media chunks are written to IndexedDB every 5000 ms (`timeslice`), so sessions survive Service Worker eviction with cold-start recovery.

## 🚀 Getting Started

### Requirements

| Dependency | Version |
|---|---|
| Chrome / Edge (Chromium) | ≥ 116 (tabCapture × offscreen; Side Panel needs 114+) |
| Node.js (build only) | ≥ 22 |
| pnpm | ≥ 9 |

### Build and install

```bash
pnpm install
pnpm build     # produces .output/chrome-mv3
pnpm zip       # optional: .output/walkthrough-lens-<version>-chrome.zip
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `.output/chrome-mv3` directory (or unzip the release ZIP and select the folder containing `manifest.json`).
3. Click the Walkthrough Lens toolbar icon, pick a recording mode, or open the Side Panel workbench.

> See the [official Chrome guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) for details.

### Your first walkthrough in three minutes

1. **Configure a model** — extension details page → **Extension options** (also reachable from the Side Panel processing area).
2. **Pick a preset, paste your key** — choose a provider under quick presets, enter your API key, click **Save connection**, then run **Test connectivity** (or **Fetch model list** to verify model IDs).
3. **Record** — open the pill on the target page, narrate as you operate, and press `Alt+Shift+M` to mark key moments.
4. **Assemble** — back in the Side Panel's **Agent chat** area, click **Generate polished report** (one click), or simply describe your intent in the chat box; use **Re-transcribe** in the raw-assets drawer if you need different transcription.
5. **Review & export** — confirm or edit items with keyboard shortcuts, then copy Markdown (`Ctrl+Shift+C` while the workbench is focused) or download a delivery package.

## 🔌 Model Configuration (BYOK)

Ten official presets ship built in; after saving you can pull the model list to verify IDs. Every preset is editable, and any OpenAI-compatible endpoint (self-hosted relay, corporate gateway, …) works the same way:

| Provider | Preset | Protocol |
|---|---|---|
| Zhipu AI | GLM-4.6V · GLM-5V-Turbo | OpenAI-Compatible |
| Google | Gemini 3.8 Flash | Gemini native |
| OpenAI | GPT-4o | OpenAI native |
| xAI | Grok | xAI native |
| DeepSeek | DeepSeek Chat | OpenAI-Compatible |
| Alibaba Cloud | Qwen DashScope | OpenAI-Compatible |
| SiliconFlow | SiliconFlow | OpenAI-Compatible |
| OpenRouter | OpenRouter | OpenAI-Compatible |
| Local | Ollama (`localhost:11434`, key optional) | OpenAI-Compatible |

- **Thinking depth** is expressed uniformly as `Default / Off / Low / Medium / High`; the Background worker maps it to native parameters per protocol.
- **Transcription** is configured independently: reuse the main model, use a separate cloud ASR, or go fully local with WebGPU Whisper.
- API keys are stored only in your browser's local configuration; the extension ships no keys and reports nothing.

## 📤 Export & Redaction

| Channel | Contents | Best for |
|---|---|---|
| **Copy Markdown** | Current workbench view, screenshots inlined as Data URLs | Pasting into issues / docs |
| **Delivery ZIP** | `REPORT.md` + `data.json` + `screenshots/` | Archiving, handoff, offline reading |
| **Single-file HTML** | All screenshots embedded, filter items by review status | Sharing with people who install nothing |

Before every copy or download, the extension scans the text **locally** for plaintext passwords, `Bearer` tokens, JWTs, and API-key patterns and asks for confirmation; nothing is uploaded. Screenshots are not pixel-scanned — redact sensitive frames yourself (the built-in screenshot editor supports mosaic).

## 🔐 Privacy & Data Boundaries

- **Local first** — recording chunks, key frames, transcripts, and reports all live in your browser's IndexedDB. No third-party server in the middle.
- **Sent only on your command** — audio, text, frames (or native video, when you explicitly enable it) go to **your own configured endpoint** only when you start processing or AI assembly.
- **No backend** — a pure client-side extension: no server, no accounts, no telemetry.
- **Export guardrails** — local redaction scan plus explicit confirmation before anything leaves your machine.

## 🛠️ Development

```bash
pnpm dev            # WXT dev mode (hot reload)
pnpm lint           # ESLint static checks
pnpm typecheck      # tsc --noEmit
pnpm test           # Vitest unit tests (TDD red-green)
pnpm test:e2e       # Playwright on-device e2e: loads the extension with real MediaRecorder/IndexedDB
pnpm build          # wxt build + content-level bundle assertions
pnpm license:check  # dependency license audit (GPL-free whitelist)
```

**Engineering conventions**

- **Hard TDD gate** — behavior changes start with a failing test; core branches in `src/ai/`, `src/state/`, `src/report/`, and `src/shared/` hold ≥ 85% line coverage (c8).
- **Gates before commit** — `lint && typecheck && test` are enforced by a pre-commit hook; `build` and `license:check` are enforced by CI on push/PR; run `test:e2e` locally before submitting.
- **Conventional Commits** — `feat:` / `fix:` / `docs:` / `test:` / `refactor:` / `chore:` / `build:`.
- **Testable wiring** — cross-context assembly lives in injectable wiring layers that run end-to-end in Node with fake bindings.

**Repository layout**

```
├── entrypoints/        # WXT entries: background / capsule.content / probe.content / offscreen / sidepanel / options / popup / permissions
├── src/
│   ├── shared/         # protocol envelopes · pure helpers (license checks, …)
│   ├── storage/        # IndexedDB wrapper · model profiles
│   ├── state/          # recorder state machine · snapshot persistence
│   ├── media/          # recording engine · audio pipeline · offscreen wiring
│   ├── asr/            # cloud ASR · local Whisper worker · timestamps
│   ├── privacy/        # pre-export local redaction
│   ├── background/     # SW wiring · message router · recovery
│   ├── ai/             # output templates · multimodal routing engine · agent
│   └── types/          # zod core data contracts
├── tests/              # Vitest unit tests (multi-context message routing simulation)
├── e2e/                # Playwright on-device e2e
└── scripts/            # gate scripts (license-check / verify-build)
```

## ❓ FAQ

<details>
<summary><b>How is this different from a normal screen recorder?</b></summary>

A screen recorder gives you a video. Walkthrough Lens captures narration, page events, and component clues while you record, and produces an **actionable checklist**: each item carries an annotated screenshot, reproduction steps, and suspected code locations, labeled "probe-verified" or "AI-inferred".
</details>

<details>
<summary><b>Where are my API keys and recordings stored?</b></summary>

Everything stays local: keys in the extension's local configuration, media and text data in your browser's IndexedDB. AI requests go from the Background worker straight to your configured endpoint — the project runs no server at all.
</details>

<details>
<summary><b>Which browsers are supported?</b></summary>

Any Chromium ≥ 116 browser (Chrome, Edge, …). The extension relies on MV3 Offscreen and Side Panel APIs; Firefox is not supported yet.
</details>

<details>
<summary><b>Does it require internet access?</b></summary>

No. Transcription can use local WebGPU Whisper and assembly can use a local Ollama model, so intranet/offline environments work end to end. Cloud channels are faster and more accurate — pick per task.
</details>

<details>
<summary><b>Will my screen recording be uploaded?</b></summary>

Never automatically. The default path sends key-frame screenshots plus transcript text; a recording itself only goes to your own model endpoint if you use a native-video-capable model and explicitly enable that option. A local redaction scan guards exports too.
</details>

<details>
<summary><b>Can it record desktop applications?</b></summary>

Yes. Tab recording works on all platforms; Windows desktop capture uses a trusted visible capture window, with a dedicated path for full-screen scenarios. macOS desktop mode is still being refined.
</details>

<details>
<summary><b>Why don't screenshots show in my exported Markdown?</b></summary>

The copy channel inlines screenshots as PNG Data URLs, and not every Markdown renderer displays them. If images don't render, use the delivery ZIP or the single-file HTML instead.
</details>

## 🗺️ Roadmap

- [ ] Publish to the Chrome Web Store for one-click install
- [ ] More output templates and community template sharing
- [ ] Probe framework expansion (Svelte / Angular evaluation)
- [ ] macOS desktop recording mode

Ideas? [Open an issue](../../issues) to discuss.

## 🤝 Contributing

PRs welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for the full flow and gates: fork → branch → change (behavior changes need a test first) → `pnpm lint && pnpm typecheck && pnpm test` green → commit (Conventional Commits) → pull request. For larger changes, please open an issue first to align on direction. Report security vulnerabilities privately via [SECURITY.md](SECURITY.md).

## 📄 License

Released under the [MIT License](LICENSE).

## 🙏 Acknowledgements

- [WXT](https://wxt.dev/) · [React](https://react.dev/) · [Tailwind CSS](https://tailwindcss.com/) — extension framework & UI
- [pi-agent-core / pi-ai](https://github.com/earendil-works) — agent runtime
- [Transformers.js](https://github.com/huggingface/transformers.js/) — local WebGPU Whisper
- [idb](https://github.com/jakearchibald/idb) · [zod](https://zod.dev/) · [lucide](https://lucide.dev/) · [JSZip](https://stuk.github.io/jszip/) · [DOMPurify](https://github.com/cure53/DOMPurify) · [marked](https://marked.js.org/)

The interaction paradigm draws inspiration from Blurt's "narrate while recording" concept; this project is an independent implementation with zero code reuse.

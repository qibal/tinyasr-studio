<p align="center">
  <img src="assets/icon.svg" alt="TinyASR Studio Logo" width="96" height="96">
</p>

# TinyASR Studio

A lightweight Windows desktop GUI for [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) — local, offline-capable speech-to-text powered by **Python + pywebview (Edge WebView2)** and **multi-threaded WebAssembly**.

No Rust/Cargo build required. No Electron bloat. Runs locally on CPU via WebAssembly SIMD (no GPU backend exists in `tinyasr`).

## Features

- **Floating or Normal Window:** Toggle always-on-top floating mode above other apps, or switch back to a normal desktop window.
- **Smooth Dragging & Resizing:** Drag from the title bar (full mode) or grip/text area (mini mode). Resize from the bottom-right corner in full mode.
- **Two Window Modes:**
  - **Mini Pill Mode (`496×72`):** Compact floating bar with Record/Stop, mini audio meter, live preview, **Clear**, Copy, Pin, and Expand. Double-click to expand.
  - **Full Studio Mode:** Spacious transcript view, live VU meter, drag-and-drop audio/video transcription, click-a-word audio playback, timestamps, export (**TXT / SRT / WAV**), searchable local history, and a language model manager.
- **Opacity Control:** Adjust window transparency from `65%` to `100%`.
- **Global Hotkey:** Press `Ctrl+Alt+Space` from any app to start/stop recording.
- **Auto-Paste (Optional):** Automatically copy and paste (`Ctrl+V`) the final transcript into the previously focused app when recording stops.
- **On-Demand Offline Models:** Core helper files (`silero_vad.onnx`, `tinypar.tpar`, `tinylid.bin`) and language models (`id-ms.tzf`, `en-ru-uk.tzf`, `ja.tzf`, `ko.tzf`, `zh.tzf`, and more) are downloaded from [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) on first use and cached locally in `models/`.

## Hardware Note (CPU vs GPU)

`dkaraush/tinyasr` is a zero-dependency **CPU SIMD** library (AVX2/AVX-512/NEON and WASM SIMD128/Relaxed SIMD). It does **not** include CUDA, Vulkan, DirectML, or WebGPU acceleration. Models are quantized INT4 (~30–38 MB each), designed to run fast and lightly on CPU threads.

## Quick Start

### Portable EXE (Windows 10/11)
Download `TinyASR-Studio.exe` from the Releases page and run it. No installation required. On first run, it downloads the small helper files (~6.5 MB) and lets you download your preferred language model (~31–38 MB) into the `models/` folder beside the EXE.

### From Source
1. Ensure Python 3.10+ and Microsoft Edge WebView2 Runtime are installed (preinstalled on Windows 10/11).
2. Install dependency:
   ```powershell
   pip install -r requirements.txt
   ```
3. Run:
   ```powershell
   python app.py
   ```
   (Use `--debug` to open WebView2 DevTools.)

### Build Portable EXE
```powershell
pip install pyinstaller
build_exe.bat
```
Output: `dist\TinyASR-Studio.exe`.

## License & Credits

- App wrapper & UI: Apache-2.0
- Speech recognition engine & WASM builds: [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) (Apache-2.0)
- Pretrained quantized models: [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR)

# Changelog

All notable changes to this project will be documented in this file.

## [1.3.0] - 2026-12-22

### Added
- Native **OpenCode v2** plugin adapter (`src/v2.ts`) exported as `default` (`{ id: "opencode-vision-bridge", setup }`).
- Intercepts OpenCode v2 `media` parts (`bytes`, `base64`, `url`), `tool-result` `content` `file` parts, v1 `file` parts, and inline `data:image/...;base64,...` strings across `session.hook("prompt")`, `session.hook("context")`, and `tool.hook("execute.after")`.
- Registers `vision_ask`, `vision_list_images`, `vision_strip_images`, and `/strip-images` natively via `ctx.tool.transform` and `ctx.command.transform` with plain JSON Schema (zero runtime dependencies).
- Keeps `VisionBridgePlugin` and `createVisionBridgePlugin` exported for OpenCode v1 compatibility.

## [1.2.1] - 2026-12-22

### Fixed
- OpenCode v2 compatibility: exported `id` and `server` alongside the default export so OpenCode v2 discovers and displays `opencode-vision-bridge` when registered by directory path in `"plugins"`.
- Added optional local config file loading from `~/.config/opencode/vision-bridge.json` (or `OPENCODE_VISION_CONFIG`) so OpenCode v2 string-only `"plugins"` entries work cleanly without putting API keys inside `opencode.json`.

## [1.2.0] - 2026-12-22

### Added
- Automatic image resolution downscaling (`src/image-resize.ts`) using built-in `sips` on macOS (with ImageMagick fallback on Linux/other platforms) so full-resolution screenshots are never pumped straight into the vision model.
- New options: `maxImageDimension` (default `1280`, env `OPENCODE_VISION_MAX_DIMENSION`), `imageQuality` (default `85`, env `OPENCODE_VISION_IMAGE_QUALITY`), and `convertLargePngToJpeg` (default `true`, env `OPENCODE_VISION_CONVERT_LARGE_PNG_TO_JPEG`).
- Skips tiny images (<16 KB), GIFs, and SVGs safely, and falls back to the original image if resizing fails.

## [1.1.0] - 2026-12-22

### Added
- Optional **`/strip-images`** slash command (and `/strip-images all`) to silently strip historical images from the current chat or all chats without sending them to the vision model.
- **`vision_strip_images`** tool for triggering session/all image stripping directly from the main model.
- **`maxAutoDescribePerTurn`** (default `3`, env `OPENCODE_VISION_MAX_AUTO_DESCRIBE_PER_TURN`) so opening old chats with many images never floods the vision model at once. Newest images are auto-described first; older images are still stripped and assigned an `img_N` ID for on-demand `vision_ask` inspection.
- Automatic retry with backoff on transient HTTP `429` / `503` responses (e.g. Google AI Studio high-demand spikes).

## [1.0.0] - 2026-12-22

### Added
- Initial release of `opencode-vision-bridge`.
- Intercepts images from chat attachments (`chat.message`), inline `data:image/...;base64,...` strings in MCP/shell outputs (`tool.execute.after`), `read` image file reads, and `tool` result `state.attachments` (`experimental.chat.messages.transform`).
- Dedicated, isolated vision client supporting Google AI Studio / Gemini (`gemma-4-26b-a4b-it`, `gemini-2.5-flash`, etc.), OpenAI-compatible APIs (OpenAI, OpenRouter, Ollama `/v1`, LM Studio, vLLM, llama.cpp), and Anthropic.
- Zero-bloat vision calls: sends only the tiny vision system instruction, the image(s), and the prompt — never OpenCode's system prompt, MCP servers, tools, or chat history.
- Session-scoped `ImageStore` with SHA-256 deduplication, in-flight summary promise deduplication, configurable eviction, and cleanup on `session.deleted`.
- Custom tools for the main model: `vision_ask` (targeted follow-up Q&A on captured image IDs, local file paths, or URLs) and `vision_list_images`.
- Safe fallback: even if the vision model is unconfigured or errors out, raw image bytes are still stripped before reaching the main model.
- Unit test suite (`npm test`) covering image detection, caching, provider isolation, hooks, and tool execution.

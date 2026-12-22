# opencode-vision-bridge

An **OpenCode** plugin that intercepts every image heading toward your main model — whether attached in the chat window, returned by an **MCP server**, read via `read`, or emitted as base64 in shell/tool output — and routes it to a **separate, dedicated vision model** instead.

Your main model never sees the raw image bytes. Instead, it receives:
1. A compact `[Image img_1 ...]` reference and an automatic initial description from the vision model.
2. Two tools (`vision_ask` and `vision_list_images`) so it can **talk directly to the vision model** and say *"look closely at the top-right panel and read the exact error code"*.

### Why the vision model stays fast & unburdened
When calling the vision model, this plugin sends **only**:
- A tiny 2-sentence vision instruction (customizable or blank)
- The requested image(s)
- The exact question/prompt from the main model

It does **not** send OpenCode's system prompt, MCP server schemas, tool definitions, or conversation history.

---

## Install & Build

```bash
cd "/Users/simha/Documents/Opencode Plugin"
npm install
npm run build
```

Then register the **plugin directory** (OpenCode v2 requires a directory path, not a single `.js` file) in your `~/.config/opencode/opencode.json` / `opencode.jsonc`:

```json
{
  "plugins": [
    "/Users/simha/Documents/Opencode Plugin"
  ]
}
```

Then configure your vision model in `~/.config/opencode/vision-bridge.json` (local, `chmod 600`, never committed to git):

```json
{
  "provider": "gemini",
  "model": "gemma-4-26b-a4b-it",
  "apiKey": "your_google_ai_studio_api_key_here",
  "maxAutoDescribePerTurn": 3,
  "maxImageDimension": 1280
}
```

You can also use environment variables (`export GEMINI_API_KEY="..."` or `export OPENCODE_VISION_API_KEY="..."`) or OpenCode v1 tuple syntax (`["...", { ... }]`).

Or drop a re-export file into `~/.config/opencode/plugins/vision-bridge.ts` and configure via environment variables.

---

## Configuration

Every setting can be passed as a plugin option in `opencode.json` or via environment variable:

| Option | Env Variable | Default | Description |
| --- | --- | --- | --- |
| `provider` | `OPENCODE_VISION_PROVIDER` | `"openai"` | `"openai"` (OpenAI, OpenRouter, Ollama `/v1`, LM Studio, vLLM, llama.cpp), `"anthropic"`, or `"gemini"` |
| `baseURL` | `OPENCODE_VISION_BASE_URL` | Provider default | API base URL |
| `apiKey` | `OPENCODE_VISION_API_KEY` | `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | Optional for localhost servers (Ollama, LM Studio, etc.) |
| `model` | `OPENCODE_VISION_MODEL` | `gpt-4o-mini` / `claude-sonnet-4-20250514` / `gemini-2.5-flash` | Vision model ID |
| `autoDescribe` | `OPENCODE_VISION_AUTO_DESCRIBE` | `true` | Automatically generate a brief initial description when an image is intercepted |
| `maxAutoDescribePerTurn` | `OPENCODE_VISION_MAX_AUTO_DESCRIBE_PER_TURN` | `3` | Max newly discovered images auto-described in a single turn (prevents old chats from flooding the vision model) |
| `maxTokens` | `OPENCODE_VISION_MAX_TOKENS` | `1024` | Max output tokens per vision call |
| `temperature` | `OPENCODE_VISION_TEMPERATURE` | `0.1` | Sampling temperature for the vision model |
| `detail` | `OPENCODE_VISION_DETAIL` | `"auto"` | `"low"`, `"high"`, or `"auto"` (OpenAI-compatible APIs) |
| `timeoutMs` | `OPENCODE_VISION_TIMEOUT_MS` | `60000` | Timeout per vision request |
| `maxImagesPerSession` | `OPENCODE_VISION_MAX_IMAGES_PER_SESSION` | `50` | Max cached images per session before oldest are evicted |
| `maxImageDimension` | `OPENCODE_VISION_MAX_DIMENSION` | `1280` | Caps the longest edge (width or height) in pixels before sending to the vision model (`0` disables resizing). Uses built-in `sips` on macOS and ImageMagick elsewhere. |
| `imageQuality` | `OPENCODE_VISION_IMAGE_QUALITY` | `85` | JPEG compression quality (`10`–`100`) when downscaling or compressing large PNGs |
| `convertLargePngToJpeg` | `OPENCODE_VISION_CONVERT_LARGE_PNG_TO_JPEG` | `true` | Automatically converts large PNGs (>512 KB) to JPEG for faster, smaller vision requests |
| `visionSystemPrompt` | `OPENCODE_VISION_SYSTEM_PROMPT` | Short vision prompt | Tiny system instruction sent **only** to the vision model |
| `defaultDescribePrompt` | `OPENCODE_VISION_DEFAULT_PROMPT` | Concise describe prompt | Prompt used for initial auto-description |
| `injectSystemHint` | `OPENCODE_VISION_INJECT_SYSTEM_HINT` | `true` | Appends a 3-line hint to the main model explaining `vision_ask` |
| `captureShellImagePaths` | `OPENCODE_VISION_CAPTURE_SHELL_PATHS` | `false` | If `true`, auto-captures local image file paths printed by shell tools |
| `debug` | `OPENCODE_VISION_DEBUG` | `false` | Logs interception details to stderr |

---

## Provider Examples

**Ollama / LM Studio / llama.cpp (local, no API key needed):**
```json
{
  "provider": "openai",
  "baseURL": "http://localhost:11434/v1",
  "model": "qwen2.5vl:7b"
}
```

**OpenRouter:**
```json
{
  "provider": "openai",
  "baseURL": "https://openrouter.ai/api/v1",
  "apiKey": "sk-or-...",
  "model": "google/gemini-2.5-flash"
}
```

**Anthropic:**
```json
{
  "provider": "anthropic",
  "model": "claude-sonnet-4-20250514"
}
```

**Google AI Studio (Gemma 4 26B A4B — recommended):**
```json
{
  "provider": "gemini",
  "model": "gemma-4-26b-a4b-it"
}
```
Set `GEMINI_API_KEY` (or `OPENCODE_VISION_API_KEY`) in your shell environment.

**Google Gemini:**
```json
{
  "provider": "gemini",
  "model": "gemini-2.5-flash"
}
```

---

## How Interception Works

1. **`chat.message`** — Intercepts image `FilePart` attachments and inline `data:image/...;base64,...` strings from user messages before they enter history.
2. **`tool.execute.after`** — Intercepts inline base64 image URIs returned by MCP servers or shell commands, and image files opened by `read`. (And optionally image paths printed by shell commands when `captureShellImagePaths: true`.)
3. **`experimental.chat.messages.transform`** — Final safety net right before every main LLM call. Strips any remaining image `FilePart`s from messages **and** removes image attachments from `tool` result `state.attachments` (where MCP screenshots and built-in `read` image outputs live).
4. **Session deduplication & caching** — Identical images are hashed with SHA-256 and assigned a stable ID (`img_1`, `img_2`, …). Auto-descriptions are cached and never re-requested on subsequent turns.

---

## Tools Added for the Main Model

- **`vision_ask`** — Ask the separate vision model a targeted question about one or more images (`image_ids`, `file_paths`, or `urls`). Supports multi-image comparisons.
- **`vision_list_images`** — List all images captured in the current session with their IDs, filenames, MIME types, sizes, and description status.
- **`vision_strip_images`** — Strip old images from the current chat (`scope: "session"`) or all historical chats (`scope: "all"`) without sending them to the vision model.

## Optional Slash Command

- **`/strip-images`** — Silently strips existing images in the current chat so they aren't sent to either the main model or the vision model.
- **`/strip-images all`** — Enables strip mode across all historical chats and clears cached session images.

---

## Tests

```bash
npm test
```

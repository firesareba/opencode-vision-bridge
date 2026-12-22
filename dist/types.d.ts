export type VisionProvider = "openai" | "anthropic" | "gemini";
export type ImageDetail = "low" | "high" | "auto";
export interface VisionBridgeConfig {
    /** API format for the separate vision model. Defaults to "openai" (works with OpenAI, OpenRouter, Ollama /v1, vLLM, LM Studio, llama.cpp, etc.). */
    provider: VisionProvider;
    /** Base URL for the vision API. */
    baseURL: string;
    /** API key for the vision API (may be empty for local servers like Ollama or LM Studio). */
    apiKey?: string;
    /** Model ID to send images to (e.g. "gpt-4o-mini", "qwen2.5vl:7b", "claude-sonnet-4-20250514", "gemini-2.5-flash"). */
    model: string;
    /** Automatically ask the vision model for an initial description when an image is intercepted. Default: true. */
    autoDescribe: boolean;
    /** Maximum number of newly discovered images to auto-describe in a single messages.transform pass. Older images beyond this cap are still stripped and can be inspected on demand via vision_ask. Default: 3. */
    maxAutoDescribePerTurn: number;
    /** Maximum tokens for each vision model response. Default: 1024. */
    maxTokens: number;
    /** Temperature for the vision model. Default: 0.1. */
    temperature: number;
    /** Detail level hint for OpenAI-compatible vision endpoints. Default: "auto". */
    detail: ImageDetail;
    /** Request timeout in milliseconds. Default: 60000. */
    timeoutMs: number;
    /** Maximum number of images cached per session before evicting the oldest. Default: 50. */
    maxImagesPerSession: number;
    /** Cap the longest edge (width or height) of every image sent to the vision model in pixels. Set to 0 to disable resizing. Default: 1280. */
    maxImageDimension: number;
    /** Compression quality (10-100) for JPEG output when downscaling or compressing large PNGs. Default: 85. */
    imageQuality: number;
    /** Automatically convert large PNGs (>512 KB) to JPEG when sending to the vision model. Default: true. */
    convertLargePngToJpeg: boolean;
    /** Tiny system instruction sent ONLY to the vision model. Never includes OpenCode's system prompt or MCP tools. */
    visionSystemPrompt: string;
    /** Prompt sent on automatic initial image description. */
    defaultDescribePrompt: string;
    /** Whether to append a short 3-line hint to the main model's system prompt telling it how to use vision_ask. Default: true. */
    injectSystemHint: boolean;
    /** Whether to auto-detect image file paths printed in shell tool output. Default: false (use vision_ask file_paths for explicit inspection). */
    captureShellImagePaths: boolean;
    /** Extra HTTP headers sent to the vision API. */
    headers?: Record<string, string>;
    /** Enable verbose stderr logging. Default: false. */
    debug: boolean;
}
export type ImageSource = "chat" | "tool-attachment" | "tool-output-data-uri" | "tool-file-read" | "shell-path" | "tool-arg-file" | "tool-arg-url";
export interface StoredImage {
    /** Short session-local identifier, e.g. "img_1". */
    id: string;
    sessionID: string;
    /** SHA-256 hash prefix for deduplication within a session. */
    hash: string;
    mime: string;
    /** Base64-encoded image bytes (without the data:...;base64, prefix). */
    base64: string;
    /** Original data URL (computed lazily or stored directly). */
    dataUrl: string;
    /** Approximate decoded byte size. */
    sizeBytes: number;
    filename?: string;
    source: ImageSource;
    /** Original reference path or URL if known (never raw base64). */
    origin?: string;
    createdAt: number;
    /** Cached initial description from the vision model, if autoDescribe ran. */
    summary?: string;
    /** Error message if the automatic description attempt failed. */
    summaryError?: string;
}
export interface VisionCallInput {
    images: Array<{
        mime: string;
        base64: string;
        dataUrl: string;
        filename?: string;
    }>;
    prompt: string;
    detail?: ImageDetail;
    signal?: AbortSignal;
}
export interface VisionCallResult {
    text: string;
    model: string;
    provider: VisionProvider;
    usage?: {
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
    };
}
//# sourceMappingURL=types.d.ts.map
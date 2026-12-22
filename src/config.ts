import { readFileSync } from "node:fs";
import path from "node:path";
import type { ImageDetail, VisionBridgeConfig, VisionProvider } from "./types.js";

export const DEFAULT_VISION_SYSTEM_PROMPT =
  "You are a dedicated image inspection assistant. Answer accurately and concisely based only on the provided image(s). Quote visible text, numbers, UI labels, and error messages verbatim when relevant.";

export const DEFAULT_DESCRIBE_PROMPT =
  "Briefly and accurately describe what is in this image so a text-only coding assistant understands the key context. Include any visible error messages, UI labels, code, diagrams, or notable details verbatim.";

const DEFAULT_BASE_URLS: Record<VisionProvider, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
};

const DEFAULT_MODELS: Record<VisionProvider, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-20250514",
  gemini: "gemini-2.5-flash",
};

function parseBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  return fallback;
}

function parseNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function parseProvider(value: unknown): VisionProvider {
  const s = parseString(value)?.toLowerCase();
  if (s === "anthropic" || s === "gemini" || s === "openai") {
    return s;
  }
  return "openai";
}

function parseDetail(value: unknown): ImageDetail {
  const s = parseString(value)?.toLowerCase();
  if (s === "low" || s === "high" || s === "auto") {
    return s;
  }
  return "auto";
}

function parseHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function resolveApiKey(
  provider: VisionProvider,
  options: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const explicit =
    parseString(options.apiKey) ??
    parseString(options.api_key) ??
    parseString(env.OPENCODE_VISION_API_KEY);
  if (explicit) return explicit;

  if (provider === "anthropic") {
    return parseString(env.ANTHROPIC_API_KEY);
  }
  if (provider === "gemini") {
    return parseString(env.GEMINI_API_KEY) ?? parseString(env.GOOGLE_API_KEY);
  }
  return parseString(env.OPENAI_API_KEY);
}

function loadLocalConfigFile(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const explicitPath = parseString(env.OPENCODE_VISION_CONFIG);
  const xdg = parseString(env.XDG_CONFIG_HOME);
  const home = parseString(env.HOME);
  const configPath =
    explicitPath ??
    (xdg
      ? path.join(xdg, "opencode", "vision-bridge.json")
      : home
        ? path.join(home, ".config", "opencode", "vision-bridge.json")
        : undefined);
  if (!configPath) return {};
  try {
    const raw = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Missing or unreadable optional config file — ignore cleanly
  }
  return {};
}

/**
 * Resolves plugin configuration by merging:
 *   1. Plugin options from opencode.json (`["opencode-vision-bridge", { ... }]`)
 *   2. `OPENCODE_VISION_*` environment variables
 *   3. Optional local config file (`~/.config/opencode/vision-bridge.json`)
 *   4. Provider-specific defaults
 */
export function resolveConfig(
  rawOptions?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): VisionBridgeConfig {
  const fileOpts = loadLocalConfigFile(env);
  const opts = { ...fileOpts, ...(rawOptions ?? {}) };

  const provider = parseProvider(opts.provider ?? env.OPENCODE_VISION_PROVIDER);
  const baseURL = (
    parseString(opts.baseURL) ??
    parseString(opts.baseUrl) ??
    parseString(opts.base_url) ??
    parseString(env.OPENCODE_VISION_BASE_URL) ??
    DEFAULT_BASE_URLS[provider]
  ).replace(/\/+$/, "");

  const model =
    parseString(opts.model) ??
    parseString(env.OPENCODE_VISION_MODEL) ??
    DEFAULT_MODELS[provider];

  const apiKey = resolveApiKey(provider, opts, env);

  return {
    provider,
    baseURL,
    apiKey,
    model,
    autoDescribe: parseBool(
      opts.autoDescribe ?? opts.auto_describe ?? env.OPENCODE_VISION_AUTO_DESCRIBE,
      true,
    ),
    maxAutoDescribePerTurn: Math.max(
      0,
      Math.round(
        parseNumber(
          opts.maxAutoDescribePerTurn ??
            opts.max_auto_describe_per_turn ??
            env.OPENCODE_VISION_MAX_AUTO_DESCRIBE_PER_TURN,
          3,
        ),
      ),
    ),
    maxTokens: Math.max(
      64,
      Math.round(
        parseNumber(
          opts.maxTokens ?? opts.max_tokens ?? env.OPENCODE_VISION_MAX_TOKENS,
          1024,
        ),
      ),
    ),
    temperature: parseNumber(opts.temperature ?? env.OPENCODE_VISION_TEMPERATURE, 0.1),
    detail: parseDetail(opts.detail ?? env.OPENCODE_VISION_DETAIL),
    timeoutMs: Math.max(
      1000,
      Math.round(
        parseNumber(
          opts.timeoutMs ?? opts.timeout_ms ?? env.OPENCODE_VISION_TIMEOUT_MS,
          60000,
        ),
      ),
    ),
    maxImagesPerSession: Math.max(
      1,
      Math.round(
        parseNumber(
          opts.maxImagesPerSession ??
            opts.max_images_per_session ??
            env.OPENCODE_VISION_MAX_IMAGES_PER_SESSION,
          50,
        ),
      ),
    ),
    maxImageDimension: Math.max(
      0,
      Math.round(
        parseNumber(
          opts.maxImageDimension ??
            opts.max_image_dimension ??
            env.OPENCODE_VISION_MAX_DIMENSION,
          1280,
        ),
      ),
    ),
    imageQuality: Math.min(
      100,
      Math.max(
        10,
        Math.round(
          parseNumber(
            opts.imageQuality ?? opts.image_quality ?? env.OPENCODE_VISION_IMAGE_QUALITY,
            85,
          ),
        ),
      ),
    ),
    convertLargePngToJpeg: parseBool(
      opts.convertLargePngToJpeg ??
        opts.convert_large_png_to_jpeg ??
        env.OPENCODE_VISION_CONVERT_LARGE_PNG_TO_JPEG,
      true,
    ),
    visionSystemPrompt:
      typeof opts.visionSystemPrompt === "string"
        ? opts.visionSystemPrompt
        : typeof env.OPENCODE_VISION_SYSTEM_PROMPT === "string"
          ? env.OPENCODE_VISION_SYSTEM_PROMPT
          : DEFAULT_VISION_SYSTEM_PROMPT,
    defaultDescribePrompt:
      parseString(opts.defaultDescribePrompt) ??
      parseString(opts.default_describe_prompt) ??
      parseString(env.OPENCODE_VISION_DEFAULT_PROMPT) ??
      DEFAULT_DESCRIBE_PROMPT,
    injectSystemHint: parseBool(
      opts.injectSystemHint ??
        opts.inject_system_hint ??
        env.OPENCODE_VISION_INJECT_SYSTEM_HINT,
      true,
    ),
    captureShellImagePaths: parseBool(
      opts.captureShellImagePaths ??
        opts.capture_shell_image_paths ??
        env.OPENCODE_VISION_CAPTURE_SHELL_PATHS,
      false,
    ),
    headers: parseHeaders(opts.headers),
    debug: parseBool(opts.debug ?? env.OPENCODE_VISION_DEBUG, false),
  };
}

/**
 * Returns true if the base URL targets a local server (Ollama, LM Studio, llama.cpp, vLLM, etc.)
 * where an API key is typically optional.
 */
export function isLocalBaseUrl(baseURL: string): boolean {
  try {
    const parsed = new URL(baseURL);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function getConfigIssue(config: VisionBridgeConfig): string | undefined {
  if (!config.model) {
    return "No vision model configured. Set OPENCODE_VISION_MODEL or plugin option `model`.";
  }
  if (!config.baseURL) {
    return "No vision baseURL configured. Set OPENCODE_VISION_BASE_URL or plugin option `baseURL`.";
  }
  if (!config.apiKey && !isLocalBaseUrl(config.baseURL)) {
    const envName =
      config.provider === "anthropic"
        ? "ANTHROPIC_API_KEY"
        : config.provider === "gemini"
          ? "GEMINI_API_KEY"
          : "OPENAI_API_KEY";
    return `No API key configured for vision provider "${config.provider}". Set OPENCODE_VISION_API_KEY (or ${envName}), or point baseURL to a local vision server.`;
  }
  return undefined;
}

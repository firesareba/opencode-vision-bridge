import type { VisionBridgeConfig } from "./types.js";
export declare const DEFAULT_VISION_SYSTEM_PROMPT = "You are a dedicated image inspection assistant. Answer accurately and concisely based only on the provided image(s). Quote visible text, numbers, UI labels, and error messages verbatim when relevant.";
export declare const DEFAULT_DESCRIBE_PROMPT = "Briefly and accurately describe what is in this image so a text-only coding assistant understands the key context. Include any visible error messages, UI labels, code, diagrams, or notable details verbatim.";
/**
 * Resolves plugin configuration by merging:
 *   1. Plugin options from opencode.json (`["opencode-vision-bridge", { ... }]`)
 *   2. `OPENCODE_VISION_*` environment variables
 *   3. Optional local config file (`~/.config/opencode/vision-bridge.json`)
 *   4. Provider-specific defaults
 */
export declare function resolveConfig(rawOptions?: Record<string, unknown>, env?: NodeJS.ProcessEnv): VisionBridgeConfig;
/**
 * Returns true if the base URL targets a local server (Ollama, LM Studio, llama.cpp, vLLM, etc.)
 * where an API key is typically optional.
 */
export declare function isLocalBaseUrl(baseURL: string): boolean;
export declare function getConfigIssue(config: VisionBridgeConfig): string | undefined;
//# sourceMappingURL=config.d.ts.map
import type { VisionBridgeConfig, VisionCallInput, VisionCallResult } from "./types.js";
/**
 * Calls a dedicated vision model with ONLY the images and the prompt.
 * Never includes OpenCode's system prompt, MCP servers, tools, or chat history.
 */
export declare function callVisionModel(config: VisionBridgeConfig, input: VisionCallInput, fetchImpl?: typeof fetch): Promise<VisionCallResult>;
//# sourceMappingURL=vision-client.d.ts.map
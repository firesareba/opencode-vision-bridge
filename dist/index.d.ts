import { type Plugin } from "@opencode-ai/plugin";
export { resolveConfig, getConfigIssue } from "./config.js";
export { ImageStore } from "./image-store.js";
export { resizeImageIfNeeded } from "./image-resize.js";
export { createVisionBridgeV2Plugin } from "./v2.js";
export { callVisionModel } from "./vision-client.js";
export { findImagePathsInText, findInlineImageDataUris, isImageFilePart, isImageFilePath, isImageMime, loadImageFromSource, parseImageDataUri, } from "./image-detect.js";
export type { ImageDetail, ImageSource, StoredImage, VisionBridgeConfig, VisionCallInput, VisionCallResult, VisionProvider, } from "./types.js";
export interface CreatePluginDeps {
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
}
/**
 * Creates the OpenCode Vision Bridge plugin.
 * Accepts optional injected dependencies (`fetchImpl`, `env`) for testing.
 */
export declare function createVisionBridgePlugin(deps?: CreatePluginDeps): Plugin;
export declare const id = "opencode-vision-bridge";
/** OpenCode v1 hooks-based plugin factory export. */
export declare const VisionBridgePlugin: Plugin;
/** OpenCode v1 PluginModule server export. */
export declare const server: Plugin;
/** Native OpenCode v2 plugin definition (`{ id, setup }`). */
export declare const VisionBridgeV2Plugin: import("./v2.js").V2PluginDefinition;
export default VisionBridgeV2Plugin;
//# sourceMappingURL=index.d.ts.map
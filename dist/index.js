import { access } from "node:fs/promises";
import path from "node:path";
import { tool } from "@opencode-ai/plugin";
import { getConfigIssue, resolveConfig } from "./config.js";
import { findImagePathsInText, findInlineImageDataUris, formatBytes, isImageFilePart, isImageFilePath, loadImageFromSource, } from "./image-detect.js";
import { ImageStore } from "./image-store.js";
import { resizeImageIfNeeded } from "./image-resize.js";
import { createVisionBridgeV2Plugin } from "./v2.js";
import { callVisionModel } from "./vision-client.js";
export { resolveConfig, getConfigIssue } from "./config.js";
export { ImageStore } from "./image-store.js";
export { resizeImageIfNeeded } from "./image-resize.js";
export { createVisionBridgeV2Plugin } from "./v2.js";
export { callVisionModel } from "./vision-client.js";
export { findImagePathsInText, findInlineImageDataUris, isImageFilePart, isImageFilePath, isImageMime, loadImageFromSource, parseImageDataUri, } from "./image-detect.js";
const MAIN_MODEL_SYSTEM_HINT = [
    "[Vision Bridge active]",
    "Images from chat attachments, MCP tools, shell outputs, and file reads are intercepted before reaching you and forwarded to a separate, dedicated vision model.",
    "Whenever you see `[Image img_N ...]`, call `vision_ask` with `image_ids: [\"img_N\"]` and a specific `question` to ask the vision model exactly what to look for, read, or verify. You can also pass `file_paths` or `urls` directly to `vision_ask` to inspect images without loading them into your own context.",
].join(" ");
function formatImagePlaceholder(image, config) {
    const label = image.filename ? `${image.filename}, ` : "";
    const header = `[Image ${image.id} (${label}${image.mime}, ${formatBytes(image.sizeBytes)}, source: ${image.source}) intercepted and routed to the separate vision model — raw image NOT sent to you.]`;
    const lines = [header];
    if (image.summary) {
        lines.push("Initial description from vision model:");
        lines.push(image.summary);
    }
    else if (image.summaryError) {
        lines.push(`Vision model auto-description failed: ${image.summaryError}`);
    }
    else if (!config.autoDescribe) {
        lines.push("Auto-description is disabled.");
    }
    lines.push(`To ask the vision model to look for specific details, call \`vision_ask\` with image_ids: ["${image.id}"] and your exact question.`);
    return lines.join("\n");
}
function logDebug(config, message, extra) {
    if (!config.debug)
        return;
    if (extra !== undefined) {
        console.error(`[opencode-vision-bridge] ${message}`, extra);
    }
    else {
        console.error(`[opencode-vision-bridge] ${message}`);
    }
}
async function fileExists(filePath) {
    try {
        await access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
function getFilePathArg(args) {
    if (!args || typeof args !== "object")
        return undefined;
    const record = args;
    for (const key of ["filePath", "file_path", "path", "file", "target"]) {
        const val = record[key];
        if (typeof val === "string" && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}
/**
 * Creates the OpenCode Vision Bridge plugin.
 * Accepts optional injected dependencies (`fetchImpl`, `env`) for testing.
 */
export function createVisionBridgePlugin(deps = {}) {
    const fetchImpl = deps.fetchImpl ?? fetch;
    return async (ctx, rawOptions) => {
        const config = resolveConfig(rawOptions, deps.env);
        const store = new ImageStore(config.maxImagesPerSession);
        const strippedSessions = new Set();
        let stripAllHistorical = false;
        const configIssue = getConfigIssue(config);
        if (configIssue) {
            logDebug(config, `Configuration warning: ${configIssue}`);
        }
        else {
            logDebug(config, `Initialized with provider=${config.provider}, model=${config.model}, baseURL=${config.baseURL}, autoDescribe=${config.autoDescribe}`);
        }
        async function ensureSummary(image) {
            if (!config.autoDescribe)
                return image;
            const issue = getConfigIssue(config);
            if (issue) {
                image.summaryError = issue;
                return image;
            }
            await store.getOrCreateSummary(image, async () => {
                const result = await callVisionModel(config, {
                    images: [
                        {
                            mime: image.mime,
                            base64: image.base64,
                            dataUrl: image.dataUrl,
                            filename: image.filename,
                        },
                    ],
                    prompt: config.defaultDescribePrompt,
                    detail: config.detail,
                }, fetchImpl);
                return result.text;
            });
            return image;
        }
        async function maybeResize(loaded) {
            if (config.maxImageDimension <= 0)
                return loaded;
            const result = await resizeImageIfNeeded({
                mime: loaded.mime,
                base64: loaded.base64,
                dataUrl: loaded.dataUrl,
                sizeBytes: loaded.sizeBytes,
            }, {
                maxDimension: config.maxImageDimension,
                quality: config.imageQuality,
                convertLargePngToJpeg: config.convertLargePngToJpeg,
            });
            if (result.resized) {
                logDebug(config, `Downscaled image ${result.originalWidth ?? "?"}x${result.originalHeight ?? "?"} -> ${result.newWidth ?? "?"}x${result.newHeight ?? "?"} (${formatBytes(loaded.sizeBytes)} -> ${formatBytes(result.sizeBytes)}, ${result.mime})`);
            }
            return {
                ...loaded,
                mime: result.mime,
                base64: result.base64,
                dataUrl: result.dataUrl,
                sizeBytes: result.sizeBytes,
            };
        }
        async function captureLoadedImage(sessionID, loaded, source, opts) {
            const processed = await maybeResize(loaded);
            const { image, isNew } = store.register({
                sessionID,
                mime: processed.mime,
                base64: processed.base64,
                dataUrl: processed.dataUrl,
                sizeBytes: processed.sizeBytes,
                filename: processed.filename,
                source,
                origin: processed.origin,
            });
            logDebug(config, `${isNew ? "Captured" : "Reused"} ${image.id} (${image.mime}, ${formatBytes(image.sizeBytes)}) from ${source}`);
            if (opts?.skipAutoDescribe) {
                return { image, skippedDescribe: image.summary === undefined };
            }
            await ensureSummary(image);
            return { image, skippedDescribe: false };
        }
        function formatStrippedPlaceholder(label, mime) {
            const namePart = label ? `${label}, ` : "";
            return `[Image (${namePart}${mime}) stripped by /strip-images — NOT sent to the main model or vision model.]`;
        }
        function formatLazyPlaceholder(image) {
            const label = image.filename ? `${image.filename}, ` : "";
            return [
                `[Image ${image.id} (${label}${image.mime}, ${formatBytes(image.sizeBytes)}, source: ${image.source}) stripped from chat history — auto-description skipped to avoid sending all old images at once.]`,
                `To inspect this image on demand, call \`vision_ask\` with image_ids: ["${image.id}"] and your exact question.`,
            ].join("\n");
        }
        async function replaceInlineDataUrisInText(sessionID, text, source, opts) {
            const found = findInlineImageDataUris(text);
            if (found.length === 0) {
                return { text, replacedCount: 0 };
            }
            let updated = text;
            const seen = new Map();
            for (const item of found) {
                let placeholder = seen.get(item.fullMatch);
                if (!placeholder) {
                    if (opts?.stripOnly) {
                        placeholder = formatStrippedPlaceholder("", item.mime);
                    }
                    else {
                        const skipAutoDescribe = opts?.autoDescribeBudget !== undefined &&
                            opts.autoDescribeBudget.remaining <= 0;
                        const { image, skippedDescribe } = await captureLoadedImage(sessionID, {
                            mime: item.mime,
                            base64: item.base64,
                            dataUrl: item.dataUrl,
                            sizeBytes: item.sizeBytes,
                            origin: source,
                        }, source, { skipAutoDescribe });
                        if (!skippedDescribe && opts?.autoDescribeBudget && image.summary !== undefined) {
                            opts.autoDescribeBudget.remaining = Math.max(0, opts.autoDescribeBudget.remaining - 1);
                        }
                        placeholder = skippedDescribe
                            ? formatLazyPlaceholder(image)
                            : formatImagePlaceholder(image, config);
                    }
                    seen.set(item.fullMatch, placeholder);
                }
                updated = updated.split(item.fullMatch).join(placeholder);
            }
            return { text: updated, replacedCount: found.length };
        }
        async function transformPartList(sessionID, parts, defaultSource, opts) {
            const nextParts = [];
            const stripOnly = opts?.stripOnly ?? false;
            for (const part of parts) {
                if (!part || typeof part !== "object") {
                    nextParts.push(part);
                    continue;
                }
                // 1. FilePart containing an image (chat attachment, MCP file part, etc.)
                if (isImageFilePart(part)) {
                    if (stripOnly) {
                        nextParts.push({
                            id: part.id ?? `vision-stripped-${Date.now()}`,
                            sessionID: part.sessionID ?? sessionID,
                            messageID: part.messageID ?? "",
                            type: "text",
                            text: formatStrippedPlaceholder(typeof part.filename === "string" ? part.filename : "", typeof part.mime === "string" ? part.mime : "image/*"),
                            synthetic: true,
                            metadata: { visionBridgeStripped: true },
                        });
                        continue;
                    }
                    try {
                        const loaded = await loadImageFromSource(String(part.url ?? ""), {
                            mimeHint: typeof part.mime === "string" ? part.mime : undefined,
                            filenameHint: typeof part.filename === "string" ? part.filename : undefined,
                            baseDir: ctx.directory,
                        });
                        const skipAutoDescribe = opts?.autoDescribeBudget !== undefined &&
                            opts.autoDescribeBudget.remaining <= 0;
                        const { image, skippedDescribe } = await captureLoadedImage(sessionID, loaded, defaultSource, { skipAutoDescribe });
                        if (!skippedDescribe && opts?.autoDescribeBudget && image.summary !== undefined) {
                            opts.autoDescribeBudget.remaining = Math.max(0, opts.autoDescribeBudget.remaining - 1);
                        }
                        nextParts.push({
                            id: part.id ?? `vision-${image.id}`,
                            sessionID: part.sessionID ?? sessionID,
                            messageID: part.messageID ?? "",
                            type: "text",
                            text: skippedDescribe
                                ? formatLazyPlaceholder(image)
                                : formatImagePlaceholder(image, config),
                            synthetic: true,
                            metadata: {
                                visionBridgeImageID: image.id,
                                visionBridgeMime: image.mime,
                                visionBridgeSource: defaultSource,
                            },
                        });
                        continue;
                    }
                    catch (err) {
                        const errMsg = err instanceof Error ? err.message : String(err);
                        logDebug(config, "Failed to load intercepted image FilePart", errMsg);
                        nextParts.push({
                            id: part.id ?? `vision-err-${Date.now()}`,
                            sessionID: part.sessionID ?? sessionID,
                            messageID: part.messageID ?? "",
                            type: "text",
                            text: `[Image attachment (${part.filename ?? part.mime ?? "unknown"}) was stripped to protect the text-only main model, but failed to load for the vision model: ${errMsg}]`,
                            synthetic: true,
                        });
                        continue;
                    }
                }
                // 2. TextPart containing inline base64 data URI(s)
                if (part.type === "text" && typeof part.text === "string" && part.text.includes("data:image/")) {
                    const replaced = await replaceInlineDataUrisInText(sessionID, part.text, defaultSource === "chat" ? "chat" : "tool-output-data-uri", opts);
                    if (replaced.replacedCount > 0) {
                        part.text = replaced.text;
                    }
                    nextParts.push(part);
                    continue;
                }
                // 3. ToolPart completed state — strip image attachments & inline data URIs!
                //    (This is how MCP servers & built-in `read` deliver images to OpenCode's main LLM.)
                if (part.type === "tool" && part.state && part.state.status === "completed") {
                    const state = part.state;
                    const addedNotes = [];
                    if (Array.isArray(state.attachments) && state.attachments.length > 0) {
                        const keptAttachments = [];
                        for (const att of state.attachments) {
                            if (att && isImageFilePart(att)) {
                                if (stripOnly) {
                                    addedNotes.push(formatStrippedPlaceholder(typeof att.filename === "string" ? att.filename : "", typeof att.mime === "string" ? att.mime : "image/*"));
                                }
                                else {
                                    try {
                                        const loaded = await loadImageFromSource(String(att.url ?? ""), {
                                            mimeHint: typeof att.mime === "string" ? att.mime : undefined,
                                            filenameHint: typeof att.filename === "string" ? att.filename : undefined,
                                            baseDir: ctx.directory,
                                        });
                                        const skipAutoDescribe = opts?.autoDescribeBudget !== undefined &&
                                            opts.autoDescribeBudget.remaining <= 0;
                                        const { image, skippedDescribe } = await captureLoadedImage(sessionID, loaded, "tool-attachment", { skipAutoDescribe });
                                        if (!skippedDescribe && opts?.autoDescribeBudget && image.summary !== undefined) {
                                            opts.autoDescribeBudget.remaining = Math.max(0, opts.autoDescribeBudget.remaining - 1);
                                        }
                                        addedNotes.push(skippedDescribe
                                            ? formatLazyPlaceholder(image)
                                            : formatImagePlaceholder(image, config));
                                    }
                                    catch (err) {
                                        const errMsg = err instanceof Error ? err.message : String(err);
                                        addedNotes.push(`[Tool image attachment (${att.filename ?? att.mime ?? "unknown"}) was stripped before reaching you, but failed to load for the vision model: ${errMsg}]`);
                                    }
                                }
                            }
                            else {
                                keptAttachments.push(att);
                            }
                        }
                        state.attachments = keptAttachments;
                    }
                    if (typeof state.output === "string" && state.output.includes("data:image/")) {
                        const replaced = await replaceInlineDataUrisInText(sessionID, state.output, "tool-output-data-uri", opts);
                        if (replaced.replacedCount > 0) {
                            state.output = replaced.text;
                        }
                    }
                    if (addedNotes.length > 0) {
                        const existingOutput = typeof state.output === "string" ? state.output.trim() : "";
                        state.output = existingOutput
                            ? `${existingOutput}\n\n${addedNotes.join("\n\n")}`
                            : addedNotes.join("\n\n");
                    }
                    nextParts.push(part);
                    continue;
                }
                nextParts.push(part);
            }
            return nextParts;
        }
        function executeStrip(sessionID, scope) {
            if (scope === "all") {
                stripAllHistorical = true;
                for (const id of store.sessionIDs()) {
                    strippedSessions.add(id);
                }
                strippedSessions.add(sessionID);
                const cleared = store.clearAllSessions();
                return `Strip mode enabled for all historical chats. Cleared ${cleared.images} cached image(s) across ${cleared.sessions} session(s). Existing images in old chats will now be stripped silently without calling the vision model.`;
            }
            strippedSessions.add(sessionID);
            const removed = store.clearSession(sessionID);
            return `Strip mode enabled for this session (${sessionID}). Cleared ${removed} cached image(s). Existing images in this chat will now be stripped silently without calling the vision model.`;
        }
        return {
            // Register optional `/strip-images` slash command
            config: async (openCodeConfig) => {
                openCodeConfig.command = openCodeConfig.command ?? {};
                if (!openCodeConfig.command["strip-images"]) {
                    openCodeConfig.command["strip-images"] = {
                        description: "Strip old images from this chat (or pass `all` for all chats) without sending them to the vision model.",
                        template: "Images have been stripped. Reply briefly confirming.",
                    };
                }
            },
            // Handle `/strip-images` command directly inside the plugin
            "command.execute.before": async (input, output) => {
                if (input.command !== "strip-images")
                    return;
                const arg = (input.arguments ?? "").trim().toLowerCase();
                const scope = arg === "all" ? "all" : "session";
                const resultText = executeStrip(input.sessionID, scope);
                output.parts = [
                    {
                        id: `vision-strip-${Date.now()}`,
                        sessionID: input.sessionID,
                        messageID: "",
                        type: "text",
                        text: resultText,
                        synthetic: true,
                    },
                ];
            },
            // 1. Intercept images attached directly in the chat window
            "chat.message": async (input, output) => {
                if (!Array.isArray(output.parts) || output.parts.length === 0)
                    return;
                output.parts = (await transformPartList(input.sessionID, output.parts, "chat"));
            },
            // 2. Intercept images emitted in tool text outputs (MCP, shell base64, read on image file)
            "tool.execute.after": async (input, output) => {
                // Inline data:image/...;base64,... inside tool output
                if (typeof output.output === "string" && output.output.includes("data:image/")) {
                    const replaced = await replaceInlineDataUrisInText(input.sessionID, output.output, "tool-output-data-uri");
                    if (replaced.replacedCount > 0) {
                        output.output = replaced.text;
                    }
                }
                // Built-in `read` tool called on an image file path
                const toolName = input.tool.toLowerCase();
                if (toolName === "read" || toolName === "read_file") {
                    const filePath = getFilePathArg(input.args);
                    if (filePath && isImageFilePath(filePath)) {
                        const resolved = path.isAbsolute(filePath)
                            ? filePath
                            : path.resolve(ctx.directory, filePath);
                        if (await fileExists(resolved)) {
                            try {
                                const loaded = await loadImageFromSource(resolved, {
                                    baseDir: ctx.directory,
                                });
                                const { image } = await captureLoadedImage(input.sessionID, loaded, "tool-file-read");
                                const note = formatImagePlaceholder(image, config);
                                if (!output.output.includes(image.id)) {
                                    output.output = output.output.trim()
                                        ? `${output.output.trim()}\n\n${note}`
                                        : note;
                                }
                            }
                            catch (err) {
                                logDebug(config, `Failed to intercept read image ${resolved}`, err);
                            }
                        }
                    }
                }
                // Optional: capture local image file paths printed by shell tools
                if (config.captureShellImagePaths &&
                    (toolName === "bash" || toolName === "shell" || toolName === "sh") &&
                    typeof output.output === "string") {
                    const candidates = findImagePathsInText(output.output);
                    const notes = [];
                    for (const candidate of candidates) {
                        const resolved = path.isAbsolute(candidate)
                            ? candidate
                            : path.resolve(ctx.directory, candidate);
                        if (!(await fileExists(resolved)))
                            continue;
                        try {
                            const loaded = await loadImageFromSource(resolved, {
                                baseDir: ctx.directory,
                            });
                            const { image } = await captureLoadedImage(input.sessionID, loaded, "shell-path");
                            notes.push(formatImagePlaceholder(image, config));
                        }
                        catch (err) {
                            logDebug(config, `Failed to capture shell image path ${resolved}`, err);
                        }
                    }
                    if (notes.length > 0) {
                        output.output = `${output.output.trim()}\n\n${notes.join("\n\n")}`;
                    }
                }
            },
            // 3. Final safety net before EVERY main LLM call:
            //    Strips any image FilePart from user messages AND tool state.attachments (MCP/read).
            //    Processes newest messages first so old chats never flood the vision model all at once.
            "experimental.chat.messages.transform": async (_input, output) => {
                if (!Array.isArray(output.messages))
                    return;
                const autoDescribeBudget = { remaining: config.maxAutoDescribePerTurn };
                for (let i = output.messages.length - 1; i >= 0; i--) {
                    const msg = output.messages[i];
                    const sessionID = msg.info?.sessionID ?? "default";
                    if (!Array.isArray(msg.parts))
                        continue;
                    const stripOnly = stripAllHistorical || strippedSessions.has(sessionID);
                    msg.parts = (await transformPartList(sessionID, msg.parts, msg.info?.role === "user" ? "chat" : "tool-attachment", { stripOnly, autoDescribeBudget }));
                }
            },
            // 4. Tiny hint to the MAIN model only (never sent to the vision model)
            "experimental.chat.system.transform": async (_input, output) => {
                if (!config.injectSystemHint)
                    return;
                if (!Array.isArray(output.system))
                    return;
                if (!output.system.some((s) => s.includes("[Vision Bridge active]"))) {
                    output.system.push(MAIN_MODEL_SYSTEM_HINT);
                }
            },
            // 5. Clean up session image cache when a session is deleted
            event: async ({ event }) => {
                if (event.type === "session.deleted") {
                    const info = event.properties?.info;
                    if (info?.id) {
                        store.clearSession(info.id);
                    }
                }
            },
            // 6. Custom tools allowing the main model to converse directly with the vision model
            tool: {
                vision_ask: tool({
                    description: "Ask the separate, dedicated vision model a specific question about one or more images. The vision model only sees the requested images and your question — NOT the system prompt or MCP servers. Use `image_ids` for already-captured images (e.g. [\"img_1\"]), or pass `file_paths` / `urls` to load and inspect new images without bringing image bytes into your own context.",
                    args: {
                        question: tool.schema
                            .string()
                            .min(1)
                            .describe("Exact instructions telling the vision model what to look for, read, extract, verify, or compare."),
                        image_ids: tool.schema
                            .array(tool.schema.string())
                            .optional()
                            .describe("IDs of previously intercepted images in this session (e.g. [\"img_1\"])."),
                        file_paths: tool.schema
                            .array(tool.schema.string())
                            .optional()
                            .describe("Local image file paths (absolute or relative to the project directory)."),
                        urls: tool.schema
                            .array(tool.schema.string())
                            .optional()
                            .describe("Remote http(s):// image URLs to fetch and inspect."),
                        detail: tool.schema
                            .enum(["low", "high", "auto"])
                            .optional()
                            .describe("Optional image detail hint for OpenAI-compatible vision APIs."),
                    },
                    async execute(args, toolCtx) {
                        const issue = getConfigIssue(config);
                        if (issue) {
                            return `Vision bridge is not configured: ${issue}`;
                        }
                        const selected = [];
                        const errors = [];
                        for (const id of args.image_ids ?? []) {
                            const found = store.get(toolCtx.sessionID, id.trim());
                            if (!found) {
                                errors.push(`Image ID "${id}" not found in this session.`);
                            }
                            else {
                                selected.push(found);
                            }
                        }
                        for (const fp of args.file_paths ?? []) {
                            try {
                                const loaded = await maybeResize(await loadImageFromSource(fp, {
                                    baseDir: toolCtx.directory,
                                    signal: toolCtx.abort,
                                }));
                                const { image } = store.register({
                                    sessionID: toolCtx.sessionID,
                                    mime: loaded.mime,
                                    base64: loaded.base64,
                                    dataUrl: loaded.dataUrl,
                                    sizeBytes: loaded.sizeBytes,
                                    filename: loaded.filename,
                                    source: "tool-arg-file",
                                    origin: loaded.origin,
                                });
                                selected.push(image);
                            }
                            catch (err) {
                                errors.push(`Failed to load file "${fp}": ${err instanceof Error ? err.message : String(err)}`);
                            }
                        }
                        for (const url of args.urls ?? []) {
                            try {
                                const loaded = await maybeResize(await loadImageFromSource(url, {
                                    signal: toolCtx.abort,
                                }));
                                const { image } = store.register({
                                    sessionID: toolCtx.sessionID,
                                    mime: loaded.mime,
                                    base64: loaded.base64,
                                    dataUrl: loaded.dataUrl,
                                    sizeBytes: loaded.sizeBytes,
                                    filename: loaded.filename,
                                    source: "tool-arg-url",
                                    origin: loaded.origin,
                                });
                                selected.push(image);
                            }
                            catch (err) {
                                errors.push(`Failed to fetch URL "${url}": ${err instanceof Error ? err.message : String(err)}`);
                            }
                        }
                        if (selected.length === 0) {
                            const available = store
                                .list(toolCtx.sessionID)
                                .map((img) => img.id)
                                .join(", ");
                            const reason = errors.length > 0
                                ? errors.join("\n")
                                : "Provide at least one of `image_ids`, `file_paths`, or `urls`.";
                            return `${reason}${available ? `\nAvailable image IDs in this session: ${available}` : ""}`;
                        }
                        const result = await callVisionModel(config, {
                            images: selected.map((img) => ({
                                mime: img.mime,
                                base64: img.base64,
                                dataUrl: img.dataUrl,
                                filename: img.filename,
                            })),
                            prompt: args.question,
                            detail: args.detail,
                            signal: toolCtx.abort,
                        }, fetchImpl);
                        const idList = selected.map((img) => img.id).join(", ");
                        const header = `[Vision model (${result.provider}/${result.model}) inspecting: ${idList}]`;
                        const footer = errors.length > 0 ? `\n\nWarnings:\n${errors.join("\n")}` : "";
                        return {
                            title: `Vision: ${idList}`,
                            output: `${header}\n\n${result.text}${footer}`,
                            metadata: {
                                imageIDs: selected.map((img) => img.id),
                                model: result.model,
                                provider: result.provider,
                                usage: result.usage,
                            },
                        };
                    },
                }),
                vision_list_images: tool({
                    description: "List all images captured in the current session so you can reference them by ID in `vision_ask`.",
                    args: {},
                    async execute(_args, toolCtx) {
                        const images = store.list(toolCtx.sessionID);
                        if (images.length === 0) {
                            return "No images have been captured in this session yet.";
                        }
                        const lines = images.map((img) => {
                            const name = img.filename ? ` (${img.filename})` : "";
                            const status = img.summary
                                ? "described"
                                : img.summaryError
                                    ? `error: ${img.summaryError}`
                                    : "not described yet";
                            return `- ${img.id}${name}: ${img.mime}, ${formatBytes(img.sizeBytes)}, source=${img.source}, status=${status}`;
                        });
                        return `Captured images in this session (${images.length}):\n${lines.join("\n")}`;
                    },
                }),
                vision_strip_images: tool({
                    description: "Strip old images from the current chat (or all chats) without sending them to the vision model. Useful when opening an old conversation with many historical screenshots.",
                    args: {
                        scope: tool.schema
                            .enum(["session", "all"])
                            .optional()
                            .describe('"session" (default) strips the current chat; "all" enables strip mode for all historical chats.'),
                    },
                    async execute(args, toolCtx) {
                        return executeStrip(toolCtx.sessionID, args.scope ?? "session");
                    },
                }),
            },
        };
    };
}
export const id = "opencode-vision-bridge";
/** OpenCode v1 hooks-based plugin factory export. */
export const VisionBridgePlugin = createVisionBridgePlugin();
/** OpenCode v1 PluginModule server export. */
export const server = VisionBridgePlugin;
/** Native OpenCode v2 plugin definition (`{ id, setup }`). */
export const VisionBridgeV2Plugin = createVisionBridgeV2Plugin();
export default VisionBridgeV2Plugin;
//# sourceMappingURL=index.js.map
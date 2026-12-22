import { resolveConfig, getConfigIssue } from "./config.js";
import { findInlineImageDataUris, formatBytes, isImageFilePart, isImageMime, loadImageFromSource, normalizeMime, } from "./image-detect.js";
import { resizeImageIfNeeded } from "./image-resize.js";
import { ImageStore } from "./image-store.js";
import { callVisionModel } from "./vision-client.js";
const MAIN_MODEL_SYSTEM_HINT = [
    "[Vision Bridge active]",
    "Images from chat attachments, MCP tools, shell outputs, and file reads are intercepted before reaching you and forwarded to a separate, dedicated vision model.",
    'Whenever you see `[Image img_N ...]`, call `vision_ask` with `image_ids: ["img_N"]` and a specific `question` to ask the vision model exactly what to look for, read, or verify. You can also pass `file_paths` or `urls` directly to `vision_ask` to inspect images without loading them into your own context.',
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
function isImageMediaPart(part) {
    if (part?.type !== "media" || !part.media || typeof part.media !== "object")
        return false;
    const src = part.media.source;
    if (!src || typeof src !== "object")
        return false;
    const mediaType = typeof src.mediaType === "string" ? src.mediaType : "";
    if (isImageMime(mediaType))
        return true;
    if (src.type === "url" && typeof src.url === "string" && src.url.trim().toLowerCase().startsWith("data:image/")) {
        return true;
    }
    return false;
}
function isImageV2FilePart(part) {
    if (isImageFilePart(part))
        return true;
    if (part?.type === "file") {
        if (typeof part.uri === "string" && part.uri.trim().toLowerCase().startsWith("data:image/")) {
            return true;
        }
        if (typeof part.name === "string" && /\.(png|jpe?g|gif|webp|bmp|tiff?|svg|avif|heic|heif)$/i.test(part.name)) {
            return true;
        }
    }
    return false;
}
async function loadFromMediaPart(part, baseDir) {
    const src = part.media.source;
    const filename = typeof part.filename === "string" ? part.filename : undefined;
    const mimeHint = normalizeMime(typeof src.mediaType === "string" ? src.mediaType : undefined) || "image/png";
    if (src.type === "bytes" && src.data instanceof Uint8Array) {
        const buf = Buffer.from(src.data);
        const base64 = buf.toString("base64");
        return {
            mime: mimeHint,
            base64,
            dataUrl: `data:${mimeHint};base64,${base64}`,
            sizeBytes: buf.byteLength,
            filename,
            origin: filename ?? "media-bytes",
        };
    }
    if (src.type === "base64" && typeof src.data === "string") {
        const base64 = src.data.replace(/\s+/g, "");
        const sizeBytes = Math.max(0, Math.floor((base64.length * 3) / 4));
        return {
            mime: mimeHint,
            base64,
            dataUrl: `data:${mimeHint};base64,${base64}`,
            sizeBytes,
            filename,
            origin: filename ?? "media-base64",
        };
    }
    if (src.type === "url" && typeof src.url === "string") {
        return loadImageFromSource(src.url, {
            mimeHint,
            filenameHint: filename,
            baseDir,
        });
    }
    throw new Error(`Unsupported media source type: ${String(src.type)}`);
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
/**
 * Creates a native OpenCode v2 plugin definition (`{ id, setup }`).
 */
export function createVisionBridgeV2Plugin(deps) {
    const fetchImpl = deps?.fetchImpl ?? fetch;
    return {
        id: "opencode-vision-bridge",
        async setup(ctx) {
            const options = (ctx?.options && typeof ctx.options === "object" ? ctx.options : {});
            const config = resolveConfig(options, deps?.env);
            const store = new ImageStore(config.maxImagesPerSession);
            const strippedSessions = new Set();
            let stripAllHistorical = false;
            const controller = new AbortController();
            const baseDir = typeof ctx?.location?.directory === "string"
                ? ctx.location.directory
                : typeof ctx?.directory === "string"
                    ? ctx.directory
                    : process.cwd();
            const issue = getConfigIssue(config);
            if (issue) {
                logDebug(config, `Configuration warning: ${issue}`);
            }
            else {
                logDebug(config, `v2 initialized: provider=${config.provider}, model=${config.model}, maxImageDimension=${config.maxImageDimension}`);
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
            async function ensureSummary(image) {
                if (!config.autoDescribe)
                    return image;
                const cfgIssue = getConfigIssue(config);
                if (cfgIssue) {
                    image.summaryError = cfgIssue;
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
            async function captureLoaded(sessionID, loaded, source, opts) {
                const processed = await maybeResize(loaded);
                const { image } = store.register({
                    sessionID,
                    mime: processed.mime,
                    base64: processed.base64,
                    dataUrl: processed.dataUrl,
                    sizeBytes: processed.sizeBytes,
                    filename: processed.filename,
                    source,
                    origin: processed.origin,
                });
                if (opts?.skipAutoDescribe) {
                    return { image, skippedDescribe: image.summary === undefined };
                }
                await ensureSummary(image);
                return { image, skippedDescribe: false };
            }
            async function replaceInlineDataUris(sessionID, text, source, opts) {
                const found = findInlineImageDataUris(text);
                if (found.length === 0)
                    return { text, replacedCount: 0 };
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
                            const { image, skippedDescribe } = await captureLoaded(sessionID, {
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
            async function transformContentArray(sessionID, parts, defaultSource, opts) {
                const stripOnly = opts?.stripOnly ?? false;
                const next = [];
                for (const part of parts) {
                    if (!part || typeof part !== "object") {
                        next.push(part);
                        continue;
                    }
                    // OpenCode v2 MediaPart ({ type: "media", media: { source: ... } })
                    if (isImageMediaPart(part)) {
                        const filename = typeof part.filename === "string" ? part.filename : "";
                        const mime = typeof part.media?.source?.mediaType === "string"
                            ? part.media.source.mediaType
                            : "image/*";
                        if (stripOnly) {
                            next.push({ type: "text", text: formatStrippedPlaceholder(filename, mime) });
                            continue;
                        }
                        try {
                            const loaded = await loadFromMediaPart(part, baseDir);
                            const skipAutoDescribe = opts?.autoDescribeBudget !== undefined &&
                                opts.autoDescribeBudget.remaining <= 0;
                            const { image, skippedDescribe } = await captureLoaded(sessionID, loaded, defaultSource, { skipAutoDescribe });
                            if (!skippedDescribe && opts?.autoDescribeBudget && image.summary !== undefined) {
                                opts.autoDescribeBudget.remaining = Math.max(0, opts.autoDescribeBudget.remaining - 1);
                            }
                            next.push({
                                type: "text",
                                text: skippedDescribe
                                    ? formatLazyPlaceholder(image)
                                    : formatImagePlaceholder(image, config),
                            });
                        }
                        catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            next.push({
                                type: "text",
                                text: `[Image (${filename || mime}) was stripped before reaching you, but failed to load for the vision model: ${msg}]`,
                            });
                        }
                        continue;
                    }
                    // FilePart (v1 { url, mime, filename } or v2 tool content { uri, mime, name })
                    if (isImageV2FilePart(part)) {
                        const filename = typeof part.filename === "string"
                            ? part.filename
                            : typeof part.name === "string"
                                ? part.name
                                : "";
                        const mime = typeof part.mime === "string" ? part.mime : "image/*";
                        const srcUrl = String(part.url ?? part.uri ?? "");
                        if (stripOnly) {
                            next.push({ type: "text", text: formatStrippedPlaceholder(filename, mime) });
                            continue;
                        }
                        try {
                            const loaded = await loadImageFromSource(srcUrl, {
                                mimeHint: mime,
                                filenameHint: filename || undefined,
                                baseDir,
                            });
                            const skipAutoDescribe = opts?.autoDescribeBudget !== undefined &&
                                opts.autoDescribeBudget.remaining <= 0;
                            const { image, skippedDescribe } = await captureLoaded(sessionID, loaded, defaultSource, { skipAutoDescribe });
                            if (!skippedDescribe && opts?.autoDescribeBudget && image.summary !== undefined) {
                                opts.autoDescribeBudget.remaining = Math.max(0, opts.autoDescribeBudget.remaining - 1);
                            }
                            next.push({
                                type: "text",
                                text: skippedDescribe
                                    ? formatLazyPlaceholder(image)
                                    : formatImagePlaceholder(image, config),
                            });
                        }
                        catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            next.push({
                                type: "text",
                                text: `[Image (${filename || mime}) was stripped before reaching you, but failed to load for the vision model: ${msg}]`,
                            });
                        }
                        continue;
                    }
                    // Inline data:image/...;base64,... inside text part
                    if (part.type === "text" && typeof part.text === "string" && part.text.includes("data:image/")) {
                        const replaced = await replaceInlineDataUris(sessionID, part.text, defaultSource === "chat" ? "chat" : "tool-output-data-uri", opts);
                        next.push(replaced.replacedCount > 0 ? { ...part, text: replaced.text } : part);
                        continue;
                    }
                    // OpenCode v2 tool-result part ({ type: "tool-result", output: { type: "content"|"text", value } })
                    if (part.type === "tool-result" && part.output && typeof part.output === "object") {
                        const out = part.output;
                        if (out.type === "content" && Array.isArray(out.value)) {
                            const nextValue = await transformContentArray(sessionID, out.value, "tool-attachment", opts);
                            next.push({ ...part, output: { ...out, value: nextValue } });
                            continue;
                        }
                        if ((out.type === "text" || out.type === "json") &&
                            typeof out.value === "string" &&
                            out.value.includes("data:image/")) {
                            const replaced = await replaceInlineDataUris(sessionID, out.value, "tool-output-data-uri", opts);
                            next.push(replaced.replacedCount > 0
                                ? { ...part, output: { ...out, value: replaced.text } }
                                : part);
                            continue;
                        }
                    }
                    next.push(part);
                }
                return next;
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
            // 1. Register custom tools natively with OpenCode v2
            if (ctx?.tool?.transform) {
                await ctx.tool
                    .transform((tools) => {
                    tools.add({
                        name: "vision_ask",
                        description: "Ask the separate, dedicated vision model a specific question about one or more images. The vision model only sees the requested images and your question — NOT the system prompt or MCP servers. Use `image_ids` for already-captured images (e.g. [\"img_1\"]), or pass `file_paths` / `urls` to inspect new images without loading them into your own context.",
                        input: {
                            type: "object",
                            properties: {
                                question: {
                                    type: "string",
                                    description: "Exact instructions telling the vision model what to look for, read, extract, verify, or compare.",
                                },
                                image_ids: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: 'IDs of previously intercepted images in this session (e.g. ["img_1"]).',
                                },
                                file_paths: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: "Local image file paths (absolute or relative to the project directory).",
                                },
                                urls: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: "Remote http(s):// image URLs to fetch and inspect.",
                                },
                                detail: {
                                    type: "string",
                                    enum: ["low", "high", "auto"],
                                    description: "Optional image detail hint for OpenAI-compatible vision APIs.",
                                },
                            },
                            required: ["question"],
                        },
                        execute: async (args, toolCtx) => {
                            const cfgIssue = getConfigIssue(config);
                            if (cfgIssue) {
                                return { content: `Vision bridge is not configured: ${cfgIssue}` };
                            }
                            const sessionID = String(toolCtx?.sessionID ?? "default");
                            const signal = toolCtx?.signal;
                            const selected = [];
                            const errors = [];
                            for (const id of Array.isArray(args?.image_ids) ? args.image_ids : []) {
                                const found = store.get(sessionID, String(id).trim());
                                if (!found)
                                    errors.push(`Image ID "${id}" not found in this session.`);
                                else
                                    selected.push(found);
                            }
                            for (const fp of Array.isArray(args?.file_paths) ? args.file_paths : []) {
                                try {
                                    const loaded = await maybeResize(await loadImageFromSource(String(fp), { baseDir, signal }));
                                    const { image } = store.register({
                                        sessionID,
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
                            for (const url of Array.isArray(args?.urls) ? args.urls : []) {
                                try {
                                    const loaded = await maybeResize(await loadImageFromSource(String(url), { signal }));
                                    const { image } = store.register({
                                        sessionID,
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
                                    .list(sessionID)
                                    .map((img) => img.id)
                                    .join(", ");
                                const reason = errors.length > 0
                                    ? errors.join("\n")
                                    : "Provide at least one of `image_ids`, `file_paths`, or `urls`.";
                                return {
                                    content: `${reason}${available ? `\nAvailable image IDs in this session: ${available}` : ""}`,
                                };
                            }
                            const result = await callVisionModel(config, {
                                images: selected.map((img) => ({
                                    mime: img.mime,
                                    base64: img.base64,
                                    dataUrl: img.dataUrl,
                                    filename: img.filename,
                                })),
                                prompt: String(args.question),
                                detail: args.detail,
                                signal,
                            }, fetchImpl);
                            const idList = selected.map((img) => img.id).join(", ");
                            const header = `[Vision model (${result.provider}/${result.model}) inspecting: ${idList}]`;
                            const footer = errors.length > 0 ? `\n\nWarnings:\n${errors.join("\n")}` : "";
                            return {
                                content: `${header}\n\n${result.text}${footer}`,
                            };
                        },
                    });
                    tools.add({
                        name: "vision_list_images",
                        description: "List all images captured in the current session so you can reference them by ID in `vision_ask`.",
                        input: {
                            type: "object",
                            properties: {},
                        },
                        execute: async (_args, toolCtx) => {
                            const sessionID = String(toolCtx?.sessionID ?? "default");
                            const images = store.list(sessionID);
                            if (images.length === 0) {
                                return { content: "No images have been captured in this session yet." };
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
                            return {
                                content: `Captured images in this session (${images.length}):\n${lines.join("\n")}`,
                            };
                        },
                    });
                    tools.add({
                        name: "vision_strip_images",
                        description: "Strip old images from the current chat (or all chats) without sending them to the vision model. Useful when opening an old conversation with many historical screenshots.",
                        input: {
                            type: "object",
                            properties: {
                                scope: {
                                    type: "string",
                                    enum: ["session", "all"],
                                    description: '"session" (default) strips the current chat; "all" enables strip mode for all historical chats.',
                                },
                            },
                        },
                        execute: async (args, toolCtx) => {
                            const sessionID = String(toolCtx?.sessionID ?? "default");
                            const scope = args?.scope === "all" ? "all" : "session";
                            return { content: executeStrip(sessionID, scope) };
                        },
                    });
                })
                    .catch((err) => {
                    logDebug(config, "Failed to register v2 tools", err);
                });
            }
            // 2. Register optional `/strip-images` slash command natively
            if (ctx?.command?.transform) {
                await ctx.command
                    .transform((commands) => {
                    commands.add({
                        name: "strip-images",
                        description: "Strip old images from this chat (or pass `all` for all chats) without sending them to the vision model.",
                        execute: async (invocation) => {
                            const sessionID = String(invocation?.sessionID ?? "default");
                            const rawPrompt = Array.isArray(invocation?.prompt)
                                ? invocation.prompt
                                    .map((p) => (typeof p?.text === "string" ? p.text : ""))
                                    .join(" ")
                                : "";
                            const scope = rawPrompt.trim().toLowerCase().includes("all")
                                ? "all"
                                : "session";
                            const msg = executeStrip(sessionID, scope);
                            if (ctx?.session?.synthetic) {
                                await ctx.session
                                    .synthetic({
                                    sessionID,
                                    text: msg,
                                })
                                    .catch(() => { });
                            }
                        },
                    });
                })
                    .catch((err) => {
                    logDebug(config, "Failed to register /strip-images command", err);
                });
            }
            // 3. Intercept incoming chat prompt attachments
            if (ctx?.session?.hook) {
                await ctx.session.hook("prompt", async (event) => {
                    const sessionID = String(event?.sessionID ?? "default");
                    if (Array.isArray(event?.prompt)) {
                        const stripOnly = stripAllHistorical || strippedSessions.has(sessionID);
                        event.prompt = await transformContentArray(sessionID, event.prompt, "chat", { stripOnly });
                    }
                });
                // 4. Intercept ALL messages right before calling the main LLM
                //    (catches chat history, MCP tool-result images, media parts, inline base64)
                await ctx.session.hook("context", async (event) => {
                    const sessionID = String(event?.sessionID ?? "default");
                    const stripOnly = stripAllHistorical || strippedSessions.has(sessionID);
                    const autoDescribeBudget = { remaining: config.maxAutoDescribePerTurn };
                    if (Array.isArray(event?.messages)) {
                        for (let i = event.messages.length - 1; i >= 0; i--) {
                            const msg = event.messages[i];
                            if (!msg || !Array.isArray(msg.content))
                                continue;
                            const defaultSource = msg.role === "user" ? "chat" : "tool-attachment";
                            msg.content = await transformContentArray(sessionID, msg.content, defaultSource, { stripOnly, autoDescribeBudget });
                        }
                    }
                    if (config.injectSystemHint && Array.isArray(event?.system)) {
                        const already = event.system.some((part) => typeof part?.text === "string" &&
                            part.text.includes("[Vision Bridge active]"));
                        if (!already) {
                            event.system.push({ type: "text", text: MAIN_MODEL_SYSTEM_HINT });
                        }
                    }
                });
            }
            // 5. Intercept tool results immediately after execution (MCP, bash, read)
            if (ctx?.tool?.hook) {
                await ctx.tool.hook("execute.after", async (event) => {
                    if (event?.status !== "completed" || !event.result || typeof event.result !== "object") {
                        return;
                    }
                    const sessionID = String(event.sessionID ?? "default");
                    const result = event.result;
                    if (typeof result.content === "string" && result.content.includes("data:image/")) {
                        const replaced = await replaceInlineDataUris(sessionID, result.content, "tool-output-data-uri");
                        if (replaced.replacedCount > 0) {
                            result.content = replaced.text;
                        }
                    }
                    if (Array.isArray(result.content)) {
                        result.content = await transformContentArray(sessionID, result.content, "tool-attachment");
                    }
                    if (Array.isArray(result.attachments) && result.attachments.length > 0) {
                        const notes = [];
                        const kept = [];
                        for (const att of result.attachments) {
                            if (att && (isImageMediaPart(att) || isImageV2FilePart(att))) {
                                const converted = await transformContentArray(sessionID, [att], "tool-attachment");
                                for (const c of converted) {
                                    if (typeof c?.text === "string")
                                        notes.push(c.text);
                                }
                            }
                            else {
                                kept.push(att);
                            }
                        }
                        result.attachments = kept;
                        if (notes.length > 0) {
                            const existing = typeof result.content === "string" ? result.content.trim() : "";
                            result.content = existing
                                ? `${existing}\n\n${notes.join("\n\n")}`
                                : notes.join("\n\n");
                        }
                    }
                });
            }
            // 6. Clean up cached session images on session deletion
            if (ctx?.event?.subscribe) {
                const run = async () => {
                    for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
                        if (event?.type === "session.deleted") {
                            const sid = event?.data?.sessionID ?? event?.properties?.info?.id;
                            if (typeof sid === "string") {
                                store.clearSession(sid);
                                strippedSessions.delete(sid);
                            }
                        }
                    }
                };
                run().catch(() => { });
            }
            return () => {
                controller.abort();
            };
        },
    };
}
//# sourceMappingURL=v2.js.map
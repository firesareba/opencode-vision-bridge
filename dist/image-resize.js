import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
const SKIP_RESIZE_MIMES = new Set(["image/gif", "image/svg+xml", "image/x-icon"]);
const MIN_RESIZE_BYTES = 16 * 1024;
const LARGE_PNG_THRESHOLD_BYTES = 512 * 1024;
function extForMime(mime) {
    switch (mime) {
        case "image/jpeg":
            return ".jpg";
        case "image/webp":
            return ".webp";
        case "image/bmp":
            return ".bmp";
        case "image/tiff":
            return ".tiff";
        case "image/heic":
            return ".heic";
        case "image/heif":
            return ".heif";
        case "image/avif":
            return ".avif";
        case "image/png":
        default:
            return ".png";
    }
}
async function getSipsDimensions(filePath) {
    try {
        const { stdout } = await execFileAsync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], { timeout: 10000 });
        const wMatch = /pixelWidth:\s*(\d+)/i.exec(stdout);
        const hMatch = /pixelHeight:\s*(\d+)/i.exec(stdout);
        if (!wMatch || !hMatch)
            return null;
        const width = Number(wMatch[1]);
        const height = Number(hMatch[1]);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            return null;
        }
        return { width, height };
    }
    catch {
        return null;
    }
}
/**
 * Downscales an image so its longest edge is at most `options.maxDimension` pixels.
 * Uses built-in `sips` on macOS and ImageMagick (`magick`/`convert`) when available elsewhere.
 * Safely returns the original image if disabled, unsupported, already small enough, or on failure.
 */
export async function resizeImageIfNeeded(input, options) {
    const maxDimension = Math.max(0, Math.round(options.maxDimension));
    const quality = Math.min(100, Math.max(10, Math.round(options.quality ?? 85)));
    const convertLargePng = options.convertLargePngToJpeg ?? true;
    if (maxDimension <= 0 ||
        SKIP_RESIZE_MIMES.has(input.mime.toLowerCase()) ||
        input.sizeBytes < MIN_RESIZE_BYTES) {
        return { ...input, resized: false };
    }
    let tmpDir;
    try {
        tmpDir = await mkdtemp(path.join(os.tmpdir(), "opencode-vision-resize-"));
        const inputExt = extForMime(input.mime.toLowerCase());
        const inputPath = path.join(tmpDir, `input${inputExt}`);
        await writeFile(inputPath, Buffer.from(input.base64, "base64"));
        const shouldConvertToJpeg = convertLargePng &&
            input.mime.toLowerCase() === "image/png" &&
            input.sizeBytes > LARGE_PNG_THRESHOLD_BYTES;
        const targetMime = shouldConvertToJpeg ? "image/jpeg" : input.mime.toLowerCase();
        const outputExt = extForMime(targetMime);
        const outputPath = path.join(tmpDir, `output${outputExt}`);
        if (process.platform === "darwin") {
            const dims = await getSipsDimensions(inputPath);
            const needsResize = dims
                ? Math.max(dims.width, dims.height) > maxDimension
                : false;
            if (!needsResize && !shouldConvertToJpeg) {
                return {
                    ...input,
                    resized: false,
                    originalWidth: dims?.width,
                    originalHeight: dims?.height,
                };
            }
            const args = [];
            if (needsResize) {
                args.push("-Z", String(maxDimension));
            }
            if (shouldConvertToJpeg) {
                args.push("-s", "format", "jpeg", "-s", "formatOptions", String(quality));
            }
            else if (targetMime === "image/jpeg") {
                args.push("-s", "formatOptions", String(quality));
            }
            args.push(inputPath, "--out", outputPath);
            await execFileAsync("sips", args, { timeout: 15000 });
            const resizedBuf = await readFile(outputPath);
            // Keep original if resizing didn't actually save space and wasn't needed for dimensions
            if (!needsResize && resizedBuf.byteLength >= input.sizeBytes) {
                return {
                    ...input,
                    resized: false,
                    originalWidth: dims?.width,
                    originalHeight: dims?.height,
                };
            }
            const newDims = await getSipsDimensions(outputPath);
            const base64 = resizedBuf.toString("base64");
            return {
                mime: targetMime,
                base64,
                dataUrl: `data:${targetMime};base64,${base64}`,
                sizeBytes: resizedBuf.byteLength,
                resized: true,
                originalWidth: dims?.width,
                originalHeight: dims?.height,
                newWidth: newDims?.width,
                newHeight: newDims?.height,
            };
        }
        // Non-macOS fallback: try ImageMagick (`magick`, then `convert`)
        const resizeArg = `${maxDimension}x${maxDimension}>`;
        const imArgs = [inputPath, "-auto-orient", "-resize", resizeArg];
        if (shouldConvertToJpeg || targetMime === "image/jpeg") {
            imArgs.push("-quality", String(quality));
        }
        imArgs.push(outputPath);
        let converted = false;
        for (const cmd of ["magick", "convert"]) {
            try {
                await execFileAsync(cmd, imArgs, { timeout: 15000 });
                converted = true;
                break;
            }
            catch {
                // Try next binary
            }
        }
        if (!converted) {
            return { ...input, resized: false };
        }
        const resizedBuf = await readFile(outputPath);
        if (resizedBuf.byteLength >= input.sizeBytes) {
            return { ...input, resized: false };
        }
        const base64 = resizedBuf.toString("base64");
        return {
            mime: targetMime,
            base64,
            dataUrl: `data:${targetMime};base64,${base64}`,
            sizeBytes: resizedBuf.byteLength,
            resized: true,
        };
    }
    catch {
        // Never break interception if resizing fails
        return { ...input, resized: false };
    }
    finally {
        if (tmpDir) {
            await rm(tmpDir, { recursive: true, force: true }).catch(() => { });
        }
    }
}
//# sourceMappingURL=image-resize.js.map
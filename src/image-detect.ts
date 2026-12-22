import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".ico": "image/x-icon",
};

const DATA_URI_RE =
  /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g;

const SHELL_PATH_RE =
  /(?:^|[\s"'`(=:])((\/[^\s"'`<>|;]+|\.{1,2}\/[^\s"'`<>|;]+)\.(?:png|jpe?g|gif|webp|bmp|tiff?|avif|heic|heif))(?=$|[\s"'`),;:])/gi;

export interface ParsedDataUri {
  mime: string;
  base64: string;
  dataUrl: string;
  sizeBytes: number;
}

export interface LoadedImage {
  mime: string;
  base64: string;
  dataUrl: string;
  sizeBytes: number;
  filename?: string;
  origin?: string;
}

export function normalizeMime(mime: string | undefined): string {
  const lower = (mime ?? "").trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  return lower;
}

export function isImageMime(mime: string | undefined): boolean {
  const normalized = normalizeMime(mime);
  return normalized.startsWith("image/");
}

export function mimeFromPath(filePath: string): string | undefined {
  const ext = path.extname(filePath.split("?")[0].split("#")[0]).toLowerCase();
  return EXT_TO_MIME[ext];
}

export function isImageFilePath(filePath: string): boolean {
  return mimeFromPath(filePath) !== undefined;
}

export function estimateBase64Bytes(base64: string): number {
  const cleaned = base64.replace(/\s+/g, "");
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseImageDataUri(url: string): ParsedDataUri | null {
  const trimmed = url.trim();
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(trimmed);
  if (!match) return null;
  const mime = normalizeMime(match[1]);
  const base64 = match[2].replace(/\s+/g, "");
  return {
    mime,
    base64,
    dataUrl: `data:${mime};base64,${base64}`,
    sizeBytes: estimateBase64Bytes(base64),
  };
}

export function isImageFilePart(part: {
  type?: string;
  mime?: string;
  url?: string;
  filename?: string;
}): boolean {
  if (part.type !== "file") return false;
  if (isImageMime(part.mime)) return true;
  if (typeof part.url === "string" && part.url.trim().toLowerCase().startsWith("data:image/")) {
    return true;
  }
  if (typeof part.filename === "string" && isImageFilePath(part.filename)) {
    return true;
  }
  return false;
}

/**
 * Loads an image from a `data:` URI, `file://` URI, `http(s)://` URL, or local file path.
 */
export async function loadImageFromSource(
  source: string,
  options?: {
    mimeHint?: string;
    filenameHint?: string;
    baseDir?: string;
    signal?: AbortSignal;
  },
): Promise<LoadedImage> {
  const trimmed = source.trim();

  // 1. data:image/...;base64,...
  const parsed = parseImageDataUri(trimmed);
  if (parsed) {
    return {
      ...parsed,
      filename: options?.filenameHint,
      origin: options?.filenameHint ?? "inline-data-uri",
    };
  }

  // 2. http(s):// URL
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const response = await fetch(trimmed, { signal: options?.signal });
    if (!response.ok) {
      throw new Error(`Failed to fetch image URL (${response.status} ${response.statusText}): ${trimmed}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const headerMime = normalizeMime(response.headers.get("content-type")?.split(";")[0]);
    const mime =
      (isImageMime(headerMime) ? headerMime : undefined) ??
      (isImageMime(options?.mimeHint) ? normalizeMime(options?.mimeHint) : undefined) ??
      mimeFromPath(trimmed) ??
      "image/png";
    const base64 = buffer.toString("base64");
    const filename =
      options?.filenameHint ??
      (path.basename(new URL(trimmed).pathname) || "remote-image");
    return {
      mime,
      base64,
      dataUrl: `data:${mime};base64,${base64}`,
      sizeBytes: buffer.byteLength,
      filename,
      origin: trimmed,
    };
  }

  // 3. file:// URI or local filesystem path
  let filePath = trimmed;
  if (trimmed.startsWith("file://")) {
    filePath = fileURLToPath(trimmed);
  } else if (!path.isAbsolute(filePath) && options?.baseDir) {
    filePath = path.resolve(options.baseDir, filePath);
  }

  const buffer = await readFile(filePath);
  const mime =
    (isImageMime(options?.mimeHint) ? normalizeMime(options?.mimeHint) : undefined) ??
    mimeFromPath(filePath) ??
    "image/png";
  const base64 = buffer.toString("base64");
  const filename = options?.filenameHint ?? path.basename(filePath);
  return {
    mime,
    base64,
    dataUrl: `data:${mime};base64,${base64}`,
    sizeBytes: buffer.byteLength,
    filename,
    origin: filePath,
  };
}

export interface FoundDataUri {
  fullMatch: string;
  mime: string;
  base64: string;
  dataUrl: string;
  sizeBytes: number;
}

/**
 * Finds inline `data:image/...;base64,...` URIs inside arbitrary text (e.g. MCP or shell output).
 * Uses `minBase64Length` to ignore tiny documentation examples.
 */
export function findInlineImageDataUris(
  text: string,
  minBase64Length = 64,
): FoundDataUri[] {
  const results: FoundDataUri[] = [];
  DATA_URI_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATA_URI_RE.exec(text)) !== null) {
    const rawBase64 = match[2].replace(/\s+/g, "");
    if (rawBase64.length < minBase64Length) continue;
    const mime = normalizeMime(match[1]);
    results.push({
      fullMatch: match[0],
      mime,
      base64: rawBase64,
      dataUrl: `data:${mime};base64,${rawBase64}`,
      sizeBytes: estimateBase64Bytes(rawBase64),
    });
  }
  return results;
}

/**
 * Extracts unique candidate image file paths mentioned in shell tool output.
 */
export function findImagePathsInText(text: string): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  SHELL_PATH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SHELL_PATH_RE.exec(text)) !== null) {
    const candidate = match[1];
    if (!seen.has(candidate)) {
      seen.add(candidate);
      results.push(candidate);
    }
  }
  return results;
}

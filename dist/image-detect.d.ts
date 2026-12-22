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
export declare function normalizeMime(mime: string | undefined): string;
export declare function isImageMime(mime: string | undefined): boolean;
export declare function mimeFromPath(filePath: string): string | undefined;
export declare function isImageFilePath(filePath: string): boolean;
export declare function estimateBase64Bytes(base64: string): number;
export declare function formatBytes(bytes: number): string;
export declare function parseImageDataUri(url: string): ParsedDataUri | null;
export declare function isImageFilePart(part: {
    type?: string;
    mime?: string;
    url?: string;
    filename?: string;
}): boolean;
/**
 * Loads an image from a `data:` URI, `file://` URI, `http(s)://` URL, or local file path.
 */
export declare function loadImageFromSource(source: string, options?: {
    mimeHint?: string;
    filenameHint?: string;
    baseDir?: string;
    signal?: AbortSignal;
}): Promise<LoadedImage>;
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
export declare function findInlineImageDataUris(text: string, minBase64Length?: number): FoundDataUri[];
/**
 * Extracts unique candidate image file paths mentioned in shell tool output.
 */
export declare function findImagePathsInText(text: string): string[];
//# sourceMappingURL=image-detect.d.ts.map
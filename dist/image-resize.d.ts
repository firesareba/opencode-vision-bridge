export interface ResizeOptions {
    maxDimension: number;
    quality?: number;
    convertLargePngToJpeg?: boolean;
}
export interface ResizeResult {
    mime: string;
    base64: string;
    dataUrl: string;
    sizeBytes: number;
    resized: boolean;
    originalWidth?: number;
    originalHeight?: number;
    newWidth?: number;
    newHeight?: number;
}
/**
 * Downscales an image so its longest edge is at most `options.maxDimension` pixels.
 * Uses built-in `sips` on macOS and ImageMagick (`magick`/`convert`) when available elsewhere.
 * Safely returns the original image if disabled, unsupported, already small enough, or on failure.
 */
export declare function resizeImageIfNeeded(input: {
    mime: string;
    base64: string;
    dataUrl: string;
    sizeBytes: number;
}, options: ResizeOptions): Promise<ResizeResult>;
//# sourceMappingURL=image-resize.d.ts.map
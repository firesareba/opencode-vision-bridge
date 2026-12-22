import type { ImageSource, StoredImage } from "./types.js";
export interface RegisterImageInput {
    sessionID: string;
    mime: string;
    base64: string;
    dataUrl?: string;
    sizeBytes?: number;
    filename?: string;
    source: ImageSource;
    origin?: string;
}
/**
 * Session-scoped in-memory image store.
 * - Deduplicates identical images within a session by SHA-256 hash.
 * - Evicts oldest images once `maxImagesPerSession` is exceeded.
 * - Deduplicates concurrent vision description calls per image ID.
 */
export declare class ImageStore {
    private readonly maxImagesPerSession;
    private readonly sessions;
    private readonly pendingDescriptions;
    constructor(maxImagesPerSession?: number);
    private getBucket;
    register(input: RegisterImageInput): {
        image: StoredImage;
        isNew: boolean;
    };
    get(sessionID: string, id: string): StoredImage | undefined;
    list(sessionID: string): StoredImage[];
    /**
     * Ensures a description promise runs at most once concurrently for a given image.
     */
    getOrCreateSummary(image: StoredImage, generator: () => Promise<string>): Promise<{
        summary?: string;
        error?: string;
    }>;
    clearSession(sessionID: string): number;
    clearAllSessions(): {
        sessions: number;
        images: number;
    };
    sessionIDs(): string[];
    private pendingKey;
}
//# sourceMappingURL=image-store.d.ts.map
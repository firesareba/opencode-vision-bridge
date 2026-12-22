import { createHash } from "node:crypto";
/**
 * Session-scoped in-memory image store.
 * - Deduplicates identical images within a session by SHA-256 hash.
 * - Evicts oldest images once `maxImagesPerSession` is exceeded.
 * - Deduplicates concurrent vision description calls per image ID.
 */
export class ImageStore {
    maxImagesPerSession;
    sessions = new Map();
    pendingDescriptions = new Map();
    constructor(maxImagesPerSession = 50) {
        this.maxImagesPerSession = maxImagesPerSession;
    }
    getBucket(sessionID) {
        let bucket = this.sessions.get(sessionID);
        if (!bucket) {
            bucket = {
                nextIndex: 1,
                byId: new Map(),
                byHash: new Map(),
                order: [],
            };
            this.sessions.set(sessionID, bucket);
        }
        return bucket;
    }
    register(input) {
        const bucket = this.getBucket(input.sessionID);
        const cleanedBase64 = input.base64.replace(/\s+/g, "");
        const hash = createHash("sha256")
            .update(input.mime)
            .update("\0")
            .update(cleanedBase64)
            .digest("hex")
            .slice(0, 16);
        const existingId = bucket.byHash.get(hash);
        if (existingId) {
            const existing = bucket.byId.get(existingId);
            if (existing) {
                if (!existing.filename && input.filename) {
                    existing.filename = input.filename;
                }
                return { image: existing, isNew: false };
            }
        }
        const id = `img_${bucket.nextIndex++}`;
        const sizeBytes = input.sizeBytes ?? Math.max(0, Math.floor((cleanedBase64.length * 3) / 4));
        const dataUrl = input.dataUrl ?? `data:${input.mime};base64,${cleanedBase64}`;
        const image = {
            id,
            sessionID: input.sessionID,
            hash,
            mime: input.mime,
            base64: cleanedBase64,
            dataUrl,
            sizeBytes,
            filename: input.filename,
            source: input.source,
            origin: input.origin,
            createdAt: Date.now(),
        };
        bucket.byId.set(id, image);
        bucket.byHash.set(hash, id);
        bucket.order.push(id);
        while (bucket.order.length > this.maxImagesPerSession) {
            const oldestId = bucket.order.shift();
            if (!oldestId)
                break;
            const oldest = bucket.byId.get(oldestId);
            if (oldest) {
                bucket.byHash.delete(oldest.hash);
                bucket.byId.delete(oldestId);
                this.pendingDescriptions.delete(this.pendingKey(input.sessionID, oldestId));
            }
        }
        return { image, isNew: true };
    }
    get(sessionID, id) {
        return this.sessions.get(sessionID)?.byId.get(id);
    }
    list(sessionID) {
        const bucket = this.sessions.get(sessionID);
        if (!bucket)
            return [];
        const items = [];
        for (const id of bucket.order) {
            const img = bucket.byId.get(id);
            if (img)
                items.push(img);
        }
        return items;
    }
    /**
     * Ensures a description promise runs at most once concurrently for a given image.
     */
    async getOrCreateSummary(image, generator) {
        if (image.summary !== undefined) {
            return { summary: image.summary };
        }
        if (image.summaryError !== undefined) {
            return { error: image.summaryError };
        }
        const key = this.pendingKey(image.sessionID, image.id);
        const existingPromise = this.pendingDescriptions.get(key);
        if (existingPromise) {
            try {
                return { summary: await existingPromise };
            }
            catch (err) {
                return { error: err instanceof Error ? err.message : String(err) };
            }
        }
        const promise = generator();
        this.pendingDescriptions.set(key, promise);
        try {
            const summary = await promise;
            image.summary = summary;
            return { summary };
        }
        catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            image.summaryError = error;
            return { error };
        }
        finally {
            this.pendingDescriptions.delete(key);
        }
    }
    clearSession(sessionID) {
        const bucket = this.sessions.get(sessionID);
        const count = bucket ? bucket.byId.size : 0;
        if (bucket) {
            for (const id of bucket.order) {
                this.pendingDescriptions.delete(this.pendingKey(sessionID, id));
            }
        }
        this.sessions.delete(sessionID);
        return count;
    }
    clearAllSessions() {
        const sessions = this.sessions.size;
        let images = 0;
        for (const bucket of this.sessions.values()) {
            images += bucket.byId.size;
        }
        this.sessions.clear();
        this.pendingDescriptions.clear();
        return { sessions, images };
    }
    sessionIDs() {
        return Array.from(this.sessions.keys());
    }
    pendingKey(sessionID, id) {
        return `${sessionID}::${id}`;
    }
}
//# sourceMappingURL=image-store.js.map
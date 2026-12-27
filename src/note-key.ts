import type { Hono } from "hono";
import { createHash, timingSafeEqual } from "crypto";

/**
 * Write-only keys for scripts. Each key replaces exactly one note and can do
 * nothing else: no reading, no listing, no other path. NOTE_KEYS holds
 * {"<sha256 of key, hex>": "Folder/note.md"}, so the server never stores a key.
 */
export const NOTE_KEY_MAX_BYTES = 64 * 1024;
export const NOTE_KEY_MIN_INTERVAL_MS = 60_000;

export function parseNoteKeys(raw: string | undefined): Map<string, string> {
    const keys = new Map<string, string>();
    if (!raw?.trim()) return keys;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("NOTE_KEYS must be a JSON object");
    for (const [hash, path] of Object.entries(parsed)) {
        if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("NOTE_KEYS: key must be a sha256 in lowercase hex");
        if (typeof path !== "string" || !path.endsWith(".md") || path.startsWith("/") || path.split("/").some((p) => !p || p.startsWith("."))) {
            throw new Error("NOTE_KEYS: value must be a vault-relative .md path");
        }
        keys.set(hash, path);
    }
    return keys;
}

/** Reads at most the cap, whatever Content-Length says; null when empty or larger. */
async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<string | null> {
    if (!body) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > NOTE_KEY_MAX_BYTES) return null;
        chunks.push(chunk);
    }
    return size > 0 ? Buffer.concat(chunks).toString("utf-8") : null;
}

export function mountNoteKeys(
    app: Hono,
    keys: Map<string, string>,
    write: (path: string, content: string) => Promise<boolean>,
    now: () => number = Date.now,
): void {
    if (keys.size === 0) return;
    const last = new Map<string, number>();
    app.post("/note", async (c) => {
        const header = c.req.header("authorization") ?? "";
        const digest = createHash("sha256").update(header.startsWith("Bearer ") ? header.slice(7) : "").digest();
        let path: string | undefined;
        for (const [hash, p] of keys) if (timingSafeEqual(Buffer.from(hash, "hex"), digest)) path = p;
        if (!path) return c.text("Unauthorized", 401);
        if (now() - (last.get(path) ?? -Infinity) < NOTE_KEY_MIN_INTERVAL_MS) return c.text("Too often", 429);
        const content = await readCapped(c.req.raw.body);
        if (!content) return c.text("Bad length", 413);
        last.set(path, now());
        const ok = await write(path, content);
        return ok ? c.text("ok") : c.text("Write failed", 502);
    });
}

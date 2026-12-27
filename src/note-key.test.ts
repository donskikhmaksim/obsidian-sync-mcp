import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mountNoteKeys, parseNoteKeys, NOTE_KEY_MAX_BYTES } from "./note-key.js";

const h = (k: string) => createHash("sha256").update(k).digest("hex");
function setup(ok = true) {
    const writes: [string, string][] = [];
    let handler: any, t = 1e6;
    const app: any = { post: (p: string, f: any) => { assert.equal(p, "/note"); handler = f; } };
    mountNoteKeys(app, parseNoteKeys(JSON.stringify({ [h("mini")]: "AI/a.md", [h("blue")]: "AI/b.md" })), async (p, c) => { writes.push([p, c]); return ok; }, () => t);
    const send = async (key: string | null, body: string) => {
        const raw = new Request("http://x/note", { method: "POST", body });
        return handler({ req: { header: () => (key === null ? undefined : `Bearer ${key}`), raw }, text: (_: string, s = 200) => s });
    };
    return { writes, send, tick: (ms: number) => { t += ms; } };
}
test("a key writes only its own note", async () => {
    const s = setup();
    assert.equal(await s.send("mini", "1"), 200);
    assert.equal(await s.send("blue", "2"), 200);
    assert.deepEqual(s.writes, [["AI/a.md", "1"], ["AI/b.md", "2"]]);
});
test("no key, wrong key and the hash itself are refused", async () => {
    const s = setup();
    for (const k of [null, "", "x", h("mini")]) assert.equal(await s.send(k, "1"), 401);
    assert.equal(s.writes.length, 0);
});
test("size and rate limits", async () => {
    const s = setup();
    assert.equal(await s.send("mini", "x".repeat(NOTE_KEY_MAX_BYTES + 1)), 413);
    assert.equal(await s.send("mini", ""), 413);
    assert.equal(await s.send("mini", "я".repeat(NOTE_KEY_MAX_BYTES / 2)), 200);
    assert.equal(await s.send("mini", "2"), 429);
    s.tick(60_000);
    assert.equal(await s.send("mini", "3"), 200);
});
test("failed write is reported", async () => { assert.equal(await setup(false).send("mini", "1"), 502); });
test("NOTE_KEYS is validated; empty means off", () => {
    assert.equal(parseNoteKeys(undefined).size, 0);
    for (const bad of ["[]", '{"abc":"a.md"}', `{"${h("a")}":"../a.md"}`, `{"${h("a")}":"/a.md"}`, `{"${h("a")}":"a.txt"}`, `{"${h("a")}":".obsidian/a.md"}`]) assert.throws(() => parseNoteKeys(bad));
    let mounted = false;
    mountNoteKeys({ post: () => { mounted = true; } } as any, new Map(), async () => true);
    assert.equal(mounted, false);
});

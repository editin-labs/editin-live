import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditinError, editJsonPath, editPayload, sendToEditin } from "./send.js";

const EDIT = {
  version: 1,
  input: "/Users/someone/talk.mov",
  title: "Fix a live stream",
  sourceDuration: 150,
  editedDuration: 12,
  chapters: [{ start: 0, title: "Intro" }],
  keep: [{ start: 1, end: 13 }],
  cuts: [{ start: 0, end: 1, reason: "head" }],
  mp4: "fix.mp4",
  srt: "fix.srt",
  width: 1920,
  height: 1080,
  introSeconds: 0,
  segments: [{ start: 0.2, end: 1.2, text: "Hello there.", words: [{ start: 0.2, end: 0.6, text: " Hello" }, { start: 0.7, end: 1.2, text: " there." }] }],
  chaptersInSource: [{ start: 0, title: "Intro", sourceStart: 1 }],
};

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** A fake Editin API and storage. It keeps each request. */
function fakeEditin(calls: Call[], answer: (c: Call) => { status: number; body?: unknown } | undefined = () => undefined) {
  return (async (url: string | URL, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    let body: unknown = init.body;
    if (typeof init.body === "string") body = JSON.parse(init.body);
    else if (init.body) body = Buffer.from(await new Response(init.body as ReadableStream).arrayBuffer()).toString();
    const call = { url: String(url), method: init.method ?? "GET", headers, body };
    calls.push(call);
    const own = answer(call);
    if (own) return new Response(JSON.stringify(own.body ?? {}), { status: own.status });
    if (call.url.endsWith("/v1/uploads")) return Response.json({ assetId: "a1", uploadUrl: "https://storage.test/put?sig=1" }, { status: 201 });
    if (call.url.startsWith("https://storage.test/")) return new Response(null, { status: 200 });
    if (call.url.endsWith("/v1/uploads/a1/complete")) return Response.json({ id: "a1", status: "ready" });
    if (call.url.endsWith("/v1/imports/editin-live"))
      return Response.json({ projectId: "v1", directorUrl: "https://editin.app/videos/v1/director", editorUrl: "https://editin.app/videos/v1/edit", captions: 1, existing: false }, { status: 201 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "editin-send-"));
  await writeFile(join(dir, "edit.json"), JSON.stringify(EDIT));
  await writeFile(join(dir, "fix.mp4"), "mp4 bytes");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const probe = async () => ({ duration: 12.5, width: 1080, height: 1920 });

describe("sendToEditin", () => {
  it("uploads the MP4, then makes the video from edit.json with no local paths", async () => {
    const calls: Call[] = [];
    const r = await sendToEditin(dir, { env: { EDITIN_API_KEY: "ek_test" }, fetch: fakeEditin(calls), probe, burnedCaptions: false, brandId: "b1" });
    expect(r).toEqual({ videoId: "v1", url: "https://editin.app/videos/v1/director", editorUrl: "https://editin.app/videos/v1/edit", captions: 1, existing: false });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://editin.app/api/v1/uploads",
      "PUT https://storage.test/put?sig=1",
      "POST https://editin.app/api/v1/uploads/a1/complete",
      "POST https://editin.app/api/v1/imports/editin-live",
    ]);
    expect(calls[0]!.headers.authorization).toBe("Bearer ek_test");
    expect(calls[0]!.body).toEqual({ fileName: "fix.mp4", contentType: "video/mp4" });
    // The file goes to storage with no API key.
    expect(calls[1]!.headers.authorization).toBeUndefined();
    expect(calls[1]!.headers["content-length"]).toBe("9");
    expect(calls[1]!.body).toBe("mp4 bytes");
    const sent = calls[3]!.body as { assetId: string; burnedCaptions: boolean; brandId: string; edit: Record<string, unknown> };
    expect(sent).toMatchObject({ assetId: "a1", burnedCaptions: false, brandId: "b1" });
    // The real size and length of the MP4, and the words; not the local path or the cut lists.
    expect(sent.edit).toMatchObject({ title: "Fix a live stream", duration: 12.5, width: 1080, height: 1920, segments: EDIT.segments, chapters: EDIT.chapters });
    expect(JSON.stringify(sent)).not.toContain("/Users/someone");
    expect(sent.edit).not.toHaveProperty("keep");
  });

  it("takes EDITIN_API_URL, an edit.json path, and burned captions by default", async () => {
    const calls: Call[] = [];
    await sendToEditin(join(dir, "edit.json"), { env: { EDITIN_API_KEY: "ek_test", EDITIN_API_URL: "http://localhost:8787/" }, fetch: fakeEditin(calls), probe: () => Promise.reject(new Error("no ffprobe")) });
    expect(calls[0]!.url).toBe("http://localhost:8787/v1/uploads");
    const sent = calls[3]!.body as { burnedCaptions: boolean; edit: Record<string, unknown> };
    expect(sent.burnedCaptions).toBe(true);
    // No ffprobe: the size from edit.json, and Editin takes the length from editedDuration.
    expect(sent.edit).toMatchObject({ width: 1920, height: 1080, editedDuration: 12 });
    expect(sent.edit).not.toHaveProperty("duration");
  });

  it("gives clear errors: no key, a bad key, no MP4", async () => {
    await expect(sendToEditin(dir, { env: {}, fetch: fakeEditin([]) })).rejects.toMatchObject({ kind: "no-key", message: expect.stringContaining("settings/api-keys") });
    const bad = fakeEditin([], (c) => (c.url.endsWith("/v1/uploads") ? { status: 401, body: { error: "Invalid key" } } : undefined));
    await expect(sendToEditin(dir, { env: { EDITIN_API_KEY: "ek_old" }, fetch: bad, probe })).rejects.toMatchObject({ kind: "auth", status: 401 });
    const refused = fakeEditin([], (c) => (c.url.endsWith("/imports/editin-live") ? { status: 422, body: { error: "Brand not found." } } : undefined));
    await expect(sendToEditin(dir, { env: { EDITIN_API_KEY: "ek_test" }, fetch: refused, probe })).rejects.toThrow("Editin answered 422: Brand not found.");
    // A file that is not JSON: the error does not show its text.
    const other = await mkdtemp(join(tmpdir(), "editin-send-bad-"));
    await writeFile(join(other, "edit.json"), "root:x:0:0:secret-line");
    const err = await sendToEditin(other, { env: { EDITIN_API_KEY: "ek_test" }, fetch: fakeEditin([]), probe }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(EditinError);
    expect((err as Error).message).toMatch(/is not valid JSON/);
    expect((err as Error).message).not.toMatch(/root|secret/);
    await rm(other, { recursive: true, force: true });
    await rm(join(dir, "fix.mp4"));
    await expect(sendToEditin(dir, { env: { EDITIN_API_KEY: "ek_test" }, fetch: fakeEditin([]), probe })).rejects.toBeInstanceOf(EditinError);
  });
});

describe("editJsonPath and editPayload", () => {
  it("finds edit.json in a folder and keeps the file when given", () => {
    expect(editJsonPath("/out/talk-edit")).toBe("/out/talk-edit/edit.json");
    expect(editJsonPath("/out/talk-edit/edit.json")).toBe("/out/talk-edit/edit.json");
    expect(() => editJsonPath("/home/me/.aws/credentials.json")).toThrow(/not credentials.json/);
  });

  it("drops the local paths and the cut lists", () => {
    const p = editPayload(EDIT, null);
    expect(p).not.toHaveProperty("input");
    expect(p).not.toHaveProperty("cuts");
    expect(p).not.toHaveProperty("chaptersInSource");
    expect(p).toMatchObject({ title: EDIT.title, width: 1920 });
  });
});

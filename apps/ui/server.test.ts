import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Moment, RenderOptions, Source } from "@editin/live-core";
import { clamp, startUiServer, type UiEngine, type UiServer } from "./server.js";

let ui: UiServer;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "editin-live-ui-"));
  ui = await startUiServer({ port: 0, fake: true, workRoot: join(dir, "jobs"), staticDir: dir, token: "test-token" });
});
afterAll(async () => {
  await ui.close();
  await rm(dir, { recursive: true, force: true });
});

/** One request with a free choice of the Host header. */
function send(path: string, opts: { method?: string; host?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request(
      { host: "127.0.0.1", port: ui.port, path, method: opts.method ?? "GET", headers: { host: opts.host ?? `127.0.0.1:${ui.port}`, ...(body ? { "content-type": "application/json" } : {}), ...opts.headers } },
      (res) => {
        let text = "";
        res.on("data", (b: Buffer) => (text += b.toString("utf8")));
        res.on("end", () => done({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

const auth = { "x-editin-live-token": "test-token" };

describe("ui server", () => {
  it("puts the token in the page link", () => {
    expect(ui.url).toBe(`http://127.0.0.1:${ui.port}/?token=test-token`);
  });

  it("refuses a Host that is not this server (DNS rebinding)", async () => {
    expect((await send("/api/health", { host: `evil.example:${ui.port}`, headers: auth })).status).toBe(403);
    expect((await send("/", { host: "evil.example" })).status).toBe(403);
    expect((await send("/api/health", { host: "127.0.0.1:1", headers: auth })).status).toBe(403);
  });

  it("accepts 127.0.0.1 and localhost with the port", async () => {
    expect((await send("/api/health", { headers: auth })).status).toBe(200);
    expect((await send("/api/health", { host: `localhost:${ui.port}`, headers: auth })).status).toBe(200);
  });

  it("needs the token on /api and /files", async () => {
    expect((await send("/api/health")).status).toBe(401);
    expect((await send("/api/health", { headers: { "x-editin-live-token": "wrong" } })).status).toBe(401);
    expect((await send("/files/abc/clip.mp4")).status).toBe(401);
    expect((await send("/api/health?token=test-token")).status).toBe(200);
    expect((await send("/files/abc/clip.mp4?token=test-token")).status).toBe(404);
  });

  it("refuses a job link to this computer or a private network", async () => {
    const r = await send("/api/jobs", { method: "POST", headers: auth, body: { url: "http://169.254.169.254/latest/meta-data/" } });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error).toMatch(/private network/);
  });

  it("refuses a POST from another site", async () => {
    const r = await send("/api/jobs", { method: "POST", headers: { ...auth, origin: "https://evil.example" }, body: { url: "https://example.com/v" } });
    expect(r.status).toBe(403);
  });
});

describe("ui server limits", () => {
  let limited: UiServer;
  const renders: RenderOptions[] = [];
  const source: Source = { url: "http://127.0.0.1/v", title: "T", kind: "live", duration: null, site: null };
  const moment: Moment = { id: "m1", start: 0, end: 30, title: "M", hook: "h", why: "w", text: "t", score: 90 };
  const engine: UiEngine = {
    // A job that runs until it is stopped.
    async *watch(_url, o) {
      yield { type: "source", source };
      yield { type: "moment", moment };
      await new Promise<void>((done) => o.signal?.addEventListener("abort", () => done(), { once: true }));
    },
    renderMoment: async (_s, m, _segs, o) => {
      renders.push(o);
      return { momentId: m.id, mp4: join(o.outDir, "m1.mp4"), srt: join(o.outDir, "m1.srt"), duration: 30 };
    },
    deps: () => ({ transcriber: { name: "fake", transcribe: async () => [] }, llm: { name: "fake", json: async () => ({ data: {} as never, costUsd: null }) } }),
  };

  beforeAll(async () => {
    // The fake jobs use a link to this computer.
    process.env.EDITIN_LIVE_ALLOW_PRIVATE_LINKS = "1";
    limited = await startUiServer({ port: 0, engine, workRoot: join(dir, "limited"), staticDir: dir, token: "test-token" });
  });
  afterAll(async () => {
    delete process.env.EDITIN_LIVE_ALLOW_PRIVATE_LINKS;
    await limited.close();
  });

  const post = (path: string, body: unknown) =>
    new Promise<{ status: number; body: string }>((done, fail) => {
      const text = JSON.stringify(body);
      const req = request({ host: "127.0.0.1", port: limited.port, path, method: "POST", headers: { host: `127.0.0.1:${limited.port}`, "content-type": "application/json", ...auth } }, (res) => {
        let out = "";
        res.on("data", (b: Buffer) => (out += b.toString("utf8")));
        res.on("end", () => done({ status: res.statusCode ?? 0, body: out }));
      });
      req.on("error", fail);
      req.end(text);
    });

  it("runs at most 2 jobs at once", async () => {
    const a = await post("/api/jobs", { url: "http://127.0.0.1/a" });
    const b = await post("/api/jobs", { url: "http://127.0.0.1/b" });
    expect([a.status, b.status]).toEqual([201, 201]);
    const c = await post("/api/jobs", { url: "http://127.0.0.1/c" });
    expect(c.status).toBe(429);
    expect(JSON.parse(c.body).error).toMatch(/2 jobs run now, and the limit is 2/);
    await post(`/api/jobs/${JSON.parse(a.body).id}/stop`, {});
    await new Promise((r) => setTimeout(r, 20));
    const d = await post("/api/jobs", { url: "http://127.0.0.1/d" });
    expect(d.status).toBe(201);
    for (const r of [b, d]) await post(`/api/jobs/${JSON.parse(r.body).id}/stop`, {});
    await new Promise((r) => setTimeout(r, 20));
  });

  it("keeps the render options in their ranges", async () => {
    const job = await post("/api/jobs", { url: "http://127.0.0.1/e" });
    expect(job.status).toBe(201);
    const id = JSON.parse(job.body).id as string;
    expect(clamp(99999, 360, 1920)).toBe(1920);
    expect(clamp("1080", 360, 1920)).toBeUndefined();
    expect(clamp(10, 360, 1920)).toBe(360);
    await new Promise((r) => setTimeout(r, 20));
    expect((await post(`/api/jobs/${id}/render`, { momentId: "m1", options: { aspect: "4:3" } })).status).toBe(400);
    expect((await post(`/api/jobs/${id}/render`, { momentId: "m1", options: { height: 99999 } })).status).toBe(200);
    expect(renders.at(-1)?.height).toBe(1920);
  });
});

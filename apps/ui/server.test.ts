import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUiServer, type UiServer } from "./server.js";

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

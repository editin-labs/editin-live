// The guard proxy with real ffmpeg and yt-dlp. Server A is "public" (the test policy allows it);
// server B is on 127.0.0.1 and must never get a request.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGuardProxy, type GuardEvent, type GuardProxy } from "./guard-proxy.js";
import { FFMPEG_FILE_PROTOCOLS, FFMPEG_NET_PROTOCOLS, isBlockedAddress, safeFetch, UnsafeUrlError } from "./safe-url.js";
import { ytdlpBaseArgs } from "./ytdlp.js";
import { writeFileSync } from "node:fs";

const has = (cmd: string, flag = "-version") => {
  try {
    execFileSync(cmd, [flag], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasFfmpeg = has("ffmpeg");
const hasYtdlp = has("yt-dlp", "--version");

const listen = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port)));
const runTool = (cmd: string, args: string[]) => new Promise<number>((done) => execFile(cmd, args, (e) => done(e ? Number((e as { code?: number }).code ?? 1) : 0)));

let dir: string;
let a: Server, b: Server;
let aPort: number, bPort: number;
let bHits = 0;
let proxy: GuardProxy;
let openProxy: GuardProxy;
const events: GuardEvent[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "editin-live-guard-"));
  if (hasFfmpeg) execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "aac", join(dir, "a.m4a")]);
  b = createServer((_req, res) => {
    bHits++;
    res.end("secret");
  });
  bPort = await listen(b);
  a = createServer((req, res) => {
    if (req.url === "/redirect.mp4") return void res.writeHead(302, { location: `http://127.0.0.1:${bPort}/v.mp4` }).end();
    if (req.url === "/bad.m3u8") return void res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nhttp://127.0.0.1:${bPort}/seg.ts\n#EXT-X-ENDLIST\n`);
    if (req.url === "/a.m4a") return void res.end(readFileSync(join(dir, "a.m4a")));
    if (req.url === "/hello") return void res.end("hello");
    res.writeHead(404).end();
  });
  aPort = await listen(a);
  // The test policy: server A counts as public, all else on this computer is blocked.
  const blocked = (ip: string, port: number) => isBlockedAddress(ip) && port !== aPort;
  proxy = await createGuardProxy({ blocked, env: {}, onEvent: (e) => events.push(e) });
  openProxy = await createGuardProxy({ blocked, env: { EDITIN_LIVE_ALLOW_PRIVATE_LINKS: "1" } });
});

afterAll(async () => {
  await Promise.all([proxy.close(), openProxy.close()]);
  a.close();
  b.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One request to a proxy: CONNECT host:port, or GET with a full link. */
function viaProxy(p: GuardProxy, method: "GET" | "CONNECT", target: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port: p.port, method, path: target });
    req.on("connect", (res, socket) => {
      socket.destroy();
      done({ status: res.statusCode ?? 0, body: "" });
    });
    req.on("response", (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString()));
      res.on("end", () => done({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", fail);
    req.end();
  });
}

describe("guard proxy", () => {
  it("forwards to an allowed host and refuses a blocked one", async () => {
    expect(await viaProxy(proxy, "GET", `http://127.0.0.1:${aPort}/hello`)).toEqual({ status: 200, body: "hello" });
    expect((await viaProxy(proxy, "GET", `http://127.0.0.1:${bPort}/`)).status).toBe(403);
    expect((await viaProxy(proxy, "CONNECT", `127.0.0.1:${bPort}`)).status).toBe(403);
    expect((await viaProxy(proxy, "CONNECT", `127.0.0.1:${aPort}`)).status).toBe(200);
    expect(bHits).toBe(0);
  });

  it("refuses a request that is not in proxy form (a web page)", async () => {
    expect((await viaProxy(proxy, "GET", "/hello")).status).toBe(400);
  });

  it("lets EDITIN_LIVE_ALLOW_PRIVATE_LINKS=1 through", async () => {
    expect(await viaProxy(openProxy, "GET", `http://127.0.0.1:${bPort}/`)).toEqual({ status: 200, body: "secret" });
    bHits = 0;
  });

  it.skipIf(!hasFfmpeg)("lets ffmpeg read an allowed link through the proxy", async () => {
    events.length = 0;
    const code = await runTool("ffmpeg", ["-v", "error", ...FFMPEG_NET_PROTOCOLS, "-http_proxy", proxy.url, "-i", `http://127.0.0.1:${aPort}/a.m4a`, "-f", "null", "-"]);
    expect(code).toBe(0);
    expect(events.some((e) => e.port === aPort && !e.blocked)).toBe(true);
  });

  it.skipIf(!hasFfmpeg)("stops ffmpeg at a redirect to this computer", async () => {
    const code = await runTool("ffmpeg", ["-v", "error", ...FFMPEG_NET_PROTOCOLS, "-http_proxy", proxy.url, "-i", `http://127.0.0.1:${aPort}/redirect.mp4`, "-f", "null", "-"]);
    expect(code).not.toBe(0);
    expect(bHits).toBe(0);
  });

  it.skipIf(!hasFfmpeg)("stops ffmpeg at a playlist segment on this computer", async () => {
    const code = await runTool("ffmpeg", ["-v", "error", ...FFMPEG_NET_PROTOCOLS, "-http_proxy", proxy.url, "-i", `http://127.0.0.1:${aPort}/bad.m3u8`, "-f", "null", "-"]);
    expect(code).not.toBe(0);
    expect(bHits).toBe(0);
  });

  it.skipIf(!hasFfmpeg)("stops ffmpeg https to this computer (CONNECT)", async () => {
    events.length = 0;
    const code = await runTool("ffmpeg", ["-v", "error", ...FFMPEG_NET_PROTOCOLS, "-http_proxy", proxy.url, "-i", `https://127.0.0.1:${bPort}/x.m3u8`, "-f", "null", "-"]);
    expect(code).not.toBe(0);
    expect(events).toContainEqual(expect.objectContaining({ kind: "connect", port: bPort, blocked: true }));
    expect(bHits).toBe(0);
  });

  it.skipIf(!hasYtdlp)("stops yt-dlp at a redirect to this computer", async () => {
    const code = await runTool("yt-dlp", ["--no-warnings", "--proxy", proxy.url, "--simulate", `http://127.0.0.1:${aPort}/redirect.mp4`]);
    expect(code).not.toBe(0);
    expect(bHits).toBe(0);
  }, 60_000);
});

describe("local files", () => {
  it.skipIf(!hasFfmpeg)("cannot make ffmpeg open a link from a local playlist or list", async () => {
    const m3u8 = join(dir, "local.m3u8");
    writeFileSync(m3u8, `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nhttp://127.0.0.1:${bPort}/seg.ts\n#EXT-X-ENDLIST\n`);
    const list = join(dir, "list.ffconcat");
    writeFileSync(list, `ffconcat version 1.0\nfile 'http://127.0.0.1:${bPort}/x.png'\n`);
    expect(await runTool("ffmpeg", ["-v", "error", ...FFMPEG_FILE_PROTOCOLS, "-i", m3u8, "-f", "null", "-"])).not.toBe(0);
    expect(await runTool("ffmpeg", ["-v", "error", ...FFMPEG_FILE_PROTOCOLS, "-f", "concat", "-safe", "0", "-i", list, "-f", "null", "-"])).not.toBe(0);
    expect(bHits).toBe(0);
    // A normal local file still works.
    expect(await runTool("ffmpeg", ["-v", "error", ...FFMPEG_FILE_PROTOCOLS, "-i", join(dir, "a.m4a"), "-f", "null", "-"])).toBe(0);
  });

  it("sends every yt-dlp call through the guard proxy", async () => {
    const args = await ytdlpBaseArgs();
    const i = args.indexOf("--proxy");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(args[i + 1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });
});

describe("safeFetch", () => {
  it("connects to the address that it checked (DNS rebinding)", async () => {
    // The first answer is public, the next one is this computer: the second answer must be refused.
    let calls = 0;
    const lookup = async () => (calls++ === 0 ? ["8.8.8.8"] : ["127.0.0.1"]);
    await expect(safeFetch(`http://rebind.example:${bPort}/`, {}, { lookup, env: {} })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(bHits).toBe(0);
  });

  it("reads a link through the pinned connection", async () => {
    const res = await safeFetch(`http://pinned.example:${aPort}/hello`, {}, { lookup: async () => ["127.0.0.1"], env: { EDITIN_LIVE_ALLOW_PRIVATE_LINKS: "1" } });
    expect(await res.text()).toBe("hello");
  });
});

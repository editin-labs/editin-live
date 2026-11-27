// The guard proxy: a small HTTP and CONNECT proxy on 127.0.0.1 that yt-dlp and ffmpeg use.
// checkUrl checks only the first link. After it, yt-dlp and ffmpeg follow redirects, read media links
// in pages and HLS playlists, and do their own DNS lookups (so DNS rebinding works). Through this
// proxy, each connection gets the check: the proxy resolves the host, refuses a private address,
// and connects to the same address that it checked (no second lookup).
// EDITIN_LIVE_ALLOW_PRIVATE_LINKS=1 turns the check off; the proxy still forwards the requests.

import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { FFMPEG_NET_PROTOCOLS, guardedAddress, type GuardCheck } from "./safe-url.js";

export type GuardEvent = { kind: "http" | "connect"; host: string; port: number; address: string | null; blocked: boolean };

export type GuardOptions = GuardCheck & {
  /** Called for each connection, for tests and logs. */
  onEvent?: (event: GuardEvent) => void;
};

export type GuardProxy = { port: number; url: string; server: Server; close(): Promise<void> };

/** Starts a guard proxy on 127.0.0.1 and a free port. */
export function createGuardProxy(opts: GuardOptions = {}): Promise<GuardProxy> {
  const server = createServer((req, res) => void forward(req, res, opts));
  server.on("connect", (req: IncomingMessage, socket: Duplex, head: Buffer) => void tunnel(req, socket, head, opts));
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      done({ port, url: `http://127.0.0.1:${port}`, server, close: () => new Promise<void>((ok) => server.close(() => ok())) });
    });
  });
}

/** A plain http request in proxy form ("GET http://host/path"). */
async function forward(req: IncomingMessage, res: ServerResponse, opts: GuardOptions): Promise<void> {
  let target: URL;
  try {
    target = new URL(req.url ?? "");
    if (target.protocol !== "http:") throw new Error("not http");
  } catch {
    // Only a proxy client sends a full link. A page (or a DNS rebinding page) sends a path.
    res.writeHead(400, { "content-type": "text/plain" }).end("This is the editin-live guard proxy.");
    return;
  }
  const port = Number(target.port || 80);
  let pinned;
  try {
    pinned = await guardedAddress(target.hostname, port, opts);
    opts.onEvent?.({ kind: "http", host: target.hostname, port, address: pinned.address, blocked: false });
  } catch (e) {
    opts.onEvent?.({ kind: "http", host: target.hostname, port, address: null, blocked: true });
    res.writeHead(403, { "content-type": "text/plain" }).end(e instanceof Error ? e.message : "Refused.");
    return;
  }
  const headers = { ...req.headers };
  delete headers["proxy-connection"];
  delete headers["proxy-authorization"];
  const up = request(
    { host: pinned.address, family: pinned.family, port, method: req.method, path: `${target.pathname}${target.search}`, headers: { ...headers, host: target.host }, setHost: false },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end();
  });
  req.pipe(up);
}

/** A CONNECT tunnel (https). The proxy connects to the checked address. */
async function tunnel(req: IncomingMessage, socket: Duplex, head: Buffer, opts: GuardOptions): Promise<void> {
  socket.on("error", () => socket.destroy());
  const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
  if (!m) {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const host = m[1]!;
  const port = Number(m[2]);
  let pinned;
  try {
    pinned = await guardedAddress(host, port, opts);
    opts.onEvent?.({ kind: "connect", host, port, address: pinned.address, blocked: false });
  } catch {
    opts.onEvent?.({ kind: "connect", host, port, address: null, blocked: true });
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const up: Socket = connect({ host: pinned.address, port, family: pinned.family }, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  socket.on("close", () => up.destroy());
}

let shared: Promise<GuardProxy> | null = null;

/** The guard proxy of this process. It starts on the first call and does not keep the process alive. */
export function guardProxy(): Promise<GuardProxy> {
  shared ??= createGuardProxy().then((p) => {
    p.server.unref();
    return p;
  });
  return shared;
}

/** The yt-dlp arguments that send all its network calls through the guard proxy. */
export async function ytdlpProxyArgs(): Promise<string[]> {
  return ["--proxy", (await guardProxy()).url];
}

/**
 * The ffmpeg input options for a network link: only network protocols, and all of them through the
 * guard proxy. -http_proxy covers http, and https too (the tls protocol opens a CONNECT tunnel with
 * httpproxy). The HLS demuxer passes http_proxy on to the variant and segment requests.
 */
export async function ffmpegNetArgs(): Promise<string[]> {
  return [...FFMPEG_NET_PROTOCOLS, "-http_proxy", (await guardProxy()).url];
}

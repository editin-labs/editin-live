// The local server of the editin-live page.
// It serves the built page (dist/) and a small API over node:http:
//   POST /api/jobs                 {url, options}       -> {id}
//   GET  /api/jobs/:id/events      Server-Sent Events of JobEvents (replays past events)
//   POST /api/jobs/:id/render      {momentId, options}  -> RenderedClip (+ mp4Url, srtUrl)
//   POST /api/jobs/:id/stop                             -> {ok}
//   GET  /files/:id/:name          the MP4 and SRT files (with Range support)
// Each request must name this server in its Host header (127.0.0.1 or localhost and the port), so a
// DNS rebinding page cannot use it. Each /api and /files request must also send the token of this
// server: the "X-Editin-Live-Token" header, or "?token=" for EventSource and the video player.
// EDITIN_LIVE_FAKE=1 uses a fake engine, so the page works before the real engine is ready.

import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { basename, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  JobEvent,
  Llm,
  Moment,
  RenderMomentFn,
  RenderOptions,
  RenderedClip,
  Segment,
  Source,
  Transcriber,
  WatchFn,
  WatchOptions,
} from "@editin/live-core";
import { checkUrl } from "@editin/live-core";
import { fakeRenderMoment, fakeWatch } from "./server/fake.js";

/** The engine that the server calls. The CLI can pass its own; else the server loads @editin/live-core. */
export type UiEngine = {
  watch: WatchFn;
  renderMoment: RenderMomentFn;
  /** Gives the transcriber and the model for a new job. */
  deps?: () => Promise<{ transcriber: Transcriber; llm: Llm }> | { transcriber: Transcriber; llm: Llm };
};

export type UiServerOptions = {
  /** Default 4317. Use 0 for a free port. */
  port?: number;
  /** Default 127.0.0.1 (this computer only). */
  host?: string;
  /** Where jobs keep their files. Default <cwd>/.editin-live/jobs. */
  workRoot?: string;
  /** Use the fake engine. Default: true when EDITIN_LIVE_FAKE=1. */
  fake?: boolean;
  /** An engine to use in place of @editin/live-core. */
  engine?: UiEngine;
  /** Serve the built page from this folder. Default: dist/ next to this file. */
  staticDir?: string;
  /** The token that /api and /files need. Default: EDITIN_LIVE_TOKEN, else a new random token. */
  token?: string;
  /** At most this many jobs run at the same time. Default 2, the same as the MCP server. */
  maxJobs?: number;
};

/** `url` opens the page with the token in it. */
export type UiServer = { url: string; port: number; token: string; server: Server; close(): Promise<void> };

/** The header that carries the token. */
export const TOKEN_HEADER = "x-editin-live-token";

/** The job options that the page can send. */
type JobOptions = { rewind?: number; window?: number; maxMoments?: number; language?: string };
/** The render options that the page can send. */
type ClipOptions = { aspect?: RenderOptions["aspect"]; captions?: boolean; height?: number };

/** The state of a job, sent as an SSE "state" event next to the JobEvents. */
type JobState = "running" | "done" | "stopped" | "failed";

type UiJob = {
  id: string;
  url: string;
  workDir: string;
  events: JobEvent[];
  state: JobState;
  source: Source | null;
  segments: Segment[];
  moments: Map<string, Moment>;
  /** Files that /files may send, by name. */
  files: Map<string, string>;
  renders: Map<string, Promise<RenderedClip>>;
  clients: Set<ServerResponse>;
  abort: AbortController;
};

const here = fileURLToPath(new URL(".", import.meta.url));

export async function startUiServer(options: UiServerOptions = {}): Promise<UiServer> {
  const host = options.host ?? "127.0.0.1";
  const workRoot = resolve(options.workRoot ?? join(process.cwd(), ".editin-live", "jobs"));
  // In the npm package the built page is in a "ui" folder beside this file; in the repo it is in dist.
  const staticDir = resolve(options.staticDir ?? (existsSync(join(here, "ui")) ? join(here, "ui") : join(here, "dist")));
  const fake = options.fake ?? process.env.EDITIN_LIVE_FAKE === "1";
  const jobs = new Map<string, UiJob>();
  const token = options.token || process.env.EDITIN_LIVE_TOKEN || randomBytes(24).toString("base64url");
  // The Host values that this server accepts. They get the port when the server listens.
  let allowedHosts = new Set<string>();
  let enginePromise: Promise<UiEngine> | null = null;

  const getEngine = (): Promise<UiEngine> => {
    if (options.engine) return Promise.resolve(options.engine);
    if (fake) return Promise.resolve({ watch: fakeWatch, renderMoment: fakeRenderMoment });
    enginePromise ??= loadCoreEngine();
    return enginePromise;
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { error: messageOf(error) });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";

    // DNS rebinding: a page on another site can point its own name at 127.0.0.1. Its requests then
    // carry that name in the Host header, so refuse each Host that is not this server.
    if (!allowedHosts.has((req.headers.host ?? "").toLowerCase())) return sendText(res, 403, "This server answers only on 127.0.0.1 and localhost.");

    if (path.startsWith("/api/") || path.startsWith("/files/")) {
      if (!hasToken(req, url, token)) {
        return sendJson(res, 401, { error: "The token is missing or wrong. Open the page from the link that editin-live shows in the terminal." });
      }
    }

    if (path.startsWith("/api/")) {
      // A web page on another site must not start jobs on this computer.
      if (method !== "GET" && !sameOrigin(req)) return sendJson(res, 403, { error: "Requests from other sites are not allowed." });

      if (method === "POST" && path === "/api/jobs") return createJob(req, res);
      const match = /^\/api\/jobs\/([\w-]+)\/(events|render|stop)$/.exec(path);
      const job = match ? jobs.get(match[1]!) : undefined;
      if (match && !job) return sendJson(res, 404, { error: "This job does not exist. Start again." });
      if (job && match![2] === "events" && method === "GET") return streamEvents(req, res, job, url);
      if (job && match![2] === "render" && method === "POST") return renderClip(req, res, job);
      if (job && match![2] === "stop" && method === "POST") return stopJob(res, job);
      if (method === "GET" && path === "/api/health") return sendJson(res, 200, { ok: true, fake });
      return sendJson(res, 404, { error: "Not found." });
    }

    const fileMatch = /^\/files\/([\w-]+)\/([^/]+)$/.exec(path);
    if (fileMatch && (method === "GET" || method === "HEAD")) {
      const job = jobs.get(fileMatch[1]!);
      const file = job?.files.get(decodeURIComponent(fileMatch[2]!));
      if (!file) return sendText(res, 404, "Not found.");
      return sendFile(req, res, file, url.searchParams.has("download"));
    }

    if (method === "GET" || method === "HEAD") return sendStatic(req, res, path);
    sendText(res, 405, "Method not allowed.");
  }

  async function createJob(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson(req);
    const link = normalizeLink(typeof body?.url === "string" ? body.url : "");
    if (!link) return sendJson(res, 400, { error: "Enter a full link that starts with https://" });
    // A link must not point at this computer or a private network.
    try {
      await checkUrl(link);
    } catch (error) {
      return sendJson(res, 400, { error: messageOf(error) });
    }
    const opts = (body?.options ?? {}) as JobOptions;

    let engine: UiEngine;
    let deps: { transcriber: Transcriber; llm: Llm };
    try {
      engine = await getEngine();
      deps = engine.deps ? await engine.deps() : (fakeDeps as { transcriber: Transcriber; llm: Llm });
    } catch (error) {
      return sendJson(res, 503, { error: messageOf(error) });
    }

    // Each job uses the CPU, the network and the disk for a long time: allow only a few at once.
    // No await comes between the count and jobs.set, so two requests cannot both pass.
    const maxJobs = options.maxJobs ?? 2;
    const running = [...jobs.values()].filter(j => j.state === "running").length;
    if (running >= maxJobs) {
      return sendJson(res, 429, { error: `${running} jobs run now, and the limit is ${maxJobs}. Stop one, or wait for one to end.` });
    }
    const id = randomUUID().slice(0, 8);
    const workDir = join(workRoot, id);
    const job: UiJob = {
      id, url: link, workDir, events: [], state: "running", source: null, segments: [],
      moments: new Map(), files: new Map(), renders: new Map(), clients: new Set(), abort: new AbortController(),
    };
    jobs.set(id, job);
    await mkdir(workDir, { recursive: true });
    sendJson(res, 201, { id });

    const watchOpts: WatchOptions = {
      workDir,
      transcriber: deps.transcriber,
      llm: deps.llm,
      rewind: clamp(opts.rewind, 1, 6 * 3600),
      window: clamp(opts.window, 10, 600),
      maxMoments: clamp(opts.maxMoments, 1, 50),
      language: typeof opts.language === "string" ? opts.language : undefined,
      signal: job.abort.signal,
    };
    void runJob(job, engine, watchOpts);
  }

  async function runJob(job: UiJob, engine: UiEngine, watchOpts: WatchOptions): Promise<void> {
    let sawDone = false;
    let sawFatal = false;
    try {
      for await (const event of engine.watch(job.url, watchOpts)) {
        if (event.type === "done") sawDone = true;
        if (event.type === "error" && event.fatal) sawFatal = true;
        push(job, event);
        if (job.abort.signal.aborted) break;
      }
    } catch (error) {
      if (!job.abort.signal.aborted) {
        sawFatal = true;
        push(job, { type: "error", message: messageOf(error), fatal: true });
      }
    }
    if (job.abort.signal.aborted) {
      if (!sawDone) push(job, { type: "done", moments: job.moments.size });
      setState(job, "stopped");
    } else if (sawFatal) {
      setState(job, "failed");
    } else {
      if (!sawDone) push(job, { type: "done", moments: job.moments.size });
      setState(job, "done");
    }
  }

  function push(job: UiJob, event: JobEvent): void {
    if (event.type === "source") job.source = event.source;
    if (event.type === "transcript") job.segments.push(...event.segments);
    if (event.type === "moment") job.moments.set(event.moment.id, event.moment);
    if (event.type === "rendered") registerClip(job, event.clip);
    job.events.push(event);
    const id = job.events.length - 1;
    for (const client of job.clients) writeSse(client, "message", event, id);
  }

  function setState(job: UiJob, state: JobState): void {
    job.state = state;
    for (const client of job.clients) writeSse(client, "state", { state });
  }

  function registerClip(job: UiJob, clip: RenderedClip): RenderedClip & { mp4Url: string; srtUrl: string } {
    const mp4Name = basename(clip.mp4);
    const srtName = basename(clip.srt);
    job.files.set(mp4Name, clip.mp4);
    job.files.set(srtName, clip.srt);
    return {
      ...clip,
      mp4Url: `/files/${job.id}/${encodeURIComponent(mp4Name)}`,
      srtUrl: `/files/${job.id}/${encodeURIComponent(srtName)}`,
    };
  }

  function streamEvents(req: IncomingMessage, res: ServerResponse, job: UiJob, url: URL): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    // Replay: send each event after the last one the page saw.
    const last = Number(req.headers["last-event-id"] ?? url.searchParams.get("from") ?? -1);
    const from = Number.isFinite(last) ? last + 1 : 0;
    for (let i = Math.max(0, from); i < job.events.length; i++) writeSse(res, "message", job.events[i], i);
    writeSse(res, "state", { state: job.state });
    job.clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      clearInterval(ping);
      job.clients.delete(res);
    });
  }

  async function renderClip(req: IncomingMessage, res: ServerResponse, job: UiJob): Promise<void> {
    const body = await readJson(req);
    const moment = job.moments.get(String(body?.momentId ?? ""));
    if (!moment) return sendJson(res, 404, { error: "This moment does not exist." });
    if (!job.source) return sendJson(res, 409, { error: "The source is not known yet." });
    const opts = (body?.options ?? {}) as ClipOptions;
    if (opts.aspect !== undefined && !ASPECTS.includes(opts.aspect)) return sendJson(res, 400, { error: `The aspect must be one of ${ASPECTS.join(", ")}.` });

    // Two clicks on the same moment share one render.
    let pending = job.renders.get(moment.id);
    if (!pending) {
      const source = job.source;
      pending = getEngine().then(engine =>
        engine.renderMoment(source, moment, job.segments, {
          outDir: join(job.workDir, "clips"),
          aspect: opts.aspect ?? "9:16",
          captions: typeof opts.captions === "boolean" ? opts.captions : true,
          height: clamp(opts.height, 360, 1920),
          watermark: false,
        }),
      );
      job.renders.set(moment.id, pending);
    }
    try {
      const clip = await pending;
      const withUrls = registerClip(job, clip);
      if (!job.events.some(e => e.type === "rendered" && e.clip.momentId === clip.momentId)) push(job, { type: "rendered", clip });
      sendJson(res, 200, withUrls);
    } catch (error) {
      job.renders.delete(moment.id);
      sendJson(res, 500, { error: messageOf(error) });
    }
  }

  function stopJob(res: ServerResponse, job: UiJob): void {
    if (job.state === "running") job.abort.abort();
    sendJson(res, 200, { ok: true });
  }

  async function sendStatic(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const target = resolve(staticDir, "." + decodeURIComponent(path));
    const inside = target === staticDir || target.startsWith(staticDir + sep);
    let file = inside && path !== "/" && existsSync(target) && (await stat(target)).isFile() ? target : join(staticDir, "index.html");
    if (!existsSync(file)) {
      return sendText(res, 200, "The page is not built yet. Run `pnpm --filter @editin/live-ui build`, or use `pnpm --filter @editin/live-ui dev`.");
    }
    const type = MIME[extname(file)] ?? "application/octet-stream";
    const cache = file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cache });
    if (req.method === "HEAD") return void res.end();
    res.end(await readFile(file));
  }

  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(options.port ?? 4317, host, () => ok());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? 4317);
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const shownHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;

  return {
    url: `http://${shownHost}:${port}/?token=${encodeURIComponent(token)}`,
    port,
    token,
    server,
    close: () =>
      new Promise<void>(done => {
        for (const job of jobs.values()) {
          job.abort.abort();
          for (const client of job.clients) client.end();
        }
        server.close(() => done());
      }),
  };
}

// ---------- The engine ----------

const fakeDeps = {
  transcriber: { name: "fake", transcribe: async () => [] },
  llm: { name: "fake", json: async () => { throw new Error("fake"); } },
};

/** Loads the real engine from @editin/live-core. */
async function loadCoreEngine(): Promise<UiEngine> {
  const core = (await import("@editin/live-core")) as Record<string, unknown>;
  const watch = core.watch as WatchFn | undefined;
  const renderMoment = core.renderMoment as RenderMomentFn | undefined;
  if (typeof watch !== "function" || typeof renderMoment !== "function") {
    throw new Error("The engine is not ready yet. Start the page with EDITIN_LIVE_FAKE=1 to try it with fake moments.");
  }
  // The core can give a transcriber and a model from the environment. Try the names it may use.
  const pick = (...names: string[]) => names.map(n => core[n]).find(f => typeof f === "function") as (() => unknown) | undefined;
  const makeTranscriber = pick("createTranscriberFromEnv", "transcriberFromEnv", "createTranscriber");
  const makeLlm = pick("createLlmFromEnv", "llmFromEnv", "createLlm");
  return {
    watch,
    renderMoment,
    deps: async () => {
      if (!makeTranscriber || !makeLlm) {
        throw new Error("Set up a transcriber and a model first. Run `editin-live setup`, or start the page from the CLI.");
      }
      return { transcriber: (await makeTranscriber()) as Transcriber, llm: (await makeLlm()) as Llm };
    },
  };
}

// ---------- Helpers ----------

/** Returns a full https link, or null. Adds https:// when the scheme is missing. */
export function normalizeLink(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // curl and the CLI send no Origin.
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** True when the request sends the token, in the header or in "?token=". */
export function hasToken(req: IncomingMessage, url: URL, token: string): boolean {
  const header = req.headers[TOKEN_HEADER];
  const sent = (typeof header === "string" ? header : undefined) ?? url.searchParams.get("token") ?? "";
  const a = Buffer.from(sent);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A number from the page, kept in [min, max]. Undefined when it is not a positive number. */
export function clamp(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(max, Math.max(min, value));
}

const ASPECTS: readonly string[] = ["9:16", "1:1", "16:9"];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error("The request is too large.");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return null;
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeSse(res: ServerResponse, event: string, data: unknown, id?: number): void {
  let text = event === "message" ? "" : `event: ${event}\n`;
  if (id !== undefined) text += `id: ${id}\n`;
  text += `data: ${JSON.stringify(data)}\n\n`;
  res.write(text);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

/** Sends a file. Supports one byte range ("Range: bytes=a-b"), so the video player can seek. */
async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, download: boolean): Promise<void> {
  let info;
  try {
    info = await stat(file);
  } catch {
    return sendText(res, 404, "Not found.");
  }
  const size = info.size;
  const headers: Record<string, string | number> = {
    "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  };
  if (download) headers["Content-Disposition"] = `attachment; filename="${basename(file).replace(/"/g, "")}"`;

  const range = req.headers.range;
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (range && match) {
    let start = match[1] ? Number(match[1]) : NaN;
    let end = match[2] ? Number(match[2]) : NaN;
    if (Number.isNaN(start)) {
      // "bytes=-500": the last 500 bytes.
      start = Math.max(0, size - (Number.isNaN(end) ? 0 : end));
      end = size - 1;
    } else if (Number.isNaN(end) || end >= size) {
      end = size - 1;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return void res.end();
    }
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return void res.end();
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": size });
  if (req.method === "HEAD") return void res.end();
  createReadStream(file).pipe(res);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".srt": "application/x-subrip; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
};

// ---------- Run as a program ----------

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.EDITIN_LIVE_PORT ?? process.env.PORT ?? 4317);
  startUiServer({ port }).then(
    ({ url }) => {
      const mode = process.env.EDITIN_LIVE_FAKE === "1" ? " (fake engine)" : "";
      console.log(`editin-live page: ${url}${mode}`);
    },
    (error: unknown) => {
      console.error(`Could not start the page: ${messageOf(error)}`);
      process.exit(1);
    },
  );
}

// The editin-live MCP server (stdio). AI agents use it to turn a talk to camera (live or recorded) into an edited video.
// Nothing here may write to stdout: stdout carries the MCP messages. Logs go to stderr.

import { realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { JobManager, type JobState } from "./jobs.js";
import { checkUrl, edit, liveEdit, loadLook, mergeLooks, pickLlm, pickTranscriber, sendToEditin, type EditResult } from "@editin/live-core";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export { JobManager, jobsRoot, type JobState, type StartOptions } from "./jobs.js";

const VERSION = "0.1.0";

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(e: unknown): CallToolResult {
  return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
}

/** What an agent needs from a job, in a small shape. */
function summary(j: JobState, since = 0) {
  return {
    job_id: j.id,
    status: j.status,
    source: j.source && { title: j.source.title, kind: j.source.kind, duration: j.source.duration, site: j.source.site, url: j.source.url },
    transcribed_to_seconds: Math.round(j.transcribedTo),
    moments: j.moments.slice(since).map((m) => ({
      moment_id: m.id,
      start: m.start,
      end: m.end,
      title: m.title,
      hook: m.hook,
      why: m.why,
      score: m.score,
    })),
    next_since: j.moments.length,
    clips: j.clips.map((c) => ({ moment_id: c.momentId, mp4: c.mp4, srt: c.srt, duration: c.duration })),
    errors: j.errors.slice(-5),
    work_dir: j.workDir,
  };
}

const renderShape = {
  aspect: z.enum(["9:16", "1:1", "16:9"]).optional().describe('Frame shape. Default "9:16" (vertical, for TikTok, Reels and Shorts).'),
  captions: z.boolean().optional().describe("Burn word-by-word captions into the video. Default true."),
  hd: z.boolean().optional().describe("Render at 1920 px high instead of 1280. Slower."),
};

function renderOpts(o: { aspect?: "9:16" | "1:1" | "16:9"; captions?: boolean; hd?: boolean }) {
  return { aspect: o.aspect, captions: o.captions, height: o.hd ? 1920 : undefined };
}

/**
 * The brand file of the MCP server: only the path that the user sets in EDITIN_LIVE_BRAND.
 * The server does not read editin-live.json from its folder, because an agent can write files there.
 */
export function brandLook(env: Record<string, string | undefined> = process.env) {
  const path = env.EDITIN_LIVE_BRAND?.trim();
  return path ? loadLook(path) : null;
}

/**
 * The real path of a local file that an agent gives to edit_video. The file must be inside one of
 * the folders in EDITIN_LIVE_INPUT_DIRS (a list split by the OS path delimiter), default ~/Movies,
 * ~/Downloads and ~/Desktop. A dot folder, a dot file (for example ~/.ssh) and ~/Library are never
 * allowed, also when EDITIN_LIVE_INPUT_DIRS names them. Links (symlinks) are followed first, so a
 * link cannot point outside. The CLI does not use this check.
 */
export function checkInputFile(input: string, env: Record<string, string | undefined> = process.env, home = homedir()): string {
  const given = input.startsWith("file://") ? fileURLToPath(input) : input;
  let real: string;
  try {
    real = realpathSync(resolve(given));
    if (!statSync(real).isFile()) throw new Error("not a file");
  } catch {
    throw new Error(`There is no file at ${given}.`);
  }
  const custom = env.EDITIN_LIVE_INPUT_DIRS?.split(delimiter).map((d) => d.trim()).filter(Boolean);
  const dirs = custom?.length ? custom : ["Movies", "Downloads", "Desktop"].map((d) => join(home, d));
  const refused = () => new Error(`editin-live does not read files in dot folders (such as ~/.ssh) or in ~/Library.`);
  if (real.split(sep).some((part) => part.startsWith("."))) throw refused();
  let realHome = home;
  try {
    realHome = realpathSync(home);
  } catch {
    // No home folder: only the dot check applies.
  }
  const library = join(realHome, "Library");
  if (real === library || real.startsWith(library + sep)) throw refused();
  for (const dir of dirs) {
    let root: string;
    try {
      root = realpathSync(resolve(dir));
    } catch {
      continue;
    }
    if (!real.startsWith(root.endsWith(sep) ? root : root + sep)) continue;
    return real;
  }
  throw new Error(`editin-live reads local files only from ${dirs.join(", ")}. To allow other folders, set EDITIN_LIVE_INPUT_DIRS in the MCP config.`);
}

/** The folder of the MCP edits: EDITIN_LIVE_HOME/edits, default ~/.editin-live/edits. */
export function editsRoot(env: Record<string, string | undefined> = process.env): string {
  return join(env.EDITIN_LIVE_HOME ?? join(homedir(), ".editin-live"), "edits");
}

/**
 * The edit.json of an out_dir that an agent gives to send_to_editin. Its real path must be inside the
 * edits folder of this server, and the file must be edit.json. So an agent cannot send other files.
 */
export function checkOutDir(outDir: string, env: Record<string, string | undefined> = process.env): string {
  const refuse = () => new Error(`send_to_editin sends only edits in ${editsRoot(env)}. Send the edit_id, or the out_dir of an edit that this server made.`);
  let root: string;
  let plan: string;
  try {
    root = realpathSync(editsRoot(env));
    const real = realpathSync(resolve(outDir));
    const dir = statSync(real).isDirectory() ? real : basename(real) === "edit.json" ? dirname(real) : null;
    if (!dir) throw refuse();
    plan = realpathSync(join(dir, "edit.json"));
  } catch {
    throw refuse();
  }
  if (!plan.startsWith(root + sep) || basename(plan) !== "edit.json") throw refuse();
  return plan;
}

export type McpOptions = {
  /** Default: process.env. */
  env?: Record<string, string | undefined>;
  /** For tests: the edit functions. */
  edit?: typeof edit;
  liveEdit?: typeof liveEdit;
  /** At most this many edits run at the same time. Default 2. */
  maxRunning?: number;
  /** A finished edit leaves this server session after this time, in ms. Default 1 hour. */
  keepMs?: number;
};

export function createMcpServer(jobs = new JobManager(), opts: McpOptions = {}): McpServer {
  const server = new McpServer({ name: "editin-live", version: VERSION });
  const env = opts.env ?? process.env;
  const runEdit = opts.edit ?? edit;
  const runLiveEdit = opts.liveEdit ?? liveEdit;
  const maxRunning = opts.maxRunning ?? 2;
  const keepMs = opts.keepMs ?? 60 * 60 * 1000;

  // Edits run in the server process. An agent waits a short time, then asks again with get_edit.
  const edits = new Map<string, { status: "running" | "done" | "failed"; input: string; log: string[]; result?: EditResult; error?: string; done: Promise<void>; stop: AbortController; live: { recorded: number; transcribed: number } | null; captions?: boolean }>();
  const editView = (id: string) => {
    const e = edits.get(id)!;
    if (e.status !== "done" || !e.result) return { edit_id: id, status: e.status, live: e.live ? { recorded_seconds: Math.round(e.live.recorded), transcribed_seconds: Math.round(e.live.transcribed), hint: "Call stop_edit to end the recording and make the edit." } : null, progress: e.log.slice(-3), error: e.error ?? null };
    const r = e.result;
    return {
      edit_id: id, status: "done", title: r.title,
      raw_seconds: Math.round(r.plan.sourceDuration), edited_seconds: Math.round(r.plan.editedDuration), cuts: r.plan.cuts.length,
      mp4: r.mp4, srt: r.srt, chapters_file: r.chaptersFile, plan_file: r.planFile,
      chapters: r.chapters.map((c) => ({ start: c.start, title: c.title })),
    };
  };

  server.registerTool(
    "edit_video",
    {
      title: "Edit a live stream (or a recording)",
      description:
        "Edits a live stream while it runs: give the link of a stream that is live now (YouTube, Twitch). It records and transcribes as the person talks; call stop_edit to end it, or it ends with the stream, and the edited video is ready about a minute later. " +
        "It also edits recordings: a link to a past video or a local file of a person who talks to a camera. " +
        "It cuts dead air, long pauses, filler words (um, uh), repeated words, retakes and setup talk, adds a small zoom on every other cut, burns in word captions (style: bold, clean or karaoke), and writes a title and YouTube chapters. A brand file (the path in the EDITIN_LIVE_BRAND env var of the MCP config) sets the font, colours, watermark, intro and outro. " +
        "The output keeps the size and format of the source. Free and local: it runs on this machine. " +
        "It waits up to wait_seconds and returns the files (MP4, SRT, chapters). If the edit is not done by then, it returns an edit_id: call get_edit with it later.",
      inputSchema: {
        input: z.string().min(3).describe("A video link (YouTube, Twitch VOD and others) or the full path of a local video file. Local files must be in ~/Movies, ~/Downloads or ~/Desktop, or in a folder of EDITIN_LIVE_INPUT_DIRS (never in a dot folder or ~/Library)."),
        max_pause: z.number().min(0.2).max(5).optional().describe("Silences longer than this (seconds) are made shorter. Default 0.7."),
        captions: z.boolean().optional().describe("Burn captions into the video. Default true. The SRT file is always written."),
        caption_style: z.enum(["bold", "clean", "karaoke", "none"]).optional().describe("bold (default): large, the spoken word in colour. clean: smaller subtitles. karaoke: big, 3 words at a time."),
        highlight_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("The colour of the spoken word, for example #FFA800."),
        zoom: z.boolean().optional().describe("A small zoom on every other cut, so jump cuts look edited. Default true."),
        chapters: z.boolean().optional().describe("Write a title and chapters (one model call). Default true."),
        language: z.string().optional().describe("The spoken language, for example en."),
        wait_seconds: z.number().min(0).max(600).optional().describe("How long to wait for the result. Default 50."),
      },
    },
    async ({ input, max_pause, captions, caption_style, highlight_color, zoom, chapters, language, wait_seconds }) => {
      try {
        const isLink = /^https?:\/\//i.test(input);
        // A link from an agent must not point at this computer or a private network.
        if (isLink) await checkUrl(input);
        // A local file from an agent must be in an allowed folder.
        const source = isLink ? input : checkInputFile(input, env);
        // Each edit uses the CPU and the disk for a long time: allow only a few at once.
        const running = [...edits.values()].filter((x) => x.status === "running").length;
        if (running >= maxRunning) throw new Error(`${running} edits run now, and the limit is ${maxRunning}. Wait for one to end (get_edit), or end a live one (stop_edit), then try again.`);
        const id = randomUUID().slice(0, 8);
        const outDir = join(editsRoot(env), id);
        const entry = { status: "running" as "running" | "done" | "failed", input, log: [] as string[], result: undefined as EditResult | undefined, error: undefined as string | undefined, done: Promise.resolve(), stop: new AbortController(), live: null as { recorded: number; transcribed: number } | null, captions: captions !== false && caption_style !== "none" };
        const common = { outDir, transcriber: pickTranscriber(env), llm: chapters === false ? null : pickLlm(env), maxPause: max_pause, captions, language, onStatus: (m: string) => entry.log.push(m),
          look: mergeLooks(brandLook(env), { captions: { style: caption_style, highlight: highlight_color }, zoom }) };
        // Count the edit at once, so two calls at the same time cannot both pass the limit.
        edits.set(id, entry);
        const job = isLink ? runLiveEdit(source, { ...common, stop: entry.stop.signal, onLive: (l) => (entry.live = l) }) : runEdit(source, common);
        entry.done = job
          .then((r) => { entry.result = r; entry.status = "done"; })
          .catch((e: unknown) => { entry.error = e instanceof Error ? e.message : String(e); entry.status = "failed"; })
          // A finished edit stays for get_edit and send_to_editin, then leaves the map. The files stay on disk.
          .finally(() => setTimeout(() => edits.delete(id), keepMs).unref());
        const wait = (wait_seconds ?? 50) * 1000;
        await Promise.race([entry.done, new Promise((r) => setTimeout(r, wait))]);
        return ok(editView(id));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_edit",
    {
      title: "Get an edit",
      description: "The status of an edit that edit_video started, and its files when it is done.",
      inputSchema: { edit_id: z.string().min(1) },
    },
    async ({ edit_id }) => (edits.has(edit_id) ? ok(editView(edit_id)) : fail(new Error(`There is no edit ${edit_id} in this server session.`))),
  );

  server.registerTool(
    "stop_edit",
    {
      title: "End a live recording and make the edit",
      description: "Ends the recording of a live edit (the stream itself goes on). The edit is made from what was recorded; call get_edit for the files.",
      inputSchema: { edit_id: z.string().min(1) },
    },
    async ({ edit_id }) => {
      const e = edits.get(edit_id);
      if (!e) return fail(new Error(`There is no edit ${edit_id} in this server session.`));
      e.stop.abort();
      return ok({ edit_id, status: e.status, note: "The recording is ending. The edit takes about a minute; call get_edit." });
    },
  );

  server.registerTool(
    "send_to_editin",
    {
      title: "Open an edit in Editin",
      description:
        "Sends a finished edit to Editin (editin.app, paid), where the user can restyle the captions, add a brand template and B-roll, and post. Needs EDITIN_API_KEY. " +
        "For captions that the user can restyle, make the edit with captions: false; else the MP4 shows its captions and Editin adds none. Returns the Editin link.",
      inputSchema: {
        edit_id: z.string().min(1).optional().describe("An edit of this session (edit_video)."),
        out_dir: z.string().min(1).optional().describe("Or the output folder of an earlier edit of this server (in ~/.editin-live/edits; it has edit.json)."),
        brand_id: z.string().optional().describe("An Editin brand ID."),
        folder_id: z.string().optional().describe("An Editin folder ID."),
        editable_captions: z.boolean().optional().describe("True: the MP4 has no burned captions. Default: known for edit_id, else false."),
      },
    },
    async ({ edit_id, out_dir, brand_id, folder_id, editable_captions }) => {
      try {
        const e = edit_id ? edits.get(edit_id) : undefined;
        if (edit_id && !e) throw new Error(`There is no edit ${edit_id} in this server session. Send out_dir.`);
        if (e && (e.status !== "done" || !e.result)) throw new Error(`The edit ${edit_id} is ${e.status}. Call get_edit, then try again when it is done.`);
        if (!e && !out_dir) throw new Error("Send edit_id or out_dir.");
        const target = e?.result?.planFile ?? checkOutDir(out_dir!, env);
        const editable = editable_captions ?? (e ? !e.captions : false);
        const r = await sendToEditin(target, { brandId: brand_id, folderId: folder_id, burnedCaptions: !editable });
        return ok({ video_id: r.videoId, url: r.url, editor_url: r.editorUrl, captions: r.captions, existing: r.existing, hint: "Give the user the url: they watch and comment there, and open the editor from it." });
      } catch (err) {
        return fail(err);
      }
    },
  );

  // The older moment tools stay in the code, but only show when EDITIN_LIVE_MOMENTS=1.
  if (process.env.EDITIN_LIVE_MOMENTS !== "1") return server;

  server.registerTool(
    "clip_video",
    {
      title: "Find the best short clips in a video",
      description:
        "Finds the best moments for short vertical clips in a past video (YouTube, Twitch VOD, podcast, talk; any link that yt-dlp reads). " +
        "Free and local: it runs on this machine and uses the user's own model key or local models. " +
        "It waits up to wait_seconds and returns the moments (start/end seconds, title, hook, score). " +
        "If the video is long and the time runs out, it returns a job_id with status \"running\": call list_moments with it later. " +
        "To make an MP4 of a moment, call render_clip. For a live stream that runs now, use start_stream_watch.",
      inputSchema: {
        url: z.string().describe("The video link, for example https://www.youtube.com/watch?v=..."),
        max: z.number().int().min(1).max(30).optional().describe("The most moments to find. Default 5 (10 for videos over 30 min)."),
        language: z.string().optional().describe('Spoken language code, for example "en". Default: detect.'),
        wait_seconds: z.number().int().min(0).max(600).optional().describe("How long to wait before it returns a job_id. Default 50."),
      },
    },
    async ({ url, max, language, wait_seconds }) => {
      try {
        const id = await jobs.start(url, { max, language });
        const ended = await jobs.wait(id, (wait_seconds ?? 50) * 1000);
        const j = await jobs.get(id);
        return ok({
          ...summary(j),
          note: ended
            ? "Done. Call render_clip with job_id and a moment_id to make an MP4."
            : "Still running. Call list_moments with job_id (and since = next_since) to get more moments.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "start_stream_watch",
    {
      title: "Watch a live stream for clip moments",
      description:
        "Starts to watch a live stream (YouTube Live, Twitch, Kick; any live link that yt-dlp reads) and returns a job_id at once. " +
        "Free and local. It first reads the recent past (rewind), then each new window of the stream, and finds clip moments as the stream runs. " +
        "Poll list_moments with the job_id to get new moments. Call stop_stream_watch to stop. Also works on a past video.",
      inputSchema: {
        url: z.string().describe("The live stream link."),
        max: z.number().int().min(1).optional().describe("Stop after this many moments. Default: no limit for a live stream."),
        rewind: z.number().min(0).optional().describe("Seconds of the recent past to read first. Default 900."),
        window: z.number().min(10).optional().describe("Seconds in each window of new audio. Default 180."),
        language: z.string().optional().describe('Spoken language code, for example "en".'),
        auto_render: z.boolean().optional().describe("Render an MP4 of each moment when it is found. Default false."),
        ...renderShape,
      },
    },
    async ({ url, max, rewind, window, language, auto_render, ...r }) => {
      try {
        const id = await jobs.start(url, { max, rewind, window, language, autoRender: auto_render ? renderOpts(r) : false });
        return ok({ job_id: id, status: "running", note: "Call list_moments with this job_id to get moments as they are found." });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "list_moments",
    {
      title: "List the moments of a job",
      description:
        "Returns the status of a job and its moments (moment_id, start/end seconds, title, hook, why, score) and any rendered clips. " +
        "Give since = the next_since of the last call to get only the new moments.",
      inputSchema: {
        job_id: z.string(),
        since: z.number().int().min(0).optional().describe("Skip the first N moments. Use next_since from the last call."),
      },
    },
    async ({ job_id, since }) => {
      try {
        return ok(summary(await jobs.get(job_id), since ?? 0));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "render_clip",
    {
      title: "Render a moment to an MP4",
      description:
        "Renders one moment to a short MP4 with burned-in captions (vertical 9:16 by default) and an SRT file. " +
        "Free and local (ffmpeg on this machine). It downloads only that part of the video. Returns the file paths. Takes about 10 to 60 seconds.",
      inputSchema: {
        job_id: z.string(),
        moment_id: z.string().describe("A moment_id from clip_video or list_moments."),
        ...renderShape,
      },
    },
    async ({ job_id, moment_id, ...r }) => {
      try {
        const clip = await jobs.render(job_id, moment_id, renderOpts(r));
        return ok({ moment_id: clip.momentId, mp4: clip.mp4, srt: clip.srt, duration: clip.duration });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "stop_stream_watch",
    {
      title: "Stop a job",
      description: "Stops a stream watch (or a long video job). It keeps the moments found so far and returns them.",
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id }) => {
      try {
        return ok(summary(await jobs.stop(job_id)));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "list_jobs",
    {
      title: "List clip jobs",
      description: "Lists the clip jobs on this machine (newest first) with their status and number of moments.",
      inputSchema: {},
    },
    async () => {
      try {
        const all = await jobs.list();
        return ok(
          all.map((j) => ({
            job_id: j.id,
            status: j.status,
            title: j.source?.title ?? null,
            kind: j.source?.kind ?? null,
            url: j.url,
            moments: j.moments.length,
            clips: j.clips.length,
            started_at: j.startedAt,
          })),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}

/** Starts the server on stdio. It runs until stdin closes. */
export async function startMcpServer(): Promise<void> {
  const jobs = new JobManager();
  const server = createMcpServer(jobs);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  server.server.onclose = () => jobs.stopAll();
  process.stderr.write(`editin-live MCP server ${VERSION} on stdio. Jobs in ${jobs.root}\n`);
}

function isMain(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(resolve(arg))).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  startMcpServer().catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}

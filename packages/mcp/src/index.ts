// The editin-live MCP server (stdio). AI agents use it to clip videos and live streams.
// Nothing here may write to stdout: stdout carries the MCP messages. Logs go to stderr.

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { JobManager, type JobState } from "./jobs.js";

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

export function createMcpServer(jobs = new JobManager()): McpServer {
  const server = new McpServer({ name: "editin-live", version: VERSION });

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

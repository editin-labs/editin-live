// liveEdit(): edit a live stream while it runs.
// It records the stream to a file that can be read while it grows (MPEG-TS), transcribes each new
// minute while you talk, and when the stream ends (or you stop it) it only has the last minute left
// to transcribe before the cut plan, the chapters and the render.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { run, startProcess, sleep } from "../ingest/proc.js";
import { ytdlpBaseArgs } from "../ingest/ytdlp.js";
import { checkUrl, safeFetch, FFMPEG_FILE_PROTOCOLS, UnsafeUrlError } from "../ingest/safe-url.js";
import { ffmpegNetArgs } from "../ingest/guard-proxy.js";
import { parseM3u8, rewindPlan } from "../ingest/hls.js";
import { bin, RenderError, ffmpegError } from "../render/tools.js";
import type { Segment } from "../types.js";
import { edit, finishEdit, transcribeRange, fmt, type EditOptions, type EditResult } from "./edit.js";
import { checkLook } from "./look.js";

export type LiveEditOptions = EditOptions & {
  /** Stops the recording (the stream goes on, the edit is made from what we have). Not the same as `signal`, which cancels all. */
  stop?: AbortSignal;
  /** How much of the past to read first, in seconds. Default: all that the stream keeps (from the start when it can). */
  rewind?: number;
  /** How often to transcribe the new part, in seconds. Default 60. */
  every?: number;
  /** The longest recording, in seconds. Then the recording stops and the edit starts. Default: EDITIN_LIVE_MAX_HOURS, else 6 hours. */
  maxLive?: number;
  /** Called after each new part: seconds recorded and seconds transcribed. */
  onLive?: (s: { recorded: number; transcribed: number }) => void;
};

type Format = { url?: string; protocol?: string; vcodec?: string; acodec?: string; height?: number; http_headers?: Record<string, string> };
type Info = { title?: string; is_live?: boolean; live_status?: string; formats?: Format[] };

/** The best muxed (video and audio in one) HLS format up to 1080p: one file to record. */
function pickFormat(formats: Format[]): Format | null {
  const muxed = formats.filter((f) => f.url && f.protocol?.startsWith("m3u8") && f.vcodec && f.vcodec !== "none" && f.acodec !== "none" && (f.height ?? 0) <= 1080);
  muxed.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  return muxed[0] ?? null;
}

const headerArgs = (h: Record<string, string> = {}) => {
  const lines = Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\r\n");
  return lines ? ["-headers", lines + "\r\n"] : [];
};

/** Reads ffmpeg's -progress output: the seconds written so far. */
function trackProgress(child: ChildProcess, onTime: (sec: number) => void): void {
  let buf = "";
  child.stdout?.on("data", (b: Buffer) => {
    buf += b.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m) onTime(Number(m[1]) / 1e6);
    }
  });
}

/** The longest live recording in seconds: the option, else EDITIN_LIVE_MAX_HOURS, else 6 hours. */
export function maxLiveSeconds(option?: number, env: Record<string, string | undefined> = process.env): number {
  if (option !== undefined && Number.isFinite(option) && option > 0) return option;
  const hours = Number(env.EDITIN_LIVE_MAX_HOURS);
  return Number.isFinite(hours) && hours > 0 ? hours * 3600 : 6 * 3600;
}

/** Edits a live stream while it runs. A link that is not live now gets the normal edit. */
export async function liveEdit(url: string, opts: LiveEditOptions): Promise<EditResult> {
  const status = (m: string) => opts.onStatus?.(m);
  await checkUrl(url);
  // A bad look fails now, not after the stream.
  checkLook(opts.look ?? {});
  const r = await run(bin.ytdlp, [...(await ytdlpBaseArgs()), "-J", url], { signal: opts.signal });
  if (r.code !== 0) throw new RenderError(`Could not read the link: ${r.stderr.trim().split("\n").pop() ?? "unknown error"}`, "input");
  const info = JSON.parse(r.stdout) as Info;
  const live = info.is_live === true || info.live_status === "is_live";
  if (!live) {
    status("The stream is not live now, so this is a normal edit of the recording.");
    return edit(url, opts);
  }
  const fmtSel = pickFormat(info.formats ?? []);
  if (!fmtSel?.url) throw new RenderError("This live stream has no HLS format that editin-live can record.", "input");
  // The site gives the stream link: it gets the same check as the page link.
  await checkUrl(fmtSel.url);

  const work = join(opts.outDir, ".work");
  await mkdir(work, { recursive: true });
  // The raw recording is a work file: the MP4 copy of it stays after the edit.
  const raw = join(work, "live-recording.ts");
  const maxLive = maxLiveSeconds(opts.maxLive);

  // Start as far back as the stream allows (or the rewind that was asked for).
  let plUrl = fmtSel.url;
  let startIndex: number | null = null;
  try {
    let res = await safeFetch(plUrl, { headers: fmtSel.http_headers, signal: opts.signal });
    let pl = parseM3u8(await res.text(), plUrl);
    if (pl.master && pl.variants[0]) {
      // A variant link that fails the check stops here, so ffmpeg does not get it.
      const variant = pl.variants[0];
      res = await safeFetch(variant, { headers: fmtSel.http_headers, signal: opts.signal });
      pl = parseM3u8(await res.text(), variant);
      plUrl = variant;
    }
    const plan = rewindPlan(pl, opts.rewind ?? 1e9);
    startIndex = plan.liveStartIndex;
    status(plan.seconds > 30 ? `Live. Reading the last ${fmt(plan.seconds)} of the stream, then following it.` : "Live. This stream keeps no past, so the edit starts from now.");
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw e;
    status("Live. Could not read the stream's past, so the edit starts from now.");
  }

  // The recorder: copy the stream into one growing MPEG-TS file.
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...headerArgs(fmtSel.http_headers), "-rw_timeout", "30000000"];
  if (startIndex !== null) args.push("-live_start_index", String(startIndex));
  // ffmpeg reads only network protocols here, through the guard proxy: a playlist cannot point it
  // at a local file, and each variant and segment link gets the check.
  args.push(...(await ffmpegNetArgs()), "-i", plUrl, "-map", "0", "-c", "copy", "-t", String(maxLive), "-f", "mpegts", "-progress", "pipe:1", "-nostats", raw);
  const rec = startProcess(bin.ffmpeg, args, { signal: opts.signal });
  let recorded = 0;
  let ended = false;
  let recErr = "";
  trackProgress(rec, (sec) => (recorded = sec));
  rec.stderr?.on("data", (b: Buffer) => (recErr += b.toString("utf8")));
  const exited = new Promise<void>((resolve) => rec.once("close", () => { ended = true; resolve(); }));
  const stopRecording = () => { if (!ended) rec.kill("SIGINT"); };
  opts.stop?.addEventListener("abort", stopRecording, { once: true });

  // While it records: transcribe each new part. Keep 3 s back from the edge, the last part may be incomplete.
  const segments: Segment[] = [];
  let transcribed = 0;
  const every = (opts.every ?? 60) * 1000;
  const edgeTranscribe = async (to: number) => {
    if (to - transcribed < 5) return;
    segments.push(...(await transcribeRange(raw, transcribed, to, { ...opts, chunkSeconds: Math.max(60, to - transcribed) }, work)));
    transcribed = to;
  };
  try {
    while (!ended && !opts.stop?.aborted) {
      await Promise.race([sleep(every, opts.signal), exited]);
      if (ended || opts.stop?.aborted) break;
      await edgeTranscribe(Math.max(0, recorded - 3));
      opts.onLive?.({ recorded, transcribed });
    }
  } finally {
    stopRecording();
    await exited;
    opts.stop?.removeEventListener("abort", stopRecording);
  }
  if (recorded >= maxLive - 1) status(`The recording reached the limit of ${fmt(maxLive)}, so it stopped. Set EDITIN_LIVE_MAX_HOURS for a longer one.`);
  if (recorded < 5) throw new RenderError(`The recording is empty${recErr.trim() ? `: ${ffmpegError(recErr)}` : "."}`, "download");

  // The end: remux to MP4 with times from zero, transcribe the last part, then the shared finish.
  status(`Stream ended. ${fmt(recorded)} recorded, ${fmt(transcribed)} already transcribed.`);
  const mp4 = join(opts.outDir, "live-recording.mp4");
  const m = await run(bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...FFMPEG_FILE_PROTOCOLS, "-i", raw, "-map", "0", "-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", mp4], { signal: opts.signal });
  if (m.code !== 0) throw new RenderError(`Could not save the recording: ${ffmpegError(m.stderr)}`, "render");
  const t0 = performance.now();
  const last = await transcribeRange(mp4, transcribed, recorded, opts, work);
  segments.push(...last);
  const timings = { lastTranscribe: (performance.now() - t0) / 1000 };
  await sleep(0);
  return finishEdit(url, mp4, info.title?.replace(/\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "") || "live", segments, opts, timings);
}

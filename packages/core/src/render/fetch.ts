// How render gets the section of a remote video.
//
// Measured on a 1080p60 YouTube talk, 30 s section (Nov 2026, this Mac):
// - yt-dlp --download-sections --force-keyframes-at-cuts: ~50 s (yt-dlp encodes the cut again).
// - yt-dlp --download-sections without --force-keyframes-at-cuts: ~27 s, and the video before the
//   first keyframe is lost (YouTube keyframes can be ~7-10 s apart). Not safe.
// - ffmpeg on the direct https (DASH file) URLs: ~17-24 s. YouTube sends open byte ranges at about
//   playback speed, so the network is the limit.
// - ffmpeg on the direct HLS (m3u8) URLs: ~1.5 s for a stream copy, because each HLS part is a
//   small file that comes at full speed.
// So "direct" (the default) asks yt-dlp for HLS formats first, then reads them with ffmpeg in the
// same pass as the crop and the encode (exact seek, no temp file). "sections" is the fallback, and
// the way for live streams.
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { lastErrorLine, run } from "../ingest/proc.js";
import type { Source } from "../types.js";
import { RenderError, bin, ytdlpBaseArgs } from "./tools.js";
import { checkUrl } from "../ingest/safe-url.js";
import { ffmpegNetArgs } from "../ingest/guard-proxy.js";

/** HLS H.264 first (fast to fetch and to decode), then H.264, then any codec. All up to 1080p. */
export const FORMAT = [
  "bv*[height<=1080][vcodec^=avc1][protocol^=m3u8]+ba[protocol^=m3u8]",
  "bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]",
  "bv*[height<=1080][vcodec^=avc1]+ba",
  "bv*[height<=1080]+ba",
  "b[height<=1080]",
  "b",
].join("/");

export type FetchMethod = "direct" | "sections";

type YtFormat = {
  url?: string;
  http_headers?: Record<string, string>;
  vcodec?: string | null;
  acodec?: string | null;
  protocol?: string;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
};
type InfoJson = YtFormat & {
  requested_formats?: YtFormat[];
  release_timestamp?: number | null;
  timestamp?: number | null;
};

/** One media input for ffmpeg: the options that go before `-i`, and the URL. */
export type MediaInput = { pre: string[]; url: string };

/** The direct media of a remote source: one or two inputs (video, audio) and the video facts. */
export type DirectMedia = {
  inputs: MediaInput[];
  videoIndex: number;
  audioIndex: number | null;
  width: number;
  height: number;
  fps: number;
};

async function infoJson(url: string, signal?: AbortSignal): Promise<InfoJson> {
  const r = await run(bin.ytdlp, [...(await ytdlpBaseArgs()), "-j", "-f", FORMAT, url], { signal });
  if (r.code !== 0) throw new RenderError(`yt-dlp: ${lastErrorLine(r.stderr)}`, "download");
  return JSON.parse(r.stdout) as InfoJson;
}

function headerArgs(f: YtFormat): string[] {
  const text = Object.entries(f.http_headers ?? {}).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  return text ? ["-headers", text] : [];
}

const has = (c?: string | null) => Boolean(c && c !== "none");

/** Asks yt-dlp for the direct media URLs of a VOD. ffmpeg then reads only the section it needs. */
export async function directMedia(source: Source, signal?: AbortSignal): Promise<DirectMedia> {
  const info = await infoJson(source.url, signal);
  const formats = info.requested_formats?.length ? info.requested_formats : [info];
  if (formats.some((f) => !f.url || f.protocol?.includes("dash") || f.protocol === "f4m")) {
    throw new RenderError("This site gives no direct media URL that ffmpeg can read.", "download");
  }
  // The site gives the media links: they get the same check as the page link.
  for (const f of formats) await checkUrl(f.url!);
  const videoIndex = formats.findIndex((f) => has(f.vcodec) || (f.width ?? 0) > 0);
  if (videoIndex < 0) throw new RenderError("This source has no video stream.", "input");
  const ai = formats.findIndex((f, i) => has(f.acodec) && (i !== videoIndex || formats.length === 1));
  const v = formats[videoIndex]!;
  const guard = await ffmpegNetArgs();
  const net = ["-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "4"];
  return {
    // Each input reads only network protocols, through the guard proxy.
    inputs: formats.map((f) => ({ pre: [...guard, ...headerArgs(f), ...(f.protocol?.startsWith("http") ? net : [])], url: f.url! })),
    videoIndex,
    audioIndex: ai >= 0 ? ai : null,
    width: v.width ?? 0,
    height: v.height ?? 0,
    fps: v.fps ?? 0,
  };
}

export type SectionRequest = {
  source: Source;
  /** Seconds from the start of the source. */
  from: number;
  to: number;
  dir: string;
  /** Live only: the ISO wall clock time of offset 0 of the source. */
  zeroAt?: string | null;
  signal?: AbortSignal;
};

/**
 * yt-dlp downloads the section [from, to] and cuts it at exact times (--force-keyframes-at-cuts).
 * The file starts at `from`. Slower than "direct", but it works for more sites and for live streams.
 */
export async function downloadSection(req: SectionRequest): Promise<string> {
  await mkdir(req.dir, { recursive: true });
  let from = req.from, to = req.to;
  const live = req.source.kind === "live";
  const extra: string[] = [];
  if (live) {
    // Moment times count from offset 0 of our job; yt-dlp counts from the start of the stream.
    const zeroAt = req.zeroAt ?? (req.source as Source & { zeroAt?: string | null }).zeroAt ?? null;
    if (!zeroAt) {
      throw new RenderError("To cut a live stream, the render needs the wall clock time of offset 0 (zeroAt). Pass zeroAt, or render after the stream ends.", "input");
    }
    const info = await infoJson(req.source.url, req.signal);
    const startedAt = info.release_timestamp ?? info.timestamp ?? null;
    if (!startedAt) throw new RenderError("This live stream gives no start time, so the section cannot be found. Try again when the stream ends.", "download");
    const shift = Date.parse(zeroAt) / 1000 - startedAt;
    from += shift;
    to += shift;
    if (Date.now() / 1000 < startedAt + to) throw new RenderError("This part of the live stream is not available yet. Wait a few seconds and try again.", "download");
    extra.push("--live-from-start");
  }
  const args = [
    ...(await ytdlpBaseArgs()),
    "--download-sections", `*${Math.max(0, from).toFixed(2)}-${to.toFixed(2)}`,
    "--force-keyframes-at-cuts",
    "-f", FORMAT, "--merge-output-format", "mkv",
    "-o", join(req.dir, "section.%(ext)s"), ...extra, req.source.url,
  ];
  const r = await run(bin.ytdlp, args, { signal: req.signal });
  if (r.code !== 0) {
    const line = lastErrorLine(r.stderr);
    if (live) {
      throw new RenderError(`Could not download this part of the live stream. It may be older than the DVR window (the past that the site keeps). yt-dlp: ${line}`, "download");
    }
    throw new RenderError(`yt-dlp could not download the section: ${line}`, "download");
  }
  const file = (await readdir(req.dir)).find((f) => f.startsWith("section.") && !f.endsWith(".part"));
  if (!file) throw new RenderError("yt-dlp wrote no file.", "download");
  return join(req.dir, file);
}

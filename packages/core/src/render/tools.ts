// The binaries that render uses, and small facts about them.
import { lastErrorLine, run } from "../ingest/proc.js";
import { ytdlpBaseArgs as sharedBaseArgs } from "../ingest/ytdlp.js";
import { FFMPEG_FILE_PROTOCOLS } from "../ingest/safe-url.js";

export const bin = {
  ffmpeg: process.env.FFMPEG_PATH || "ffmpeg",
  ffprobe: process.env.FFPROBE_PATH || "ffprobe",
  ytdlp: process.env.YTDLP_PATH || "yt-dlp",
};

/** An error from a render step. `step` tells which step failed. */
export class RenderError extends Error {
  constructor(message: string, readonly step: "input" | "download" | "render" | "probe") {
    super(message);
    this.name = "RenderError";
  }
}

let filters: Promise<Set<string>> | null = null;

/** The names of the filters that this ffmpeg build has. */
export function ffmpegFilters(): Promise<Set<string>> {
  filters ??= run(bin.ffmpeg, ["-hide_banner", "-filters"]).then((r) => {
    const set = new Set<string>();
    for (const line of r.stdout.split("\n")) {
      const m = /^\s*[TSC.|]{2,3}\s+(\S+)\s+\S+->\S+/.exec(line);
      if (m) set.add(m[1]!);
    }
    return set;
  });
  return filters;
}

/** The yt-dlp arguments that every call needs (the JS runtime for YouTube), plus ours. */
export async function ytdlpBaseArgs(): Promise<string[]> {
  return [...(await sharedBaseArgs()), "--no-playlist"];
}

export type MediaInfo = { duration: number; width: number; height: number; fps: number; hasAudio: boolean };

/** Reads the length, the video size and the frame rate of a file with ffprobe. */
export async function probeMedia(path: string, signal?: AbortSignal): Promise<MediaInfo> {
  const r = await run(bin.ffprobe, ["-v", "error", ...FFMPEG_FILE_PROTOCOLS, "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate", "-of", "json", path], { signal });
  if (r.code !== 0) throw new RenderError(`ffprobe could not read ${path}: ${lastErrorLine(r.stderr)}`, "probe");
  const j = JSON.parse(r.stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string }>;
  };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const rate = (s?: string) => {
    const [a, b] = (s ?? "0/1").split("/").map(Number);
    return b ? a! / b : 0;
  };
  return {
    duration: Number(j.format?.duration ?? 0),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps: rate(v?.avg_frame_rate) || rate(v?.r_frame_rate),
    hasAudio: Boolean(j.streams?.some((s) => s.codec_type === "audio")),
  };
}

/** The useful end of an ffmpeg stderr text, for an error message. */
export function ffmpegError(stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("frame=") && !l.startsWith("size="));
  return lines.slice(-3).join(" | ") || "unknown error";
}

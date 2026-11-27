// probe(url): asks yt-dlp what the link is (live or VOD, title, length, site).
import type { Source } from "../types.js";
import { rememberInfo } from "./info-cache.js";
import { lastErrorLine, run } from "./proc.js";
import { ytdlpBaseArgs } from "./ytdlp.js";
import { checkUrl, UnsafeUrlError } from "./safe-url.js";

/** An error for a link that yt-dlp cannot read. `reason` tells the cause. */
export class ProbeError extends Error {
  constructor(
    message: string,
    public readonly reason: "bad-link" | "private" | "unavailable" | "upcoming" | "login" | "unknown",
  ) {
    super(message);
    this.name = "ProbeError";
  }
}

/** The fields of `yt-dlp -J` that we use. */
export type YtDlpInfo = {
  title?: string | null;
  duration?: number | null;
  is_live?: boolean | null;
  live_status?: string | null;
  extractor?: string | null;
  extractor_key?: string | null;
  webpage_url?: string | null;
  _type?: string;
};

/** Turns the `yt-dlp -J` JSON into a Source. Pure, so tests can use fixtures. */
export function sourceFromInfo(url: string, info: YtDlpInfo): Source {
  if (info.live_status === "is_upcoming") {
    throw new ProbeError(`The stream has not started yet: ${url}`, "upcoming");
  }
  const isLive = info.is_live === true || info.live_status === "is_live";
  return {
    url,
    title: info.title ?? null,
    kind: isLive ? "live" : "vod",
    duration: isLive ? null : typeof info.duration === "number" ? info.duration : null,
    site: siteName(info),
  };
}

/** "youtube", "twitch", "kick" ... from the extractor name. */
export function siteName(info: YtDlpInfo): string | null {
  const raw = info.extractor ?? info.extractor_key ?? null;
  if (!raw) return null;
  // "twitch:stream" -> "twitch", "youtube:tab" -> "youtube", "TwitchVod" -> "twitch".
  let s = raw.split(":")[0]!.toLowerCase();
  s = s.replace(/(stream|vod|live|clips?)$/, "") || s;
  return s;
}

/** Turns yt-dlp's stderr into a clear ProbeError. */
export function probeErrorFrom(url: string, stderr: string): ProbeError {
  const line = lastErrorLine(stderr);
  const t = stderr.toLowerCase();
  if (t.includes("private video") || t.includes("this video is private")) {
    return new ProbeError(`The video is private: ${url}`, "private");
  }
  if (t.includes("sign in") || t.includes("login") || t.includes("members-only") || t.includes("confirm your age") || t.includes("age-restricted")) {
    if (t.includes("sign in to confirm you") && t.includes("bot")) {
      return new ProbeError(`YouTube asks for a sign-in to prove you are not a bot. Try again later, or pass cookies to yt-dlp. (${line})`, "login");
    }
    return new ProbeError(`The video needs a login: ${url} (${line})`, "login");
  }
  if (t.includes("unsupported url") || t.includes("is not a valid url") || t.includes("no such file") || t.includes("invalid url")) {
    return new ProbeError(`This is not a link that yt-dlp can read: ${url}`, "bad-link");
  }
  if (t.includes("will begin in") || t.includes("premieres in") || t.includes("is_upcoming")) {
    return new ProbeError(`The stream has not started yet: ${url}`, "upcoming");
  }
  if (t.includes("unavailable") || t.includes("does not exist") || t.includes("404") || t.includes("offline") || t.includes("not currently live") || t.includes("removed")) {
    return new ProbeError(`The video or stream is not available: ${url} (${line})`, "unavailable");
  }
  return new ProbeError(`yt-dlp could not read ${url}: ${line || "unknown error"}`, "unknown");
}

/** Finds out what a link is. Throws ProbeError for a bad, private or missing video, MissingBinaryError without yt-dlp. */
export async function probe(url: string, opts: { signal?: AbortSignal } = {}): Promise<Source> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new ProbeError(`This is not a link: "${url}". Paste a full URL that starts with https://`, "bad-link");
  }
  try {
    await checkUrl(trimmed);
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw new ProbeError(e.message, "bad-link");
    throw e;
  }
  const r = await run("yt-dlp", [...(await ytdlpBaseArgs()), "-J", "--no-playlist", "--skip-download", trimmed], { signal: opts.signal });
  if (r.code !== 0) throw probeErrorFrom(trimmed, r.stderr);
  let info: YtDlpInfo;
  try {
    info = JSON.parse(r.stdout) as YtDlpInfo;
  } catch {
    throw new ProbeError(`yt-dlp gave output that is not JSON for ${trimmed}.`, "unknown");
  }
  if (info._type === "playlist") {
    throw new ProbeError(`This link is a playlist or a channel, not one video: ${trimmed}`, "bad-link");
  }
  const source = sourceFromInfo(trimmed, info);
  // The VOD audio step reuses this JSON. A live stream needs fresh URLs, so skip it.
  if (source.kind === "vod") rememberInfo(trimmed, r.stdout);
  return source;
}

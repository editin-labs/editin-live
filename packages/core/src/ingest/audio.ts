// Audio ingest: turns a Source into 16 kHz mono WAV chunks (AudioChunk) on disk.
//
// VOD: yt-dlp downloads the audio-only file into the work folder. We do not wait for the
// whole file: as soon as the first bytes cover chunk 1, ffmpeg cuts it from the partial file.
// (ffmpeg reading the YouTube media URL directly is slow: YouTube limits the speed of one long
// request. yt-dlp asks for small ranges and is about 100x faster.)
//
// Live: ffmpeg reads the HLS playlist, starting `rewind` seconds back when the site keeps a DVR
// window (YouTube keeps about 1 hour). It writes raw PCM to a pipe; we cut a WAV chunk each
// `window` seconds of audio. The rewind comes first, in window-size chunks, faster than real time.
// Offset zero for a live stream is the first audio sample we read (see LiveInfo.zeroAt).
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { AudioChunk, Source } from "../types.js";
import { forgetInfo, recallInfo } from "./info-cache.js";
import { parseM3u8, rewindPlan } from "./hls.js";
import { probeErrorFrom } from "./probe.js";
import { abortError, lastErrorLine, MissingBinaryError, run, sleep, startProcess, stopProcess } from "./proc.js";
import { BYTES_PER_SECOND, wavSeconds, writeWav } from "./wav.js";
import { ytdlpBaseArgs } from "./ytdlp.js";
import { checkUrl, safeFetch, FFMPEG_FILE_PROTOCOLS, UnsafeUrlError } from "./safe-url.js";
import { ffmpegNetArgs } from "./guard-proxy.js";

export type VodAudioOptions = {
  /** The job folder. Chunks go in a temp folder inside it, which is deleted at the end. */
  workDir: string;
  /** Length of each chunk in seconds (default 300). */
  chunkSeconds?: number;
  signal?: AbortSignal;
  /** Short notes for the user, for example "Downloading audio (15 MB)". */
  onStatus?: (message: string) => void;
  /** Keep the chunk files after the end (default false). */
  keepChunks?: boolean;
};

export type LiveAudioOptions = {
  workDir: string;
  /** Seconds of the recent past to read first, when the site allows it (default 900). */
  rewind?: number;
  /** Length of each chunk in seconds (default 180). */
  window?: number;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
  keepChunks?: boolean;
};

/** What the live reader knows about its start. Filled when the first chunk is yielded. */
export type LiveInfo = {
  /** Seconds of the past that we could read (0 when the site gives no rewind). */
  rewindSeconds: number;
  /** A note for the user when the rewind is shorter than asked, else null. */
  rewindNote: string | null;
  /** ISO wall clock time of offset 0 (exact when the playlist has dates, else an estimate). */
  zeroAt: string | null;
};

/** An async iterable of live chunks, with facts about the start. */
export type LiveAudio = AsyncIterable<AudioChunk> & { readonly info: LiveInfo };

const FFMPEG_BASE = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y"];
const WAV_OUT = ["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-bitexact", "-map_metadata", "-1"];

// ---------------------------------------------------------------- VOD

type Download = {
  /** The expected size in bytes, when yt-dlp knows it. */
  expected: number | null;
  /** Waits until the file has `need` bytes or the download ends. Throws when it fails. */
  waitBytes(need: number): Promise<void>;
  path(): string | null;
  finished(): boolean;
  stop(): Promise<void>;
};

async function startDownload(source: Source, dir: string, signal: AbortSignal | undefined, note: (m: string) => void): Promise<Download> {
  const args = [...(await ytdlpBaseArgs()), "-f", "bestaudio/best", "--no-part", "--fixup", "never", "--no-progress", "-N", "4",
    "--no-simulate", "--print", "before_dl:%(filesize,filesize_approx)s|%(ext)s|%(tbr,abr)s",
    "-o", join(dir, "src.%(ext)s")];
  const cached = recallInfo(source.url);
  if (cached) {
    const infoPath = join(dir, "info.json");
    await writeFile(infoPath, cached);
    args.unshift("--load-info-json", infoPath);
  } else {
    args.push("--no-playlist", source.url);
  }

  const child = startProcess("yt-dlp", args, { signal });
  let stdout = "";
  let stderr = "";
  let expected: number | null = null;
  let ext: string | null = null;
  let done = false;
  let failure: Error | null = null;
  let stopped = false;
  let gotMeta: () => void = () => {};
  const meta = new Promise<void>((r) => (gotMeta = r));

  child.stdout?.on("data", (b: Buffer) => {
    stdout += b.toString("utf8");
    const line = stdout.split("\n").find((l) => l.includes("|"));
    if (line && ext === null) {
      const [size, e, tbr] = line.trim().split("|");
      ext = e && e !== "NA" ? e : null;
      const n = Number(size);
      const rate = Number(tbr);
      if (Number.isFinite(n) && n > 0) expected = n;
      else if (Number.isFinite(rate) && rate > 0 && source.duration) expected = Math.round(rate * 125 * source.duration);
      if (expected) note(`Downloading audio (${(expected / 1e6).toFixed(1)} MB)`);
      gotMeta();
    }
  });
  child.stderr?.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
  child.once("error", (e: NodeJS.ErrnoException) => {
    failure = e.code === "ENOENT" ? new MissingBinaryError("yt-dlp", "Install it: brew install yt-dlp.") : e;
    gotMeta();
  });
  child.once("close", (code) => {
    if (code === 0) done = true;
    else if (!stopped && !failure) {
      // The cached JSON may hold old URLs; the next try extracts again.
      forgetInfo(source.url);
      failure = probeErrorFrom(source.url, stderr || `yt-dlp exited with code ${code}`);
    }
    gotMeta();
  });

  await meta;
  if (failure) throw failure;

  // With --no-part the file name is src.<ext>. Find it on disk in case ext was not printed.
  let filePath: string | null = ext ? join(dir, `src.${ext}`) : null;
  const findFile = async (): Promise<string | null> => {
    if (filePath) return filePath;
    const names = (await readdir(dir)).filter((n) => /^src\.[a-z0-9]+$/i.test(n));
    filePath = names[0] ? join(dir, names[0]) : null;
    return filePath;
  };

  return {
    expected,
    path: () => filePath,
    finished: () => done,
    async waitBytes(need) {
      for (;;) {
        if (failure) throw failure;
        if (done) {
          await findFile();
          return;
        }
        const p = await findFile();
        if (p) {
          const size = await stat(p).then((s) => s.size, () => 0);
          if (size >= need) return;
        }
        await sleep(150, signal);
      }
    },
    async stop() {
      stopped = true;
      await stopProcess(child as ChildProcess);
    },
  };
}

async function ffmpegCut(input: string, start: number, length: number, out: string, signal?: AbortSignal): Promise<boolean> {
  const r = await run("ffmpeg", [...FFMPEG_BASE, "-ss", start.toFixed(3), "-t", length.toFixed(3), ...FFMPEG_FILE_PROTOCOLS, "-i", input, ...WAV_OUT, out], { signal });
  return r.code === 0;
}

/**
 * Yields the audio of a VOD as WAV chunks of `chunkSeconds`, chunk 1 first and as soon as possible.
 * The next chunk is cut while the caller works on the current one.
 * A chunk file stays on disk until two more chunks are yielded, or the loop ends.
 */
export async function* vodAudioChunks(source: Source, opts: VodAudioOptions): AsyncGenerator<AudioChunk> {
  const { workDir, signal } = opts;
  const chunkSeconds = opts.chunkSeconds ?? 300;
  const note = opts.onStatus ?? (() => {});
  if (signal?.aborted) throw abortError(signal);
  await mkdir(workDir, { recursive: true });
  const dir = await mkdtemp(join(workDir, "audio-"));
  let dl: Download | null = null;
  let next: Promise<AudioChunk | null> | null = null;
  const yielded: string[] = [];

  try {
    dl = await startDownload(source, dir, signal, note);
    const d = dl;
    const duration = source.duration;

    const cut = async (k: number): Promise<AudioChunk | null> => {
      const start = k * chunkSeconds;
      if (duration !== null && start >= duration - 0.25) return null;
      const want = duration !== null ? Math.min(chunkSeconds, duration - start) : chunkSeconds;
      // Bytes the partial file needs to hold this chunk; unknown size = wait for the whole file.
      let need = d.expected && duration ? d.expected * Math.min(1, (start + want) / duration) * 1.02 + 256 * 1024 : Infinity;
      const out = join(dir, `chunk-${String(k).padStart(4, "0")}.wav`);
      for (;;) {
        await d.waitBytes(need);
        const input = d.path();
        if (!input) throw new Error("yt-dlp finished but wrote no audio file.");
        const ok = await ffmpegCut(input, start, want, out, signal);
        const real = ok ? await wavSeconds(out).catch(() => 0) : 0;
        if (d.finished()) {
          if (!ok && k === 0) throw new Error(`ffmpeg could not read the audio of ${source.url}.`);
          if (real < 0.25) {
            await rm(out, { force: true });
            return null;
          }
          return { path: out, offset: start, duration: real };
        }
        if (real >= want - 0.5) return { path: out, offset: start, duration: real };
        // The partial file was too short: wait for more bytes.
        need = need * 1.1 + 512 * 1024;
      }
    };

    // Swallow rejections of a prefetch that nobody awaits (the real await rethrows).
    const prefetch = (k: number) => {
      const p = cut(k);
      p.catch(() => {});
      return p;
    };

    let k = 0;
    next = prefetch(0);
    for (;;) {
      const chunk = await next;
      next = null;
      if (!chunk) break;
      k++;
      // Without a known length we cannot tell the end; a short chunk is the last one.
      const more = duration !== null ? k * chunkSeconds < duration - 0.25 : chunk.duration >= chunkSeconds - 0.5;
      if (more) next = prefetch(k);
      yield chunk;
      yielded.push(chunk.path);
      if (!opts.keepChunks && yielded.length > 2) await rm(yielded.shift()!, { force: true });
      if (!more) break;
    }
  } finally {
    if (next) await next.catch(() => null);
    await dl?.stop();
    if (!opts.keepChunks) await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Live

type LiveSelection = { live: boolean; url: string | null; protocol: string | null; headers: Record<string, string> };

async function selectLive(url: string, signal?: AbortSignal): Promise<LiveSelection> {
  const r = await run("yt-dlp", [...(await ytdlpBaseArgs()), "-J", "--no-playlist", "-f", "bestaudio/worst", url], { signal });
  if (r.code !== 0) {
    const t = r.stderr.toLowerCase();
    // A stream that ended or went offline is a normal end, not an error.
    if (t.includes("offline") || t.includes("not currently live") || t.includes("has ended")) {
      return { live: false, url: null, protocol: null, headers: {} };
    }
    throw probeErrorFrom(url, r.stderr);
  }
  const j = JSON.parse(r.stdout) as { is_live?: boolean; live_status?: string; url?: string; protocol?: string; http_headers?: Record<string, string> };
  return {
    live: j.is_live === true || j.live_status === "is_live",
    url: j.url ?? null,
    protocol: j.protocol ?? null,
    headers: j.http_headers ?? {},
  };
}

function headerArgs(headers: Record<string, string>): string[] {
  const entries = Object.entries(headers);
  if (entries.length === 0) return [];
  return ["-headers", entries.map(([k, v]) => `${k}: ${v}\r\n`).join("")];
}

/**
 * Reads a live stream: first up to `rewind` seconds of the past (if the site keeps it), then a new
 * chunk every `window` seconds, until the stream ends or the signal aborts.
 * Offsets count from the first sample we read. `info.zeroAt` tells its wall clock time.
 * If ffmpeg stops while the stream is still live, it restarts at the live edge and fills the gap
 * with silence, so the offsets stay close to the wall clock.
 */
export function liveAudioChunks(source: Source, opts: LiveAudioOptions): LiveAudio {
  const info: LiveInfo = { rewindSeconds: 0, rewindNote: null, zeroAt: null };
  return {
    info,
    [Symbol.asyncIterator]: () => liveGenerator(source, opts, info),
  };
}

async function* liveGenerator(source: Source, opts: LiveAudioOptions, info: LiveInfo): AsyncGenerator<AudioChunk> {
  const { workDir, signal } = opts;
  const rewind = Math.max(0, opts.rewind ?? 900);
  const windowSec = Math.max(5, opts.window ?? 180);
  const windowBytes = Math.round(windowSec * BYTES_PER_SECOND) & ~1;
  const note = opts.onStatus ?? (() => {});
  if (signal?.aborted) throw abortError(signal);
  await mkdir(workDir, { recursive: true });
  const dir = await mkdtemp(join(workDir, "live-"));

  let child: ChildProcess | null = null;
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let emittedBytes = 0;
  let k = 0;
  let first = true;
  let failures = 0;
  let lastDataAt = 0;
  const yielded: string[] = [];

  const take = (bytes: number): Buffer => {
    const all = Buffer.concat(pending);
    pending.length = 0;
    const out = all.subarray(0, bytes);
    const rest = all.subarray(bytes);
    if (rest.length) pending.push(rest);
    pendingBytes = rest.length;
    return out;
  };

  const writeChunk = async (pcm: Buffer): Promise<AudioChunk> => {
    const path = join(dir, `chunk-${String(k).padStart(5, "0")}.wav`);
    await writeWav(path, pcm);
    const chunk: AudioChunk = { path, offset: emittedBytes / BYTES_PER_SECOND, duration: pcm.length / BYTES_PER_SECOND };
    emittedBytes += pcm.length;
    k++;
    return chunk;
  };

  try {
    for (;;) {
      const sel = await selectLive(source.url, signal);
      if (!sel.live || !sel.url) {
        if (first) note("The stream is not live now.");
        break;
      }
      // The site gives the stream link: it gets the same check as the page link.
      await checkUrl(sel.url);

      const args = [...FFMPEG_BASE, ...headerArgs(sel.headers), "-rw_timeout", "30000000"];
      if (first) {
        let started = false;
        if (sel.protocol?.startsWith("m3u8") && rewind > 0) {
          try {
            let plUrl = sel.url;
            let res = await safeFetch(plUrl, { headers: sel.headers, signal });
            let pl = parseM3u8(await res.text(), plUrl);
            if (pl.master && pl.variants[0]) {
              plUrl = pl.variants[0];
              res = await safeFetch(plUrl, { headers: sel.headers, signal });
              pl = parseM3u8(await res.text(), plUrl);
              sel.url = plUrl;
            }
            const plan = rewindPlan(pl, rewind);
            args.push("-live_start_index", String(plan.liveStartIndex));
            info.rewindSeconds = Math.round(plan.seconds);
            info.zeroAt = new Date(plan.startDateMs ?? Date.now() - plan.seconds * 1000).toISOString();
            started = true;
          } catch (e) {
            if (signal?.aborted) throw abortError(signal);
            if (e instanceof UnsafeUrlError) throw e;
            note(`Could not read the playlist for the rewind (${(e as Error).message}). Starting from now.`);
          }
        }
        if (!started) info.zeroAt = new Date().toISOString();
        if (info.rewindSeconds < 30 && rewind > 0) {
          info.rewindNote = "This stream gives no rewind. We start from now.";
        } else if (info.rewindSeconds < rewind * 0.9) {
          info.rewindNote = `This stream keeps only ${info.rewindSeconds} s of the past. We start there.`;
        }
        note(info.rewindNote ?? `Reading the last ${info.rewindSeconds} s of the stream, then every ${windowSec} s.`);
      } else {
        // A restart: fill the time we missed with silence, so offsets stay near the wall clock.
        const gap = lastDataAt ? Math.min(1800, (Date.now() - lastDataAt) / 1000) : 0;
        if (gap > 1) {
          const silence = Buffer.alloc(Math.round(gap * BYTES_PER_SECOND) & ~1);
          pending.push(silence);
          pendingBytes += silence.length;
          note(`The stream reader stopped; restarted after a gap of ${Math.round(gap)} s.`);
        }
      }
      // ffmpeg reads only network protocols here, through the guard proxy: a playlist cannot point
      // it at a local file, and each variant and segment link gets the check.
      args.push(...(await ffmpegNetArgs()), "-i", sel.url, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1");
      first = false;

      // Read ffmpeg's output eagerly, so a slow caller does not stall the stream.
      const inbox: Buffer[] = [];
      let exited = false;
      let stderr = "";
      let wake: (() => void) | null = null;
      const c = startProcess("ffmpeg", args, { signal });
      child = c;
      let spawnError: Error | null = null;
      c.stdout?.on("data", (b: Buffer) => {
        inbox.push(b);
        lastDataAt = Date.now();
        wake?.();
      });
      c.stderr?.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
      c.once("error", (e: NodeJS.ErrnoException) => {
        spawnError = e.code === "ENOENT" ? new MissingBinaryError("ffmpeg", "Install it: brew install ffmpeg.") : e;
      });
      c.once("close", () => {
        exited = true;
        wake?.();
      });
      const onAbort = () => wake?.();
      signal?.addEventListener("abort", onAbort);
      let gotData = false;

      try {
        for (;;) {
          if (signal?.aborted) throw abortError(signal);
          if (spawnError) throw spawnError;
          while (inbox.length) {
            const b = inbox.shift()!;
            pending.push(b);
            pendingBytes += b.length;
            gotData = true;
          }
          while (pendingBytes >= windowBytes) {
            const chunk = await writeChunk(take(windowBytes));
            yield chunk;
            yielded.push(chunk.path);
            if (!opts.keepChunks && yielded.length > 2) await rm(yielded.shift()!, { force: true });
          }
          if (exited && inbox.length === 0) break;
          if (inbox.length === 0) await new Promise<void>((r) => (wake = r));
          wake = null;
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      child = null;
      if (gotData) failures = 0;
      else failures++;
      if (failures >= 5) {
        throw new Error(`ffmpeg could not read the stream: ${lastErrorLine(stderr) || "no audio"}`);
      }
      if (!gotData) await sleep(2000 * failures, signal);
      // Loop: ask yt-dlp again. If the stream ended, we stop; else we restart at the live edge.
    }

    // The stream ended: yield the last part if it holds some speech time.
    if (pendingBytes >= 2 * BYTES_PER_SECOND) {
      const chunk = await writeChunk(take(pendingBytes & ~1));
      yield chunk;
    }
  } finally {
    if (child) await stopProcess(child);
    if (!opts.keepChunks) await rm(dir, { recursive: true, force: true });
  }
}

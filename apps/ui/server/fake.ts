// A fake engine for EDITIN_LIVE_FAKE=1. It streams made-up moments on a timer and
// "renders" a short test MP4 with ffmpeg testsrc, so the page works without the real engine.
// Words in the link pick a state to test:
//   "live"        a live stream that keeps going until Stop
//   "ended"       a live stream that ends after 3 moments
//   "slow"        nothing happens for 15 s
//   "error"       the engine fails after 3 s
//   "empty"       the video has no moments
//   "warn"        one error that does not stop the job
//   "renderfail"  every render fails

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JobEvent, Moment, RenderOptions, RenderedClip, Segment, Source, WatchOptions } from "@editin/live-core";

const SAMPLES: Array<Pick<Moment, "title" | "hook" | "why" | "text">> = [
  {
    title: "Why most launches fail in week one",
    hook: "You do not have a product problem. You have a story problem.",
    why: "A clear claim, a reason, and an example in 40 seconds.",
    text: "You do not have a product problem. You have a story problem. Every team I talk to ships the thing, posts once, and then waits. Nobody tells the story twice, so nobody hears it once.",
  },
  {
    title: "The one question to ask a new customer",
    hook: "Ask them what they almost bought instead.",
    why: "A concrete tip that works without the rest of the stream.",
    text: "Ask them what they almost bought instead. That answer tells you who you really compete with, and it is almost never the company you think.",
  },
  {
    title: "A live demo goes wrong, then right",
    hook: "Okay, that was not supposed to happen.",
    why: "A surprise, then a fix on camera. Strong first second.",
    text: "Okay, that was not supposed to happen. Give me one second. Right, the cache was cold. Watch again. There it is, under a second.",
  },
  {
    title: "How we price for small teams",
    hook: "We charge for outcomes, not for seats.",
    why: "A short opinion with numbers that viewers can repeat.",
    text: "We charge for outcomes, not for seats. A team of three that posts every day gets more value than a team of fifty that posts once a month, so the price follows the clips, not the people.",
  },
  {
    title: "The chat asks about the roadmap",
    hook: "Three things ship before the end of the year.",
    why: "A direct answer to a viewer question, with a list.",
    text: "Three things ship before the end of the year. Brand kits, scheduled posts, and a better caption editor. The caption editor is the one I am most excited about.",
  },
  {
    title: "What a good hook sounds like",
    hook: "If the first second does not land, nothing else matters.",
    why: "A rule with a quick before and after.",
    text: "If the first second does not land, nothing else matters. Compare these two openings. One says hello and who we are. The other starts with the problem.",
  },
];

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>(done => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
  });

export async function* fakeWatch(url: string, opts: WatchOptions): AsyncIterable<JobEvent> {
  const signal = opts.signal;
  const has = (word: string) => url.toLowerCase().includes(word);
  const live = has("live") || has("ended") || has("twitch");
  const youtube = /youtu\.?be/.test(url);

  if (has("slow")) await sleep(15000, signal);
  if (signal?.aborted) return;

  const duration = live ? null : 40 * 60;
  const source: Source = {
    url,
    title: live ? "Friday build stream: shipping the caption editor" : "How we grew to 10k users with one person on video",
    kind: live ? "live" : "vod",
    duration,
    site: youtube ? "youtube" : has("twitch") ? "twitch" : "generic",
  };
  await sleep(700, signal);
  yield { type: "source", source };
  yield { type: "status", message: live ? "Listening…" : "Reading the audio" };

  if (has("error")) {
    await sleep(2500, signal);
    yield { type: "error", message: "yt-dlp could not read this link (HTTP 403). The video may be private or need a sign-in.", fatal: true };
    return;
  }

  await sleep(1200, signal);
  if (live) yield { type: "status", message: "Reading the last 15 minutes" };

  // Live: start 15 minutes back. VOD: start at 0.
  let at = live ? 3 * 3600 - 900 : 0;
  const step = live ? 180 : 8 * 60;
  const total = has("empty") ? 0 : live ? (has("ended") ? 3 : Infinity) : 5;
  let found = 0;
  let i = 0;

  while (!signal?.aborted) {
    if (!live && duration !== null && at >= duration) break;
    if (live && found >= total) break;
    const segments = fakeSegments(at, step);
    yield { type: "transcript", segments };

    if (found < total) {
      const sample = SAMPLES[i % SAMPLES.length]!;
      const start = Math.round(at + 20 + (i * 37) % 90);
      const moment: Moment = {
        id: `m${i + 1}`,
        start,
        end: start + 32 + (i * 11) % 25,
        score: 92 - ((i * 13) % 30),
        ...sample,
      };
      await sleep(live ? 2500 : 1800, signal);
      if (signal?.aborted) break;
      yield { type: "moment", moment };
      found++;
      i++;
      yield { type: "status", message: live ? "Listening for the next moment" : "Reading the audio" };
      if (has("warn") && found === 2) {
        yield { type: "error", message: "One part of the audio could not be read. The job skips it and goes on.", fatal: false };
      }
    } else {
      await sleep(1200, signal);
    }
    at += step;
    if (live) await sleep(2000, signal);
  }
  if (signal?.aborted) return;
  if (live) yield { type: "status", message: "The stream ended" };
  yield { type: "done", moments: found };
}

function fakeSegments(from: number, length: number): Segment[] {
  const out: Segment[] = [];
  for (let t = from; t < from + length; t += 20) {
    out.push({ start: t, end: t + 20, text: "Sample words for the fake engine.", words: [] });
  }
  return out;
}

export async function fakeRenderMoment(source: Source, moment: Moment, _segments: Segment[], opts: RenderOptions): Promise<RenderedClip> {
  await sleep(1500);
  if (source.url.toLowerCase().includes("renderfail")) {
    throw new Error("ffmpeg exited with code 1: the section of the video could not be downloaded.");
  }
  await mkdir(opts.outDir, { recursive: true });
  const duration = Math.min(8, moment.end - moment.start);
  const height = opts.height ?? 1280;
  const width = Math.round((height * 9) / 16 / 2) * 2;
  const mp4 = join(opts.outDir, `${moment.id}.mp4`);
  const srt = join(opts.outDir, `${moment.id}.srt`);
  await run("ffmpeg", [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=30:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", "-movflags", "+faststart", mp4,
  ]);
  await writeFile(srt, toSrt(moment.text, duration), "utf8");
  return { momentId: moment.id, mp4, srt, duration };
}

function toSrt(text: string, duration: number): string {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 6) lines.push(words.slice(i, i + 6).join(" "));
  const each = duration / Math.max(1, lines.length);
  const stamp = (s: number) => {
    const ms = Math.round(s * 1000);
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  return lines.map((line, i) => `${i + 1}\n${stamp(i * each)} --> ${stamp((i + 1) * each)}\n${line}\n`).join("\n");
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", fail);
    child.on("close", code => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with code ${code}: ${err.trim().slice(0, 300)}`))));
  });
}

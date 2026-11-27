// Hand-run smoke test (not in vitest): renders one 30 s moment of a real YouTube talk.
// Word times come from the YouTube auto captions (json3), so no transcriber is needed.
//   pnpm exec tsx packages/core/src/render/smoke.ts [url] [start] [outDir]
import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../ingest/proc.js";
import type { Segment, Source, Word } from "../types.js";
import { renderMomentWith } from "./render.js";
import { bin, ytdlpBaseArgs } from "./tools.js";

const url = process.argv[2] ?? "https://www.youtube.com/watch?v=LCEmiRjPEtQ";
const start = Number(process.argv[3] ?? 600);
const outDir = process.argv[4] ?? join(tmpdir(), "editin-render-smoke");
const end = start + 30;

type Json3 = { events?: Array<{ tStartMs?: number; dDurationMs?: number; segs?: Array<{ utf8?: string; tOffsetMs?: number }> }> };

async function autoCaptionWords(): Promise<Word[]> {
  const dir = await mkdtemp(join(tmpdir(), "editin-subs-"));
  await run(bin.ytdlp, [...(await ytdlpBaseArgs()), "--skip-download", "--write-auto-subs", "--sub-langs", "en-orig", "--sub-format", "json3", "-o", join(dir, "s"), url]);
  const f = (await readdir(dir)).find((x) => x.endsWith(".json3"));
  if (!f) throw new Error("No auto captions found.");
  const j = JSON.parse(await readFile(join(dir, f), "utf8")) as Json3;
  const words: Word[] = [];
  for (const e of j.events ?? []) {
    for (const s of e.segs ?? []) {
      const text = (s.utf8 ?? "").trim();
      if (!text) continue;
      const t = ((e.tStartMs ?? 0) + (s.tOffsetMs ?? 0)) / 1000;
      words.push({ start: t, end: t + 0.3, text });
    }
  }
  words.sort((a, b) => a.start - b.start);
  // A word ends when the next one starts (at most 0.8 s later).
  for (let i = 0; i < words.length; i++) {
    const n = words[i + 1];
    words[i]!.end = n ? Math.min(n.start, words[i]!.start + 0.8) : words[i]!.start + 0.5;
  }
  return words;
}

const t0 = Date.now();
const words = (await autoCaptionWords()).filter((w) => w.start >= start - 1 && w.start <= end + 1);
console.log(`captions: ${words.length} words (${Date.now() - t0} ms)`);
const segments: Segment[] = [{ start: words[0]?.start ?? start, end: words.at(-1)?.end ?? end, text: words.map((w) => w.text).join(" "), words }];
const source: Source = { url, title: "Smoke test", kind: "vod", duration: null, site: "youtube" };

const t1 = Date.now();
const clip = await renderMomentWith(
  source,
  { id: "smoke", start, end, title: "Smoke test", hook: "", why: "", text: "", score: 0 },
  segments,
  { outDir, watermark: process.env.WATERMARK === "1" },
  { onStep: (s, ms, note) => console.log(`${s}: ${ms} ms${note ? ` (${note})` : ""}`) },
);
const size = (await stat(clip.mp4)).size;
console.log(`total: ${Date.now() - t1} ms, ${clip.duration} s, ${(size / 1e6).toFixed(2)} MB`);
console.log(clip.mp4);
console.log(clip.srt);

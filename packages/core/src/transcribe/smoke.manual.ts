// Manual smoke test (not in vitest): probe + VOD chunks + whisper.cpp, with timings.
// Run: npx tsx packages/core/src/transcribe/smoke.manual.ts [youtube-url]
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { probe, vodAudioChunks } from "../ingest/index.js";
import { whisperCppTranscriber } from "./index.js";
const url = process.argv[2] ?? "https://www.youtube.com/watch?v=iG9CE55wbtY";
const t0 = performance.now(); const s = (t = t0) => ((performance.now() - t) / 1000).toFixed(2) + "s";
const src = await probe(url);
console.log("probe", s(), src);
const t1 = performance.now();
const tr = whisperCppTranscriber();
let n = 0;
for await (const c of vodAudioChunks(src, { workDir: process.env.WORK_DIR ?? join(tmpdir(), "editin-smoke"), onStatus: (m) => console.log("status:", m) })) {
  console.log(`chunk ${n} at ${c.offset}s len ${c.duration}s ready after ${s(t1)} (since start ${s()})`);
  const t2 = performance.now();
  const segs = await tr.transcribe(c);
  console.log(`  transcribed in ${s(t2)}: ${segs.length} segs; first: ${JSON.stringify(segs[0]?.text)} @${segs[0]?.start}; last @${segs.at(-1)?.end}`);
  if (n === 0) console.log("  words:", JSON.stringify(segs[0]?.words.slice(0, 6)));
  if (++n >= 2) break;
}
console.log("children left:", execSync("pgrep -fl 'yt-dlp|ffmpeg|whisper-cli' || true").toString().trim() || "none");
console.log("work left:", execSync("ls -A " + (process.env.WORK_DIR ?? join(tmpdir(), "editin-smoke")) + " 2>/dev/null || true").toString().trim() || "empty");

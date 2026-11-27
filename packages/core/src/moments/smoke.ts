// A hand-run smoke test (not in vitest): it calls real models.
//   tsx packages/core/src/moments/smoke.ts <captions.vtt> [--env path/to/.env] [--llm provider:model] [--live]
// --env loads the KEY=value lines of that file into this process only. The script never prints a key.
// --live also runs the rolling finder, with 60 s pushes.
import { readFileSync } from "node:fs";
import type { Segment } from "../types.js";
import { makeLlm, pickLlm, type LlmProvider } from "../llm/index.js";
import { findMoments } from "./finder.js";
import { createMomentStream } from "./live.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!file) {
  console.error("Usage: tsx smoke.ts <captions.vtt> [--env .env] [--llm provider:model] [--live]");
  process.exit(1);
}

const envFile = flag("--env");
if (envFile) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

/** A VTT file as segments. Each cue is a line; the words get even times inside the cue. */
function readVtt(path: string): Segment[] {
  const toSec = (t: string) => t.split(":").reduce((a, b) => a * 60 + Number(b), 0);
  const out: Segment[] = [];
  for (const block of readFileSync(path, "utf8").split(/\r?\n\r?\n/)) {
    const m = block.match(/([\d:.]+)\s+-->\s+([\d:.]+)[^\n]*\n([\s\S]+)/);
    if (!m) continue;
    const start = toSec(m[1]!);
    const end = toSec(m[2]!);
    const text = m[3]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!text || end <= start) continue;
    const tokens = text.split(" ");
    const step = (end - start) / tokens.length;
    out.push({ start, end, text, words: tokens.map((w, i) => ({ start: start + i * step, end: start + (i + 1) * step, text: w })) });
  }
  return out;
}

const segments = readVtt(file);
const spec = flag("--llm");
const llm = spec ? makeLlm(spec.split(":")[0] as LlmProvider, spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : null) : pickLlm();
const fmt = (c: number | null) => (c === null ? "unknown" : `$${c.toFixed(5)}`);
console.log(`${segments.length} segments, ${segments.at(-1)?.end.toFixed(0)} s, model ${llm.name}`);

const t0 = Date.now();
const moments = await findMoments(segments, llm, {
  onCall: (i) => console.log(`  call: ${i.ms} ms, cost ${fmt(i.costUsd)}`),
});
console.log(`findMoments: ${moments.length} moments in ${Date.now() - t0} ms`);
for (const m of moments) {
  console.log(`\n[${m.score}] ${m.start.toFixed(1)}-${m.end.toFixed(1)} (${(m.end - m.start).toFixed(0)} s) ${m.title}`);
  console.log(`  hook: ${m.hook}`);
  console.log(`  why:  ${m.why}`);
  console.log(`  text: ${m.text.slice(0, 160)}...`);
}

if (args.includes("--live")) {
  console.log(`\n--- rolling finder (window 180 s, overlap 60 s, 60 s pushes) ---`);
  const stream = createMomentStream({ llm, onCall: (i) => console.log(`  call: ${i.ms} ms, cost ${fmt(i.costUsd)}`) });
  const last = segments.at(-1)!.end;
  for (let t = 0; t < last; t += 60) {
    const batch = segments.filter((s) => s.start >= t && s.start < t + 60);
    const got = await stream.push(batch);
    for (const m of got) console.log(`  push to ${t + 60} s -> [${m.score}] ${m.start.toFixed(0)}-${m.end.toFixed(0)} ${m.title}`);
    if (stream.held.length) console.log(`  held: ${stream.held.map((m) => `${m.start.toFixed(0)}-${m.end.toFixed(0)}`).join(", ")}`);
  }
  for (const m of await stream.flush()) console.log(`  flush -> [${m.score}] ${m.start.toFixed(0)}-${m.end.toFixed(0)} ${m.title}`);
  console.log(`rolling: ${stream.moments.length} moments, total cost ${fmt(stream.costUsd)}`);
}

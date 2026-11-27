// Terminal output helpers: calm, plain text. Colour only on a TTY, and never when NO_COLOR is set.

import type { Moment, Source } from "@editin/live-core";

const useColor = (stream: NodeJS.WriteStream) => stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";

export function paint(stream: NodeJS.WriteStream) {
  const c = useColor(stream);
  const wrap = (open: number, close: number) => (s: string) => (c ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  return { dim: wrap(2, 22), bold: wrap(1, 22), red: wrap(31, 39), yellow: wrap(33, 39), green: wrap(32, 39), cyan: wrap(36, 39) };
}

export function fmtTime(s: number): string {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function describeSource(s: Source): string {
  const bits = [s.site, s.kind === "live" ? "live" : s.duration != null ? fmtTime(s.duration) : null].filter(Boolean);
  return `${s.title ?? s.url}${bits.length ? ` (${bits.join(", ")})` : ""}`;
}

/** One numbered moment, as a readable block. */
export function formatMoment(n: number, m: Moment, stream: NodeJS.WriteStream = process.stdout): string {
  const p = paint(stream);
  const num = String(n).padStart(2);
  const len = Math.round(m.end - m.start);
  const lines = [
    `${p.bold(num)}  ${p.bold(m.title)}`,
    `    ${fmtTime(m.start)} - ${fmtTime(m.end)}  ${p.dim(`${len} s  ·  score ${Math.round(m.score)}`)}`,
  ];
  if (m.hook) lines.push(`    ${p.dim(`"${m.hook}"`)}`);
  return lines.join("\n");
}

export const EDITIN_LINE = "Brand templates, HD and auto-posting: open these clips in Editin → https://editin.app";

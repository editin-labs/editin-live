// A small .env loader (no deps). It never prints values.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Parses KEY=VALUE lines. Supports comments, "export ", and single or double quotes. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2] ?? "";
    const q = value[0];
    if ((q === '"' || q === "'") && value.lastIndexOf(q) > 0) {
      value = value.slice(1, value.lastIndexOf(q));
      if (q === '"') value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    out[m[1]!] = value;
  }
  return out;
}

/** Loads <dir>/.env into process.env. Values that are already set win. Returns the names it set. */
export function loadDotEnv(dir = process.cwd()): string[] {
  const path = join(dir, ".env");
  if (!existsSync(path)) return [];
  const set: string[] = [];
  for (const [k, v] of Object.entries(parseDotEnv(readFileSync(path, "utf8")))) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
      set.push(k);
    }
  }
  return set;
}

// Shared yt-dlp arguments. Use these in every yt-dlp call (probe, audio, render).
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { ytdlpProxyArgs } from "./guard-proxy.js";

let cachedHasDeno: boolean | null = null;

/** True when a `deno` binary is on PATH. */
export function hasDeno(): boolean {
  if (cachedHasDeno !== null) return cachedHasDeno;
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const names = process.platform === "win32" ? ["deno.exe", "deno.cmd"] : ["deno"];
  cachedHasDeno = dirs.some((d) => names.some((n) => existsSync(join(d, n))));
  return cachedHasDeno;
}

/**
 * The base arguments for every yt-dlp call.
 * Since yt-dlp 2025.11.12, YouTube needs a JS runtime. yt-dlp uses Deno by default;
 * when Deno is missing, we tell it to use Node (which runs this code, so it is present).
 */
export async function ytdlpBaseArgs(): Promise<string[]> {
  // All yt-dlp network calls go through the guard proxy, so each redirect and media link gets the check.
  const args = ["--no-warnings", ...(await ytdlpProxyArgs())];
  if (!hasDeno()) args.push("--js-runtimes", `node:${process.execPath}`);
  // YouTube sometimes asks for a sign-in ("confirm you're not a bot"). Cookies from your browser fix it.
  if (process.env.EDITIN_COOKIES_FROM_BROWSER) args.push("--cookies-from-browser", process.env.EDITIN_COOKIES_FROM_BROWSER);
  else if (process.env.EDITIN_COOKIES) args.push("--cookies", process.env.EDITIN_COOKIES);
  return args;
}

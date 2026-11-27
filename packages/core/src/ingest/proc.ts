// Small helpers to run yt-dlp and ffmpeg as child processes.
// Every child is killed when its signal aborts, and when this Node process exits.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

const live = new Set<ChildProcess>();
let hooked = false;

function hookExit(): void {
  if (hooked) return;
  hooked = true;
  // Kill all children when Node exits, so no ffmpeg or yt-dlp stays behind.
  process.on("exit", () => {
    for (const c of live) c.kill("SIGKILL");
  });
}

/** An error for a missing binary (for example yt-dlp is not installed). */
export class MissingBinaryError extends Error {
  constructor(public readonly binary: string, hint: string) {
    super(`${binary} was not found on PATH. ${hint}`);
    this.name = "MissingBinaryError";
  }
}

const HINTS: Record<string, string> = {
  "yt-dlp": "Install it: brew install yt-dlp (or pipx install yt-dlp).",
  ffmpeg: "Install it: brew install ffmpeg.",
  ffprobe: "Install it: brew install ffmpeg.",
  "whisper-cli": "Install it: brew install whisper-cpp.",
};

/** Starts a child process that is tracked and killed on abort. */
export function startProcess(cmd: string, args: string[], opts: SpawnOptions & { signal?: AbortSignal } = {}): ChildProcess {
  hookExit();
  const { signal, ...rest } = opts;
  // The guard proxy must see each request of yt-dlp and ffmpeg, so a no_proxy list must not skip it.
  const env = rest.env ?? Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "no_proxy"));
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...rest, env });
  live.add(child);
  const onAbort = () => stopProcess(child);
  signal?.addEventListener("abort", onAbort, { once: true });
  child.once("exit", () => {
    live.delete(child);
    signal?.removeEventListener("abort", onAbort);
  });
  child.once("error", () => live.delete(child));
  return child;
}

/** Stops a child: SIGTERM first, then SIGKILL after a short wait. */
export function stopProcess(child: ChildProcess, graceMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const t = setTimeout(() => child.kill("SIGKILL"), graceMs);
    child.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

export type RunResult = { code: number | null; stdout: string; stderr: string };

/** Runs a command to the end and collects its output. Throws MissingBinaryError if the binary is missing. */
export function run(cmd: string, args: string[], opts: { signal?: AbortSignal; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(abortError(opts.signal));
    const child = startProcess(cmd, args, { signal: opts.signal, cwd: opts.cwd });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (b: Buffer) => out.push(b));
    child.stderr?.on("data", (b: Buffer) => err.push(b));
    child.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") reject(new MissingBinaryError(cmd, HINTS[cmd] ?? ""));
      else reject(e);
    });
    child.once("close", (code) => {
      if (opts.signal?.aborted) return reject(abortError(opts.signal));
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
  });
}

/** Makes the error that an aborted signal gives. */
export function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  const e = new Error("The operation was aborted.");
  e.name = "AbortError";
  return e;
}

/** Waits for ms, or rejects when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The last useful line of a stderr text (yt-dlp puts the reason there). */
export function lastErrorLine(stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find((l) => l.startsWith("ERROR:"));
  return (errLine ?? lines.at(-1) ?? "").replace(/^ERROR:\s*/, "");
}

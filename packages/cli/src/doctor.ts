// `editin-live doctor`: checks the tools and the keys. It prints key names only, never values.

import { spawn } from "node:child_process";

type Check = { ok: boolean; label: string; detail: string; fix?: string };

function runCmd(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ ok: false, out: "" });
      return;
    }
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", () => resolve({ ok: false, out }));
    child.on("close", (code) => resolve({ ok: code === 0 || out.length > 0, out }));
  });
}

const mac = process.platform === "darwin";

export const KEY_NAMES = {
  llm: ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY"],
  transcriber: ["GROQ_API_KEY", "OPENAI_API_KEY", "DEEPGRAM_API_KEY"],
};

export async function doctor(env: Record<string, string | undefined> = process.env): Promise<number> {
  const checks: Check[] = [];

  const ytdlp = await runCmd("yt-dlp", ["--version"]);
  checks.push(
    ytdlp.ok
      ? { ok: true, label: "yt-dlp", detail: ytdlp.out.trim().split("\n")[0] ?? "" }
      : { ok: false, label: "yt-dlp", detail: "not found", fix: mac ? "brew install yt-dlp" : "pipx install yt-dlp (or see github.com/yt-dlp/yt-dlp)" },
  );

  const ff = await runCmd("ffmpeg", ["-hide_banner", "-version"]);
  if (!ff.ok) {
    checks.push({ ok: false, label: "ffmpeg", detail: "not found", fix: mac ? "brew install ffmpeg" : "apt install ffmpeg (or your system's package)" });
  } else {
    const version = ff.out.split("\n")[0]?.replace(/^ffmpeg version /, "").split(" ")[0] ?? "";
    const filters = await runCmd("ffmpeg", ["-hide_banner", "-filters"]);
    const libass = /--enable-libass/.test(ff.out) || /\bsubtitles\b/.test(filters.out);
    checks.push({ ok: true, label: "ffmpeg", detail: version });
    checks.push(
      libass
        ? { ok: true, label: "ffmpeg libass", detail: "captions can be burned in" }
        : {
            ok: false,
            label: "ffmpeg libass",
            detail: "missing: captions cannot be burned in",
            fix: mac
              ? "brew install ffmpeg-full (the plain Homebrew ffmpeg has no libass), then put it first on PATH"
              : "install an ffmpeg build with libass",
          },
    );
  }

  const whisper = await runCmd("whisper-cli", ["--help"]);
  const hasCloudStt = KEY_NAMES.transcriber.some((k) => env[k]);
  checks.push(
    whisper.ok
      ? { ok: true, label: "whisper-cli", detail: "local transcription (free)" }
      : {
          ok: hasCloudStt,
          label: "whisper-cli",
          detail: hasCloudStt ? "not found (a cloud transcriber key is set, so this is optional)" : "not found",
          fix: mac ? "brew install whisper-cpp" : "build whisper.cpp (github.com/ggml-org/whisper.cpp)",
        },
  );

  const setKeys = [...new Set([...KEY_NAMES.llm, ...KEY_NAMES.transcriber, "OLLAMA_HOST"])].filter((k) => env[k]);
  const hasLlmKey = KEY_NAMES.llm.some((k) => env[k]);
  let ollama = false;
  if (!hasLlmKey) {
    try {
      const res = await fetch(`${env.OLLAMA_HOST || "http://127.0.0.1:11434"}/api/tags`, { signal: AbortSignal.timeout(1500) });
      ollama = res.ok;
    } catch {
      ollama = false;
    }
  }
  checks.push(
    hasLlmKey || ollama
      ? { ok: true, label: "model", detail: hasLlmKey ? "a key is set" : "local Ollama is running (free)" }
      : {
          ok: false,
          label: "model",
          detail: "no key and no local Ollama",
          fix: "set ANTHROPIC_API_KEY or OPENROUTER_API_KEY in .env, or run Ollama (ollama.com)",
        },
  );
  checks.push({ ok: true, label: "keys set", detail: setKeys.length ? setKeys.join(", ") : "none" });

  const width = Math.max(...checks.map((c) => c.label.length));
  console.log("editin-live doctor\n");
  for (const c of checks) {
    console.log(`  ${c.ok ? "ok " : "-- "} ${c.label.padEnd(width)}  ${c.detail}`);
    if (!c.ok && c.fix) console.log(`  ${" ".repeat(4 + width)}  fix: ${c.fix}`);
  }
  const bad = checks.filter((c) => !c.ok).length;
  console.log(bad ? `\n${bad} thing${bad > 1 ? "s" : ""} to fix.` : "\nAll good. Run: editin-live <url>");
  return bad ? 1 : 0;
}

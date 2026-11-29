#!/usr/bin/env -S npx tsx
// editin-live: paste a live stream or video link, get short vertical clips with captions.

import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import {
  deepgramTranscriber,
  groqTranscriber,
  loadJob,
  openAiTranscriber,
  whisperCppTranscriber,
  pickLlm,
  pickTranscriber,
  renderMoment,
  renderSavedMoment,
  watch,
  type Llm,
  type Moment,
  type RenderOptions,
  type RenderedClip,
  type Transcriber,
} from "@editin/live-core";
import { HELP, UsageError, parseCli, parseSelection, slugFor, type ClipFlags, type EditinFlags, type LookFlags } from "./args.js";
import { doctor } from "./doctor.js";
import { loadDotEnv } from "./env.js";
import { EDITIN_LINE, describeSource, fmtTime, formatMoment, paint } from "./format.js";

const out = process.stdout;
const err = process.stderr;
const po = paint(out);
const pe = paint(err);

/** One status line on stderr that the next status replaces (on a TTY). */
const status = {
  shown: false,
  set(text: string) {
    if (!err.isTTY) return;
    err.write(`\r\x1b[K${pe.dim(text)}`);
    this.shown = true;
  },
  clear() {
    if (this.shown) err.write("\r\x1b[K");
    this.shown = false;
  },
};

function renderOptionsFor(flags: ClipFlags, workDir: string): RenderOptions {
  return { outDir: join(workDir, "clips"), aspect: flags.aspect, captions: flags.captions, height: flags.hd ? 1920 : 1280 };
}

/** The transcriber and the model. The flags win over the environment. */
function engines(flags: ClipFlags): { transcriber: Transcriber; llm: Llm } {
  const env = { ...process.env };
  if (flags.llm) env.EDITIN_LIVE_LLM = flags.llm;
  return { transcriber: transcriberFor(flags.transcriber, env), llm: pickLlm(env) };
}

/** --transcriber names one adapter. Without it, the first key that is set wins (else local whisper). */
function transcriberFor(name: string | undefined, env: Record<string, string | undefined>): Transcriber {
  switch (name) {
    case "whisper":
      return whisperCppTranscriber({ model: env.EDITIN_WHISPER_MODEL });
    case "groq":
      return groqTranscriber({ apiKey: env.GROQ_API_KEY });
    case "openai":
      return openAiTranscriber({ apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL });
    case "deepgram":
      return deepgramTranscriber({ apiKey: env.DEEPGRAM_API_KEY });
    default:
      return pickTranscriber(env);
  }
}

function showPath(p: string): string {
  const r = relative(process.cwd(), p);
  return r && !r.startsWith("..") ? r : p;
}

async function ask(question: string): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: err });
  try {
    return await new Promise<string | null>((res) => {
      rl.on("SIGINT", () => res(null));
      rl.on("close", () => res(null));
      rl.question(question).then(res, () => res(null));
    });
  } finally {
    rl.close();
  }
}

/** Asks which moments to render. Enter = all. Not a TTY: all. */
async function chooseMoments(moments: Moment[]): Promise<Moment[]> {
  if (!process.stdin.isTTY) return moments;
  while (true) {
    const answer = await ask(`\nRender which? ${pe.dim("(Enter = all, e.g. 1,3 or 2-4, n = none)")} `);
    if (answer === null) return [];
    try {
      return parseSelection(answer, moments.length).map((n) => moments[n - 1]!);
    } catch (e) {
      err.write(`${pe.yellow(e instanceof Error ? e.message : String(e))}\n`);
    }
  }
}

async function renderList(workDir: string, picks: { n: number; moment: Moment }[], opts: RenderOptions): Promise<RenderedClip[]> {
  const clips: RenderedClip[] = [];
  for (const [i, { n, moment }] of picks.entries()) {
    status.set(`Rendering ${i + 1} of ${picks.length}: ${moment.title}`);
    if (!err.isTTY) err.write(`Rendering ${n}: ${moment.title}\n`);
    try {
      const clip = await renderSavedMoment(workDir, moment.id, opts);
      status.clear();
      out.write(`${po.bold(String(n).padStart(2))}  ${showPath(clip.mp4)}\n`);
      clips.push(clip);
    } catch (e) {
      status.clear();
      err.write(`${pe.red(`Render failed for ${n}: ${e instanceof Error ? e.message : String(e)}`)}\n`);
    }
  }
  return clips;
}

function footer(workDir: string, clips: number) {
  if (clips > 0) out.write(`\n${clips} clip${clips > 1 ? "s" : ""} in ${showPath(join(workDir, "clips"))}\n`);
  out.write(`${po.dim(EDITIN_LINE)}\n`);
}

async function clipCommand(url: string, flags: ClipFlags): Promise<number> {
  const workDir = resolve(flags.out ?? join("editin-live-out", slugFor(url)));
  const renderOpts = renderOptionsFor(flags, workDir);
  const { transcriber, llm } = engines(flags);

  // Ctrl-C once: stop reading and keep the moments. Twice: quit now.
  const ac = new AbortController();
  let stops = 0;
  const onSigint = () => {
    stops++;
    if (stops > 1) process.exit(130);
    ac.abort();
    status.clear();
    if (!flags.json) err.write(pe.dim("\nStopping. Press Ctrl-C again to quit now.\n"));
  };
  process.on("SIGINT", onSigint);

  const t0 = performance.now();
  const seconds = () => ((performance.now() - t0) / 1000).toFixed(1);
  const moments: Moment[] = [];
  const rendered = new Map<string, RenderedClip>();
  let duration: number | null = null;
  let fatal = false;

  if (!flags.json) err.write(pe.dim(`editin-live  ·  ${transcriber.name} + ${llm.name}\n`));

  for await (const e of watch(url, {
    workDir,
    transcriber,
    llm,
    rewind: flags.rewind,
    window: flags.window,
    maxMoments: flags.max,
    autoRender: flags.auto ? renderOpts : false,
    language: flags.language,
    signal: ac.signal,
  })) {
    if (flags.json) {
      out.write(JSON.stringify(e) + "\n");
      if (e.type === "moment") moments.push(e.moment);
      if (e.type === "error" && e.fatal) fatal = true;
      continue;
    }
    switch (e.type) {
      case "source":
        duration = e.source.duration;
        status.clear();
        err.write(`${describeSource(e.source)}\n`);
        err.write(pe.dim(`Saving to ${showPath(workDir)}${e.source.kind === "live" ? "  ·  Ctrl-C to stop" : ""}\n\n`));
        break;
      case "status":
        status.set(`${e.message}...`);
        break;
      case "transcript": {
        const last = e.segments.at(-1);
        if (last) status.set(`Listening... ${fmtTime(last.end)}${duration ? ` of ${fmtTime(duration)}` : ""}`);
        break;
      }
      case "moment":
        status.clear();
        moments.push(e.moment);
        out.write(`${formatMoment(moments.length, e.moment)}\n`);
        if (moments.length === 1) out.write(po.dim(`    first moment in ${seconds()} s\n`));
        out.write("\n");
        break;
      case "rendered": {
        status.clear();
        rendered.set(e.clip.momentId, e.clip);
        const n = moments.findIndex((m) => m.id === e.clip.momentId) + 1;
        out.write(`${po.green("saved")} ${n}  ${showPath(e.clip.mp4)}\n\n`);
        break;
      }
      case "error":
        status.clear();
        if (e.fatal) fatal = true;
        err.write(`${e.fatal ? pe.red(e.message) : pe.yellow(e.message)}\n`);
        break;
      case "done":
        status.clear();
        err.write(pe.dim(`Done in ${seconds()} s. ${e.moments} moment${e.moments === 1 ? "" : "s"}.\n`));
        break;
    }
  }
  process.off("SIGINT", onSigint);
  status.clear();

  if (fatal && moments.length === 0) return 1;
  if (flags.json) return fatal ? 1 : 0;
  if (moments.length === 0) {
    err.write("No moments found.\n");
    return 0;
  }
  if (flags.auto) {
    footer(workDir, rendered.size);
    return 0;
  }

  const picks = await chooseMoments(moments);
  if (picks.length === 0) {
    err.write(pe.dim(`Nothing rendered. Later: editin-live render ${showPath(workDir)} 1,2\n`));
    out.write(`${po.dim(EDITIN_LINE)}\n`);
    return 0;
  }
  process.on("SIGINT", () => process.exit(130));
  out.write("\n");
  const clips = await renderList(
    workDir,
    picks.map((m) => ({ n: moments.indexOf(m) + 1, moment: m })),
    renderOpts,
  );
  footer(workDir, clips.length);
  return clips.length === picks.length ? 0 : 1;
}

async function renderCommand(workDirIn: string, targets: string[], flags: ClipFlags): Promise<number> {
  const workDir = resolve(workDirIn);
  const job = await loadJob(workDir);
  const picks: { n: number; moment: Moment }[] = [];
  for (const t of targets) {
    if (t === "all") {
      job.moments.forEach((moment, i) => picks.push({ n: i + 1, moment }));
      continue;
    }
    const byId = job.moments.findIndex((m) => m.id === t);
    const idx = byId >= 0 ? byId : /^\d+$/.test(t) ? Number(t) - 1 : -1;
    const moment = job.moments[idx];
    if (!moment) throw new UsageError(`No moment "${t}" in ${showPath(workDir)} (it has ${job.moments.length})`);
    picks.push({ n: idx + 1, moment });
  }
  process.on("SIGINT", () => process.exit(130));
  const clips = await renderList(workDir, picks, renderOptionsFor(flags, workDir));
  footer(workDir, clips.length);
  return clips.length === picks.length ? 0 : 1;
}

/** The part of @editin/live-ui that the CLI uses. */
type UiModule = {
  startUiServer(o: {
    port?: number;
    engine?: { watch: typeof watch; renderMoment: typeof renderMoment; deps?: () => { transcriber: Transcriber; llm: Llm } };
  }): Promise<{ url: string; close(): Promise<void> }>;
};

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // No browser: the URL is printed anyway.
  }
}

async function uiCommand(port: number, open: boolean): Promise<number> {
  let ui: UiModule;
  try {
    // A literal name, so that the npm build can bundle the UI server into the package.
    ui = (await import("@editin/live-ui")) as unknown as UiModule;
  } catch (e) {
    err.write(`The web page is not installed: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  const deps = () => ({ transcriber: pickTranscriber(process.env), llm: pickLlm(process.env) });
  const server = await ui.startUiServer({ port, engine: { watch, renderMoment, deps } });
  out.write(`editin-live page: ${server.url}\n${po.dim("Press Ctrl-C to stop.")}\n`);
  if (open) openBrowser(server.url);
  process.on("SIGINT", () => {
    void server.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
  return -1; // Keep running.
}

function version(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    // In the npm package the CLI is in dist/lib, two folders below package.json.
    try {
      return (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
    } catch {
      return "unknown";
    }
  }
}

/** editin-live edit: a talk to camera in, an edited video out. */
async function editCommand(input: string, flags: ClipFlags, cut: { maxPause?: number; fillers: boolean; retakes: boolean; chapters: boolean; duration?: number; keepWork: boolean }, lf: LookFlags = {}, editin?: EditinFlags): Promise<number> {
  const { edit, liveEdit, formatTime, loadLook, findLook, mergeLooks, checkLook } = await import("@editin/live-core");
  let look;
  try {
    // The flags get the same checks as the brand file: types, ranges and files that exist.
    const fromFlags = checkLook({
      captions: { style: lf.captions, font: lf.font, color: lf.color, highlight: lf.highlight, position: lf.position, box: lf.box },
      zoom: lf.zoom,
      watermark: lf.watermark ? { image: lf.watermark } : undefined,
      intro: lf.intro,
      outro: lf.outro,
    }, "The look options");
    look = mergeLooks(lf.brand ? loadLook(resolve(lf.brand)) : findLook(), fromFlags);
  } catch (e) {
    err.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  const { transcriber, llm } = engines(flags);
  const outDir = resolve(flags.out ?? join("editin-live-out", slugFor(input) + "-edit"));
  const started = performance.now();
  const secs = () => ((performance.now() - started) / 1000).toFixed(1);
  err.write(pe.dim(`editin-live edit  ·  ${transcriber.name}${cut.chapters ? ` + ${llm.name}` : ""}\n`));
  // Ctrl-C once: end the live recording and make the edit. Twice: quit.
  const stop = new AbortController();
  let presses = 0;
  const onSigint = () => {
    presses++;
    if (presses === 1 && /^https?:\/\//i.test(input)) {
      err.write(pe.dim("\nStopping the recording. The edit is next. Press Ctrl-C again to quit.\n"));
      stop.abort();
    } else process.exit(130);
  };
  process.on("SIGINT", onSigint);
  if (cut.duration) setTimeout(() => stop.abort(), cut.duration * 1000).unref();
  try {
    const common = {
      // Open in Editin: Editin draws the captions (the user can restyle them), so the MP4 has none.
      outDir, transcriber, llm: cut.chapters ? llm : null, language: flags.language, captions: !editin && look.captions?.style !== "none", look,
      maxPause: cut.maxPause, fillers: cut.fillers, retakes: cut.retakes, keepWork: cut.keepWork,
      onStatus: (m: string) => err.write(pe.dim(`[${secs()} s] ${m}\n`)),
    };
    const r = /^https?:\/\//i.test(input)
      ? await liveEdit(input, {
          ...common, stop: stop.signal, rewind: flags.rewind,
          onLive: ({ recorded, transcribed }) => err.write(`${pe.red("●")} Live  ${formatTime(recorded)} recorded · ${formatTime(transcribed)} ready to edit  ${pe.dim("· Ctrl-C to end and edit")}\n`),
        })
      : await edit(input, common);
    process.off("SIGINT", onSigint);
    const p = r.plan;
    const saved = p.sourceDuration - p.editedDuration;
    out.write(`\n${po.bold(r.title)}\n`);
    out.write(`${formatTime(p.sourceDuration)} raw  →  ${formatTime(p.editedDuration)} edited  (${Math.round((saved / p.sourceDuration) * 100)}% cut, ${p.cuts.length} cuts)\n`);
    if (r.chapters.length) out.write("\nChapters\n" + r.chapters.map((c) => `  ${formatTime(c.start).padStart(5)}  ${c.title}`).join("\n") + "\n");
    out.write(`\n  ${showPath(r.mp4)}\n  ${showPath(r.srt)}\n${r.chaptersFile ? `  ${showPath(r.chaptersFile)}\n` : ""}  ${showPath(r.planFile)}\n`);
    out.write(pe.dim(`\nDone in ${secs()} s.  ` + Object.entries(r.timings).map(([k, v]) => `${k} ${v.toFixed(1)} s`).join(" · ") + "\n"));
    if (editin) {
      // The edit is done and saved: a problem with Editin does not make the edit fail.
      await openInEditin(r.planFile, { ...editin, editableCaptions: true });
    }
    return 0;
  } catch (e) {
    err.write(`\n${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

/**
 * Open in Editin: sends an edit (its folder or its edit.json) to the Editin app and prints the link.
 * Without an API key it prints one line on how to get one. Returns the exit code.
 */
async function openInEditin(target: string, editin: EditinFlags): Promise<number> {
  const { sendToEditin, EditinError, EDITIN_KEYS_URL } = await import("@editin/live-core");
  if (!process.env.EDITIN_API_KEY?.trim()) {
    err.write(`To open this edit in Editin, make an API key at ${EDITIN_KEYS_URL}, set EDITIN_API_KEY, then run: editin-live send ${showPath(resolve(target).replace(/[\\/]edit\.json$/, ""))}\n`);
    return 1;
  }
  try {
    const r = await sendToEditin(target, {
      brandId: editin.brandId,
      folderId: editin.folderId,
      burnedCaptions: editin.editableCaptions ? false : undefined,
      onStatus: (m) => err.write(pe.dim(`${m}\n`)),
    });
    out.write(`\n${po.bold("Opened in Editin:")} ${r.url}\n`);
    if (r.existing) out.write(pe.dim("Editin had this file before: this is the same video.\n"));
    else if (r.captions) out.write(pe.dim(`${r.captions} captions that you can restyle. Add a brand template, B-roll and post from Editin.\n`));
    else if (!editin.editableCaptions) out.write(pe.dim("The MP4 shows its captions, so Editin added none. For captions that you can restyle, edit again with --to-editin.\n"));
    return 0;
  } catch (e) {
    err.write(`${e instanceof EditinError ? e.message : `Could not open the edit in Editin: ${e instanceof Error ? e.message : String(e)}`}\n`);
    return 1;
  }
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  loadDotEnv();
  const cmd = parseCli(argv);
  switch (cmd.cmd) {
    case "help":
      out.write(HELP + "\n");
      return 0;
    case "version":
      out.write(version() + "\n");
      return 0;
    case "doctor":
      return doctor();
    case "mcp": {
      const { startMcpServer } = await import("@editin/live-mcp");
      await startMcpServer();
      return -1; // Keep running: stdio stays open.
    }
    case "ui":
      return uiCommand(cmd.port, cmd.open);
    case "render":
      return renderCommand(cmd.workDir, cmd.targets, cmd.flags);
    case "clip":
      return clipCommand(cmd.url, cmd.flags);
    case "edit":
      return editCommand(cmd.input, cmd.flags, cmd.cut, cmd.look, cmd.editin);
    case "send":
      return openInEditin(cmd.target, cmd.editin);
  }
}

function isMain(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(resolve(arg))).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  main().then(
    (code) => {
      if (code >= 0) process.exit(code);
    },
    (e: unknown) => {
      status.clear();
      if (e instanceof UsageError) {
        err.write(`${e.message}\n`);
        process.exit(2);
      }
      err.write(`${pe.red(e instanceof Error ? e.message : String(e))}\n`);
      process.exit(1);
    },
  );
}

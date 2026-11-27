// Open in Editin: send a finished edit to the Editin app (editin.app). There the user can restyle
// the captions, put a brand template on the video, add B-roll and post it.
// Plain fetch, no new deps. The API key stays in the Authorization header and is never printed.

import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { probeMedia } from "../render/tools.js";

/** The Editin API. EDITIN_API_URL changes it (for example http://localhost:8787 for a local Editin). */
export const EDITIN_API_URL = "https://editin.app/api";
/** Where a user makes an API key. */
export const EDITIN_KEYS_URL = "https://editin.app/settings/api-keys";

export type EditinErrorKind = "no-key" | "auth" | "input" | "server";

export class EditinError extends Error {
  constructor(message: string, readonly kind: EditinErrorKind, readonly status?: number) {
    super(message);
    this.name = "EditinError";
  }
}

export type SendToEditinOptions = {
  /** Default: EDITIN_API_KEY. */
  apiKey?: string;
  /** Default: EDITIN_API_URL, else https://editin.app/api. */
  apiUrl?: string;
  brandId?: string;
  folderId?: string;
  /**
   * True: the MP4 shows the captions in the picture, so Editin adds no caption items.
   * False: Editin adds caption items that the user can restyle.
   * Default: the value in edit.json (captionsBurned), else true (an edit burns its captions by default).
   */
  burnedCaptions?: boolean;
  /** An Editin caption template, for example subtitle, statement or classic. */
  captionTemplate?: string;
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
  /** For tests. */
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  probe?: (path: string) => Promise<{ duration: number; width: number; height: number }>;
};

export type SendToEditinResult = {
  videoId: string;
  /** The Director page: the user watches the video there and comments. */
  url: string;
  editorUrl: string;
  /** The number of caption lines that Editin made. */
  captions: number;
  /** True: Editin had this file before, and this is that video. */
  existing: boolean;
};

type EditJson = {
  title?: string;
  mp4?: string;
  width?: number;
  height?: number;
  editedDuration?: number;
  introSeconds?: number;
  captionsBurned?: boolean;
  [key: string]: unknown;
};

/** The edit.json of an output folder, or the file itself. Another file name is an error. */
export function editJsonPath(target: string): string {
  const path = resolve(target);
  if (!path.endsWith(".json")) return join(path, "edit.json");
  if (basename(path) !== "edit.json") throw new EditinError(`Send an output folder or its edit.json, not ${basename(path)}.`, "input");
  return path;
}

/** The fields of edit.json that Editin gets. Local paths (input) and the cut lists stay on this computer. */
export function editPayload(edit: EditJson, media: { duration: number; width: number; height: number } | null) {
  const { input: _input, keep: _keep, cuts: _cuts, chaptersInSource: _src, ...rest } = edit;
  return {
    ...rest,
    ...(media && media.duration > 0 ? { duration: media.duration } : {}),
    ...(media && media.width > 0 && media.height > 0 ? { width: media.width, height: media.height } : {}),
  };
}

/**
 * Sends an edit to Editin: it uploads the MP4, then Editin makes a video with the MP4 as the clip
 * and caption items from the word times. Returns the video ID and its Director link.
 */
export async function sendToEditin(target: string, opts: SendToEditinOptions = {}): Promise<SendToEditinResult> {
  const env = opts.env ?? process.env;
  const apiKey = (opts.apiKey ?? env.EDITIN_API_KEY ?? "").trim();
  if (!apiKey) throw new EditinError(`No Editin API key. Make one at ${EDITIN_KEYS_URL}, then set EDITIN_API_KEY.`, "no-key");
  const api = (opts.apiUrl ?? env.EDITIN_API_URL ?? EDITIN_API_URL).replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;

  const planFile = editJsonPath(target);
  let edit: EditJson;
  try {
    edit = JSON.parse(await readFile(planFile, "utf8")) as EditJson;
  } catch (e) {
    // Do not put the parse error in the message: it can show the text of the file.
    const why = e instanceof SyntaxError ? "it is not valid JSON" : (e as NodeJS.ErrnoException).code === "ENOENT" ? "the file is not there" : "the file cannot be read";
    throw new EditinError(`Could not read ${planFile}: ${why}. Make the edit again.`, "input");
  }
  // An older edit.json names no MP4: then the folder's only MP4 is the edit.
  const name = edit.mp4 ?? (await readdir(dirname(planFile)).catch(() => [] as string[])).filter((f) => f.endsWith(".mp4")).reduce<string | undefined>((one, f, i) => (i === 0 ? f : undefined), undefined);
  if (!name) throw new EditinError(`${planFile} names no MP4. Make the edit again.`, "input");
  const mp4 = join(dirname(planFile), basename(name));
  let bytes: number;
  try {
    bytes = (await stat(mp4)).size;
  } catch {
    throw new EditinError(`The edited video ${mp4} is not there.`, "input");
  }
  // The real length and size of the MP4 (an intro or an outro makes it longer than the edit).
  const media = await (opts.probe ?? ((p: string) => probeMedia(p, opts.signal)))(mp4).catch(() => null);

  /** One API call. Returns the JSON answer, or throws an EditinError with the API's own message. */
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await doFetch(`${api}${path}`, {
        method,
        headers: { authorization: `Bearer ${apiKey}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (e) {
      throw new EditinError(`Could not reach Editin at ${api}: ${e instanceof Error ? e.message : String(e)}`, "server");
    }
    const data = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (!res.ok) {
      const said = typeof data.error === "string" ? data.error : data.error ? JSON.stringify(data.error).slice(0, 300) : res.statusText;
      if (res.status === 401) throw new EditinError(`Editin did not accept the API key. Make a new one at ${EDITIN_KEYS_URL}.`, "auth", 401);
      if (res.status === 403) throw new EditinError(`Editin refused the request: ${said}`, "auth", 403);
      throw new EditinError(`Editin answered ${res.status}: ${said}`, res.status < 500 ? "input" : "server", res.status);
    }
    return data as T;
  };

  opts.onStatus?.(`Uploading ${basename(mp4)} (${Math.round(bytes / 1e6)} MB) to Editin`);
  const upload = await call<{ assetId: string; uploadUrl: string }>("POST", "/v1/uploads", { fileName: basename(mp4), contentType: "video/mp4" });
  // The file goes straight to storage (a signed URL), as a stream: a long edit does not fill the memory.
  let put: Response;
  try {
    put = await doFetch(upload.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "video/mp4", "content-length": String(bytes) },
      body: Readable.toWeb(createReadStream(mp4)) as ReadableStream,
      duplex: "half",
      signal: opts.signal,
    } as RequestInit);
  } catch (e) {
    throw new EditinError(`The upload failed: ${e instanceof Error ? e.message : String(e)}`, "server");
  }
  if (!put.ok) throw new EditinError(`The upload failed (${put.status}).`, "server", put.status);
  await call("POST", `/v1/uploads/${upload.assetId}/complete`);

  opts.onStatus?.("Making the video in Editin");
  const burnedCaptions = opts.burnedCaptions ?? (typeof edit.captionsBurned === "boolean" ? edit.captionsBurned : true);
  const made = await call<{ projectId: string; directorUrl: string; editorUrl: string; captions: number; existing: boolean }>("POST", "/v1/imports/editin-live", {
    assetId: upload.assetId,
    edit: editPayload(edit, media),
    burnedCaptions,
    ...(opts.captionTemplate ? { captionTemplate: opts.captionTemplate } : {}),
    ...(opts.brandId ? { brandId: opts.brandId } : {}),
    ...(opts.folderId ? { folderId: opts.folderId } : {}),
  });
  return { videoId: made.projectId, url: made.directorUrl, editorUrl: made.editorUrl, captions: made.captions, existing: made.existing };
}

// Shared HTTP helpers for the cloud transcribers (plain fetch, no SDKs).
import { openAsBlob } from "node:fs";
import { basename } from "node:path";

/** A FormData `file` part from a file on disk. */
export async function fileBlob(path: string): Promise<{ blob: Blob; name: string }> {
  const blob = await openAsBlob(path, { type: path.endsWith(".wav") ? "audio/wav" : "application/octet-stream" });
  return { blob, name: basename(path) };
}

/** Throws a clear error for a failed HTTP response. Retries are left to the caller. */
export async function checkResponse(provider: string, res: Response): Promise<void> {
  if (res.ok) return;
  let detail = "";
  try {
    detail = (await res.text()).slice(0, 400);
  } catch {
    // keep the empty detail
  }
  const hint =
    res.status === 401 || res.status === 403 ? " Check the API key." :
    res.status === 413 ? " The audio chunk is too big for this provider; use shorter chunks." :
    res.status === 429 ? " The provider limits the rate; wait and try again." : "";
  throw new HttpError(provider, res.status, `${provider} transcription failed (HTTP ${res.status}).${hint} ${detail}`.trim());
}

export class HttpError extends Error {
  constructor(public readonly provider: string, public readonly status: number, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

/** Calls `fn`, and tries again after a wait for HTTP 429 and 5xx (up to `tries` times). */
export async function withRetry<T>(fn: () => Promise<T>, signal?: AbortSignal, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const retry = e instanceof HttpError && (e.status === 429 || e.status >= 500);
      if (!retry || i >= tries || signal?.aborted) throw e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** (i - 1)));
    }
  }
}

// A small HTTP helper for the model adapters: POST JSON with a timeout, retries and an AbortSignal.

/** An error from a model provider. `status` is the HTTP status, or null for a network error. */
export class LlmError extends Error {
  constructor(
    message: string,
    public readonly status: number | null = null,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

export type PostOptions = {
  headers?: Record<string, string>;
  /** The time limit of one attempt, in ms (default 120 000). */
  timeoutMs?: number;
  /** How many more attempts after the first one (default 3). */
  retries?: number;
  signal?: AbortSignal;
  /** For tests: the first wait in ms (default 1000). It doubles on each retry. */
  backoffMs?: number;
  fetch?: typeof fetch;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** The wait that the server asks for in Retry-After, in ms, or null. */
function retryAfterMs(res: Response): number | null {
  const v = res.headers.get("retry-after");
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.min(s * 1000, 60_000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 60_000)) : null;
}

/** POSTs `body` as JSON and returns the parsed JSON reply. Retries on 408, 409, 429, 5xx, timeouts and network errors. */
export async function postJson<T = unknown>(url: string, body: unknown, opts: PostOptions = {}): Promise<T> {
  const { headers = {}, timeoutMs = 120_000, retries = 3, signal, backoffMs = 1000 } = opts;
  const doFetch = opts.fetch ?? globalThis.fetch;
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason;
    const timeout = AbortSignal.timeout(timeoutMs);
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let wait = backoffMs * 2 ** attempt * (0.75 + Math.random() * 0.5);
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: both,
      });
      if (res.ok) return (await res.json()) as T;
      const text = (await res.text().catch(() => "")).slice(0, 500);
      const retryable = res.status === 408 || res.status === 409 || res.status === 429 || res.status >= 500;
      last = new LlmError(`HTTP ${res.status} from ${new URL(url).host}: ${text}`, res.status, retryable);
      if (!retryable) throw last;
      wait = retryAfterMs(res) ?? wait;
    } catch (err) {
      // The caller stopped the job: stop now, with no retry.
      if (signal?.aborted) throw signal.reason;
      if (err instanceof LlmError && !err.retryable) throw err;
      if (err instanceof LlmError) last = err;
      else if (timeout.aborted) last = new LlmError(`Timeout after ${timeoutMs} ms from ${new URL(url).host}`, null, true);
      else last = new LlmError(`Network error to ${new URL(url).host}: ${(err as Error)?.message ?? err}`, null, true);
    }
    if (attempt < retries) await sleep(wait, signal);
  }
  throw last;
}

/** Parses the JSON text of a model. Removes a ```json fence if the model adds one. */
export function parseModelJson<T>(text: string, provider: string): T {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t) as T;
  } catch {
    throw new LlmError(`${provider} returned text that is not JSON: ${t.slice(0, 200)}`);
  }
}

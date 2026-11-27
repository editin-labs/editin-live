// The Ollama adapter: a local model, free, with no key. /api/chat with format = the JSON schema.
import type { Llm } from "../types.js";
import { LlmError, parseModelJson, postJson, type PostOptions } from "./http.js";

/** A small current model (about 2.5 GB) that follows a JSON schema well and reads a long context. */
export const OLLAMA_DEFAULT_MODEL = "qwen3:4b";

export type OllamaOptions = {
  model?: string;
  /** Default: OLLAMA_HOST or http://localhost:11434. */
  host?: string;
  /** The context size in tokens (default 32768). Ollama's own default is too small for a transcript. */
  numCtx?: number;
} & Pick<PostOptions, "timeoutMs" | "retries" | "backoffMs" | "fetch">;

type Reply = { message?: { content?: string }; done_reason?: string; error?: string };

export function ollamaLlm(opts: OllamaOptions = {}): Llm {
  const model = opts.model ?? OLLAMA_DEFAULT_MODEL;
  let host = opts.host ?? "http://localhost:11434";
  if (!/^https?:\/\//.test(host)) host = `http://${host}`;
  const url = `${host.replace(/\/$/, "")}/api/chat`;
  return {
    name: `ollama:${model}`,
    async json<T>(req: Parameters<Llm["json"]>[0]) {
      let reply: Reply;
      try {
        reply = await postJson<Reply>(
          url,
          {
            model,
            stream: false,
            // Thinking makes a small local model much slower and does not help this job.
            think: false,
            format: req.schema,
            messages: [
              { role: "system", content: req.system },
              { role: "user", content: req.user },
            ],
            options: { temperature: 0, num_ctx: opts.numCtx ?? 32768, num_predict: req.maxTokens ?? 4000 },
          },
          { signal: req.signal, timeoutMs: opts.timeoutMs ?? 600_000, retries: opts.retries ?? 1, backoffMs: opts.backoffMs, fetch: opts.fetch },
        );
      } catch (err) {
        if (err instanceof LlmError && err.status === 404) {
          throw new LlmError(`Ollama has no model "${model}". Run: ollama pull ${model}`, 404);
        }
        if (err instanceof LlmError && err.status === null) {
          throw new LlmError(`Ollama does not answer at ${host}. Install it from https://ollama.com and start it, or set an API key (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY or OPENAI_API_KEY).`);
        }
        throw err;
      }
      if (reply.error) throw new LlmError(`Ollama: ${reply.error}`);
      if (reply.done_reason === "length") throw new LlmError("Ollama stopped at num_predict: the JSON is not complete.");
      const data = parseModelJson<T>(reply.message?.content ?? "", "Ollama");
      // A local model costs nothing.
      return { data, costUsd: 0 };
    },
  };
}

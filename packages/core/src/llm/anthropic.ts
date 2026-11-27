// The Anthropic adapter: the Messages API with plain fetch and structured output (output_config.format = json_schema).
import type { Llm } from "../types.js";
import { LlmError, parseModelJson, postJson, type PostOptions } from "./http.js";
import { PRICES } from "./prices.js";

/** Small, fast and cheap ($0.10 / $0.50 for each 1M tokens): good for a job that reads a transcript and picks parts. */
export const ANTHROPIC_DEFAULT_MODEL = "claude-haiku-5-5";

export type AnthropicOptions = {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** "low" (default): the job is simple, so less thinking is faster and cheaper. */
  effort?: "low" | "medium" | "high";
} & Pick<PostOptions, "timeoutMs" | "retries" | "backoffMs" | "fetch">;

type Reply = {
  content?: Array<{ type: string; text?: string }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
};

export function anthropicLlm(opts: AnthropicOptions): Llm {
  const model = opts.model ?? ANTHROPIC_DEFAULT_MODEL;
  const url = `${(opts.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`;
  return {
    name: `anthropic:${model}`,
    async json<T>(req: Parameters<Llm["json"]>[0]) {
      const body: Record<string, unknown> = {
        model,
        max_tokens: req.maxTokens ?? 8000,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
        output_config: { effort: opts.effort ?? "low", format: { type: "json_schema", schema: req.schema } },
      };
      // No "thinking: disabled": with it, Haiku 5.5 picked clearly weaker clips in the smoke test. Low effort keeps it short.
      const reply = await postJson<Reply>(url, body, {
        headers: { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
        signal: req.signal,
        timeoutMs: opts.timeoutMs,
        retries: opts.retries,
        backoffMs: opts.backoffMs,
        fetch: opts.fetch,
      });
      if (reply.stop_reason === "refusal") throw new LlmError("Anthropic refused the request.");
      if (reply.stop_reason === "max_tokens") throw new LlmError("Anthropic stopped at max_tokens: the JSON is not complete.");
      const text = (reply.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const data = parseModelJson<T>(text, "Anthropic");
      return { data, costUsd: anthropicCost(model, reply.usage) };
    },
  };
}

/** The cost from the usage block. A cache write costs 1.25x the input price, a cache read 0.1x. */
export function anthropicCost(model: string, u: Reply["usage"]): number | null {
  const p = PRICES[model];
  if (!p || !u) return null;
  const input = (u.input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0);
  return (input * p[0] + (u.output_tokens ?? 0) * p[1]) / 1e6;
}

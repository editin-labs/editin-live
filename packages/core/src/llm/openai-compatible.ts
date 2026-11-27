// One adapter for OpenAI, Groq and OpenRouter: /chat/completions with response_format = json_schema.
import type { Llm } from "../types.js";
import { LlmError, parseModelJson, postJson, type PostOptions } from "./http.js";
import { estimateCost } from "./prices.js";

export type OpenAiProvider = "openai" | "groq" | "openrouter";

export const OPENAI_COMPATIBLE: Record<OpenAiProvider, { baseUrl: string; model: string }> = {
  // A small, cheap current model with strict JSON schema support.
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini" },
  // Groq supports strict json_schema on the gpt-oss models, and it is very fast.
  groq: { baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-20b" },
  // The model that Editin uses now for this job: about $0.001 for each call.
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1-flash" },
};

export type OpenAiCompatibleOptions = {
  provider: OpenAiProvider;
  apiKey: string;
  model?: string;
  baseUrl?: string;
} & Pick<PostOptions, "timeoutMs" | "retries" | "backoffMs" | "fetch">;

type Reply = {
  choices?: Array<{ message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

export function openAiCompatibleLlm(opts: OpenAiCompatibleOptions): Llm {
  const def = OPENAI_COMPATIBLE[opts.provider];
  const model = opts.model ?? def.model;
  const url = `${(opts.baseUrl ?? def.baseUrl).replace(/\/$/, "")}/chat/completions`;
  return {
    name: `${opts.provider}:${model}`,
    async json<T>(req: Parameters<Llm["json"]>[0]) {
      const maxTokens = req.maxTokens ?? 4000;
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: req.schema } },
      };
      if (opts.provider === "openai") {
        // The new OpenAI models accept only max_completion_tokens. Low effort: the job is simple.
        body.max_completion_tokens = maxTokens;
        if (/^(gpt-5|o\d)/.test(model)) body.reasoning_effort = "low";
      } else {
        body.max_tokens = maxTokens;
      }
      if (opts.provider === "openrouter") {
        // Ask for the cost, and use only providers that support response_format.
        body.usage = { include: true };
        body.provider = { require_parameters: true };
        body.reasoning = { enabled: false };
      }
      const reply = await postJson<Reply>(url, body, {
        headers: { authorization: `Bearer ${opts.apiKey}` },
        signal: req.signal,
        timeoutMs: opts.timeoutMs,
        retries: opts.retries,
        backoffMs: opts.backoffMs,
        fetch: opts.fetch,
      });
      const choice = reply.choices?.[0];
      if (choice?.message?.refusal) throw new LlmError(`${opts.provider} refused the request: ${choice.message.refusal}`);
      if (choice?.finish_reason === "length") throw new LlmError(`${opts.provider} stopped at max tokens: the JSON is not complete.`);
      const text = choice?.message?.content;
      if (!text) throw new LlmError(`${opts.provider} returned no content.`);
      const data = parseModelJson<T>(text, opts.provider);
      const u = reply.usage;
      const costUsd = typeof u?.cost === "number" ? u.cost : u ? estimateCost(model, u.prompt_tokens ?? 0, u.completion_tokens ?? 0) : null;
      return { data, costUsd };
    },
  };
}

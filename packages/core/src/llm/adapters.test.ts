import { describe, expect, it } from "vitest";
import { anthropicLlm } from "./anthropic.js";
import { LlmError, postJson } from "./http.js";
import { ollamaLlm } from "./ollama.js";
import { openAiCompatibleLlm } from "./openai-compatible.js";
import { pickLlm } from "./pick.js";

type Call = { url: string; init: RequestInit; body: any };

/** A fake fetch that answers with the given replies in order. */
function mockFetch(...replies: Array<{ status?: number; json?: unknown; headers?: Record<string, string> } | Error>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const schema = { type: "object", properties: { a: { type: "number" } }, required: ["a"], additionalProperties: false };
const req = { system: "sys", user: "hello", schema };

describe("anthropicLlm", () => {
  it("sends a Messages request with a JSON schema and reads the text and the cost", async () => {
    const f = mockFetch({ json: { content: [{ type: "text", text: '{"a":1}' }], stop_reason: "end_turn", usage: { input_tokens: 10000, output_tokens: 1000 } } });
    const llm = anthropicLlm({ apiKey: "k", fetch: f.fn });
    const out = await llm.json<{ a: number }>(req);
    expect(out.data).toEqual({ a: 1 });
    expect(out.costUsd).toBeCloseTo((10000 * 0.1 + 1000 * 0.5) / 1e6);
    const c = f.calls[0]!;
    expect(c.url).toBe("https://api.anthropic.com/v1/messages");
    expect((c.init.headers as Record<string, string>)["x-api-key"]).toBe("k");
    expect(c.body.model).toBe("claude-haiku-5-5");
    expect(c.body.system).toBe("sys");
    expect(c.body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(c.body.output_config.format).toEqual({ type: "json_schema", schema });
    expect(c.body.thinking).toBeUndefined();
    expect(c.body.output_config.effort).toBe("low");
    expect(llm.name).toBe("anthropic:claude-haiku-5-5");
  });

  it("gives a null cost for an unknown model", async () => {
    const f = mockFetch({ json: { content: [{ type: "text", text: '{"a":2}' }], usage: { input_tokens: 1, output_tokens: 1 } } });
    const out = await anthropicLlm({ apiKey: "k", model: "claude-new-9", fetch: f.fn }).json(req);
    expect(out.costUsd).toBeNull();
  });

  it("fails on a refusal", async () => {
    const f = mockFetch({ json: { content: [], stop_reason: "refusal" } });
    await expect(anthropicLlm({ apiKey: "k", fetch: f.fn }).json(req)).rejects.toThrow(/refused/);
  });
});

describe("openAiCompatibleLlm", () => {
  const reply = (content: string, usage?: object) => ({ json: { choices: [{ message: { content }, finish_reason: "stop" }], usage } });

  it("OpenRouter: sends response_format json_schema, asks for the cost and reads it", async () => {
    const f = mockFetch(reply('{"a":3}', { prompt_tokens: 5, completion_tokens: 5, cost: 0.0012 }));
    const llm = openAiCompatibleLlm({ provider: "openrouter", apiKey: "k", fetch: f.fn });
    const out = await llm.json(req);
    expect(out).toEqual({ data: { a: 3 }, costUsd: 0.0012 });
    const c = f.calls[0]!;
    expect(c.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((c.init.headers as Record<string, string>).authorization).toBe("Bearer k");
    expect(c.body.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(c.body.messages[0]).toEqual({ role: "system", content: "sys" });
    expect(c.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "result", strict: true, schema } });
    expect(c.body.usage).toEqual({ include: true });
    expect(c.body.max_tokens).toBe(4000);
  });

  it("OpenAI: uses max_completion_tokens and estimates the cost from the price table", async () => {
    const f = mockFetch(reply('```json\n{"a":4}\n```', { prompt_tokens: 1_000_000, completion_tokens: 0 }));
    const out = await openAiCompatibleLlm({ provider: "openai", apiKey: "k", fetch: f.fn }).json(req);
    expect(out.data).toEqual({ a: 4 });
    expect(out.costUsd).toBeCloseTo(0.25);
    expect(f.calls[0]!.body.max_completion_tokens).toBe(4000);
    expect(f.calls[0]!.body.max_tokens).toBeUndefined();
  });

  it("Groq: uses its base URL and gives a null cost when usage is missing", async () => {
    const f = mockFetch(reply('{"a":5}'));
    const out = await openAiCompatibleLlm({ provider: "groq", apiKey: "k", model: "x", fetch: f.fn }).json(req);
    expect(f.calls[0]!.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(out.costUsd).toBeNull();
  });

  it("fails when the JSON is cut at max tokens", async () => {
    const f = mockFetch({ json: { choices: [{ message: { content: '{"a":' }, finish_reason: "length" }] } });
    await expect(openAiCompatibleLlm({ provider: "groq", apiKey: "k", fetch: f.fn }).json(req)).rejects.toThrow(/max tokens/);
  });
});

describe("ollamaLlm", () => {
  it("sends format = schema with stream off, and costs nothing", async () => {
    const f = mockFetch({ json: { message: { content: '{"a":6}' }, done_reason: "stop" } });
    const out = await ollamaLlm({ host: "localhost:1234", fetch: f.fn }).json(req);
    expect(out).toEqual({ data: { a: 6 }, costUsd: 0 });
    const c = f.calls[0]!;
    expect(c.url).toBe("http://localhost:1234/api/chat");
    expect(c.body.format).toEqual(schema);
    expect(c.body.stream).toBe(false);
    expect(c.body.model).toBe("qwen3:4b");
  });

  it("says how to pull a missing model", async () => {
    const f = mockFetch({ status: 404, json: { error: "model not found" } });
    await expect(ollamaLlm({ fetch: f.fn }).json(req)).rejects.toThrow(/ollama pull qwen3:4b/);
  });
});

describe("postJson", () => {
  it("retries on 429 and 5xx, then succeeds", async () => {
    const f = mockFetch({ status: 429, headers: { "retry-after": "0" } }, { status: 503 }, { json: { ok: 1 } });
    expect(await postJson("https://x.test/a", {}, { fetch: f.fn, backoffMs: 1 })).toEqual({ ok: 1 });
    expect(f.calls.length).toBe(3);
  });

  it("retries a network error", async () => {
    const f = mockFetch(new TypeError("fetch failed"), { json: { ok: 2 } });
    expect(await postJson("https://x.test/a", {}, { fetch: f.fn, backoffMs: 1 })).toEqual({ ok: 2 });
  });

  it("does not retry a 400", async () => {
    const f = mockFetch({ status: 400, json: { error: "bad" } });
    const err = await postJson<never>("https://x.test/a", {}, { fetch: f.fn, backoffMs: 1 }).catch((e: LlmError) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.status).toBe(400);
    expect(f.calls.length).toBe(1);
  });

  it("stops after the last retry", async () => {
    const f = mockFetch({ status: 500 });
    await expect(postJson("https://x.test/a", {}, { fetch: f.fn, backoffMs: 1, retries: 2 })).rejects.toThrow(/HTTP 500/);
    expect(f.calls.length).toBe(3);
  });

  it("times out an attempt that is too slow", async () => {
    const slow = ((_: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    await expect(postJson("https://x.test/a", {}, { fetch: slow, timeoutMs: 20, retries: 1, backoffMs: 1 })).rejects.toThrow(/Timeout/);
  });

  it("stops at once, with no retry, when the caller aborts", async () => {
    const ac = new AbortController();
    let n = 0;
    const f = (async () => {
      n++;
      ac.abort(new Error("stopped"));
      return new Response("", { status: 503 });
    }) as unknown as typeof fetch;
    await expect(postJson("https://x.test/a", {}, { fetch: f, signal: ac.signal, backoffMs: 1 })).rejects.toThrow("stopped");
    expect(n).toBe(1);
  });
});

describe("pickLlm", () => {
  it("picks by the keys that are set, in order, and Ollama when none is set", () => {
    expect(pickLlm({ OPENAI_API_KEY: "x", GROQ_API_KEY: "y" }).name).toBe("groq:openai/gpt-oss-20b");
    expect(pickLlm({ OPENROUTER_API_KEY: "x", ANTHROPIC_API_KEY: "y" }).name).toBe("anthropic:claude-haiku-5-5");
    expect(pickLlm({ OPENROUTER_API_KEY: "x" }).name).toBe("openrouter:deepseek/deepseek-v4.1-flash");
    expect(pickLlm({ OPENAI_API_KEY: "x" }).name).toBe("openai:gpt-5-mini");
    expect(pickLlm({}).name).toBe("ollama:qwen3:4b");
  });

  it("takes EDITIN_LIVE_LLM=provider:model first, with a colon in the model name", () => {
    expect(pickLlm({ ANTHROPIC_API_KEY: "y", EDITIN_LIVE_LLM: "ollama:llama3.2:3b" }).name).toBe("ollama:llama3.2:3b");
    expect(pickLlm({ OPENROUTER_API_KEY: "x", EDITIN_LIVE_LLM: "openrouter" }).name).toBe("openrouter:deepseek/deepseek-v4.1-flash");
    expect(() => pickLlm({ EDITIN_LIVE_LLM: "groq:x" })).toThrow(/GROQ_API_KEY/);
    expect(() => pickLlm({ EDITIN_LIVE_LLM: "nope" })).toThrow(/Unknown/);
  });
});

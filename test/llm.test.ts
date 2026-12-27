/**
 * Tests for src/core/llm.ts — request shapes per provider, retry policy,
 * daily budget, and API-key hygiene in error messages. All through an
 * injected fake fetch; no network, injected clock for the budget.
 */

import { describe, expect, it, vi } from "vitest";
import type { LlmConfig } from "../src/config.js";
import { createLlmClient } from "../src/core/llm.js";
import { LlmBudgetError, LlmError, type ChatOptions, type Logger } from "../src/types.js";

const API_KEY = "sk-super-secret-KEY";

const log: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => log,
};

function cfg(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    provider: "anthropic",
    apiKey: API_KEY,
    model: "claude-x",
    baseUrl: "https://api.example.com",
    timeoutMs: 5000,
    ...overrides,
  };
}

function fetchQueue(items: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = items.shift();
    if (next === undefined) throw new Error("fetch queue empty");
    if (next instanceof Error) throw next;
    return next;
  };
  return { fn, calls };
}

const anthropicOk = (text: string) =>
  new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200 });
const openaiOk = (text: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: text } }] }), {
    status: 200,
  });
const deepseekReasoningOk = (reasoning: string) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { role: "assistant", content: "", reasoning_content: reasoning } }],
    }),
    { status: 200 },
  );

const ask: ChatOptions = { system: "sys", messages: [{ role: "user", content: "q" }] };

describe("createLlmClient — request shapes", () => {
  it("anthropic: /v1/messages, x-api-key, top-level system, json suffix", async () => {
    const { fn, calls } = fetchQueue([anthropicOk("hi")]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    const out = await client.chat({ ...ask, json: true, temperature: 0.2 });

    expect(out).toBe("hi");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.example.com/v1/messages");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(API_KEY);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.model).toBe("claude-x");
    expect(body.max_tokens).toBe(1024); // default
    expect(body.system).toContain("sys");
    expect(body.system).toContain("Respond with a single valid JSON object");
    expect(body.messages).toEqual([{ role: "user", content: "q" }]);
    expect(body.temperature).toBe(0.2);
    expect(body.response_format).toBeUndefined();
  });

  it("deepseek/openai-compatible: /chat/completions, Bearer auth, system message, response_format", async () => {
    const { fn, calls } = fetchQueue([openaiOk("hola")]);
    const client = createLlmClient(
      cfg({ provider: "deepseek", baseUrl: "https://api.deepseek.com/v1" }),
      log,
      { fetchFn: fn },
    );
    const out = await client.chat({ ...ask, json: true, maxTokens: 256 });

    expect(out).toBe("hola");
    expect(calls[0]!.url).toBe("https://api.deepseek.com/v1/chat/completions");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe(`Bearer ${API_KEY}`);
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("sys");
    expect(body.messages[1]).toEqual({ role: "user", content: "q" });
    expect(body.max_tokens).toBe(256);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("no json mode: plain system, no response_format", async () => {
    const { fn, calls } = fetchQueue([openaiOk("x")]);
    const client = createLlmClient(cfg({ provider: "openai-compatible" }), log, { fetchFn: fn });
    await client.chat(ask);
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.messages[0].content).toBe("sys");
    expect(body.response_format).toBeUndefined();
  });
});

describe("createLlmClient — retries and errors", () => {
  it("cancels oversized streamed provider output before JSON/schema parsing, without retrying", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    });
    const { fn, calls } = fetchQueue([new Response(body, { status: 200 })]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    await expect(client.chat(ask)).rejects.toThrow("response exceeds 2 MiB");
    expect(cancelled).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("keeps the provider deadline armed while waiting for body bytes", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchFn: typeof fetch = async (_input, init) => {
      calls++;
      const signal = init?.signal;
      if (!signal) throw new Error("request deadline signal missing");
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
        },
      }));
    };
    try {
      const client = createLlmClient(cfg({ timeoutMs: 20 }), log, { fetchFn });
      const result = expect(client.chat(ask)).rejects.toBeInstanceOf(LlmError);
      await vi.runAllTimersAsync();
      await result;
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries on 429 then succeeds", async () => {
    const { fn, calls } = fetchQueue([new Response("slow down", { status: 429 }), anthropicOk("ok!")]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    await expect(client.chat(ask)).resolves.toBe("ok!");
    expect(calls).toHaveLength(2);
  });

  it("gives up after 3 attempts on network errors", async () => {
    const { fn, calls } = fetchQueue([
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    const err: unknown = await client.chat(ask).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(3); // 1 + 2 retries, then stop
  }, 15000);

  it("fails fast on 401 without retrying; body trimmed; api key never leaks", async () => {
    const echoed = `invalid key ${API_KEY} provided ` + "x".repeat(500);
    const { fn, calls } = fetchQueue([new Response(echoed, { status: 401 })]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    const err: unknown = await client.chat(ask).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LlmError);
    expect(err).not.toBeInstanceOf(LlmBudgetError);
    const msg = (err as Error).message;
    expect(msg).toContain("401");
    expect(msg).not.toContain(API_KEY); // redacted even when the server echoes it
    expect(msg.length).toBeLessThan(300); // 200-char body excerpt + prefix
    expect(calls).toHaveLength(1); // no retry on non-retryable status
  });

  it("throws LlmError on malformed provider response", async () => {
    const { fn } = fetchQueue([new Response(JSON.stringify({ nope: true }), { status: 200 })]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });
    await expect(client.chat(ask)).rejects.toBeInstanceOf(LlmError);
  });

  it("uses reasoning_content as plain text when content is empty and no JSON tail", async () => {
    const { fn } = fetchQueue([deepseekReasoningOk("thinking only, no object here")]);
    const client = createLlmClient(cfg({ provider: "deepseek" }), log, { fetchFn: fn });
    await expect(client.chat(ask)).resolves.toBe("thinking only, no object here");
  });

  it("deepseek reasoning models: extracts JSON from reasoning_content when content is empty", async () => {
    const json = '{"setup":"a","punchline":"b"}';
    const { fn } = fetchQueue([
      deepseekReasoningOk(`Drafting twin banter… Final answer: ${json}`),
    ]);
    const client = createLlmClient(cfg({ provider: "deepseek" }), log, { fetchFn: fn });
    await expect(client.chat({ ...ask, json: true })).resolves.toBe(json);
  });
});

describe("createLlmClient — an answer cut at max_tokens", () => {
  /** What qwen/qwen4-max behind OpenRouter returned on 24 December 2026 with max_tokens 500. */
  const openaiCutEmpty = () =>
    new Response(
      // The router pads a slow answer with blank lines before the JSON body.
      "\n         \n\n         \n" +
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: { role: "assistant", content: null, refusal: null, reasoning: "Let me think about the post…" },
            },
          ],
          usage: { completion_tokens: 500, completion_tokens_details: { reasoning_tokens: 500 } },
        }),
      { status: 200 },
    );
  const openaiCutText = (text: string) =>
    new Response(
      JSON.stringify({ choices: [{ finish_reason: "length", message: { role: "assistant", content: text } }] }),
      { status: 200 },
    );
  const sentMaxTokens = (call: { init: RequestInit }) =>
    (JSON.parse(String(call.init.body)) as { max_tokens: number }).max_tokens;
  const openai = (overrides: Partial<LlmConfig> = {}) => cfg({ provider: "openai-compatible", ...overrides });

  it("thinking spent the whole budget: asks once more with four times the budget", async () => {
    const warn = vi.fn();
    const { fn, calls } = fetchQueue([openaiCutEmpty(), openaiOk("the post")]);
    const client = createLlmClient(openai(), { ...log, warn }, { fetchFn: fn });

    await expect(client.chat({ ...ask, maxTokens: 500 })).resolves.toBe("the post");
    expect(calls.map(sentMaxTokens)).toEqual([500, 2000]);
    expect(warn).toHaveBeenCalledWith(
      "llm answer cut at max_tokens, asking again with a larger budget",
      { provider: "openai-compatible", maxTokens: 500, next: 2000, hadText: false },
    );
  });

  it("a JSON answer cut mid-string is asked for again instead of reaching the parser", async () => {
    const whole = '{"question":"Which check first?","options":["a","b","c","d"]}';
    const { fn, calls } = fetchQueue([openaiCutText('{"question":"Which check fi'), openaiOk(whole)]);
    const client = createLlmClient(openai(), log, { fetchFn: fn });

    await expect(client.chat({ ...ask, json: true, maxTokens: 300 })).resolves.toBe(whole);
    expect(calls.map(sentMaxTokens)).toEqual([300, 1200]);
  });

  it("still nothing after the wider ask: one clear error, no third request", async () => {
    const { fn, calls } = fetchQueue([openaiCutEmpty(), openaiCutEmpty()]);
    const client = createLlmClient(openai(), log, { fetchFn: fn });

    await expect(client.chat({ ...ask, maxTokens: 500 })).rejects.toThrow(
      "openai-compatible answer cut at max_tokens=2000 before any text",
    );
    expect(calls).toHaveLength(2);
  });

  it("still cut after the wider ask but with text: returns what there is", async () => {
    const { fn, calls } = fetchQueue([openaiCutText("a long"), openaiCutText("a long answer that still")]);
    const client = createLlmClient(openai(), log, { fetchFn: fn });

    await expect(client.chat({ ...ask, maxTokens: 500 })).resolves.toBe("a long answer that still");
    expect(calls).toHaveLength(2);
  });

  it("anthropic: stop_reason max_tokens widens the default 1024 to the ceiling", async () => {
    const cutAnthropic = new Response(
      JSON.stringify({ stop_reason: "max_tokens", content: [{ type: "text", text: "half an ans" }] }),
      { status: 200 },
    );
    const { fn, calls } = fetchQueue([cutAnthropic, anthropicOk("the whole answer")]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn });

    await expect(client.chat(ask)).resolves.toBe("the whole answer");
    expect(calls.map(sentMaxTokens)).toEqual([1024, 4096]);
  });

  it("a budget already at the ceiling is not asked for again", async () => {
    const { fn, calls } = fetchQueue([openaiCutText("cut at the ceiling")]);
    const client = createLlmClient(openai(), log, { fetchFn: fn });

    await expect(client.chat({ ...ask, maxTokens: 4096 })).resolves.toBe("cut at the ceiling");
    expect(calls).toHaveLength(1);
  });

  it("the wider ask is the same chat(): one unit of the daily budget, error retries stay whole", async () => {
    const { fn, calls } = fetchQueue([
      openaiCutEmpty(),
      new Response("busy", { status: 503 }),
      new Response("busy", { status: 503 }),
      openaiOk("third time"),
    ]);
    const client = createLlmClient(openai(), log, { fetchFn: fn, maxCallsPerDay: 1 });

    await expect(client.chat({ ...ask, maxTokens: 500 })).resolves.toBe("third time");
    expect(calls.map(sentMaxTokens)).toEqual([500, 2000, 2000, 2000]);
    await expect(client.chat(ask)).rejects.toBeInstanceOf(LlmBudgetError);
  });

  it("the wider ask runs under twice the deadline", async () => {
    vi.useFakeTimers();
    try {
      let second: AbortSignal | undefined;
      let n = 0;
      const fn: typeof fetch = (_input, init) => {
        n++;
        if (n === 1) return Promise.resolve(openaiCutEmpty());
        second = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          second!.addEventListener("abort", () => reject(new Error("aborted")));
        });
      };
      const client = createLlmClient(openai({ timeoutMs: 1000 }), log, { fetchFn: fn });
      const pending = client.chat({ ...ask, maxTokens: 500 });
      pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(1500);
      expect(second?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(second?.aborted).toBe(true);
      await vi.runAllTimersAsync();
      await expect(pending).rejects.toBeInstanceOf(LlmError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a malformed body is quoted from its first non-blank character", async () => {
    const { fn } = fetchQueue([new Response('\n      \n\n{"nope":true}', { status: 200 })]);
    const client = createLlmClient(openai(), log, { fetchFn: fn });

    await expect(client.chat(ask)).rejects.toThrow('malformed openai-compatible response: {"nope":true}');
  });
});

describe("createLlmClient — daily budget", () => {
  it("throws LlmBudgetError after N calls and resets on UTC date change", async () => {
    let t = Date.UTC(2026, 0, 1, 12, 0, 0);
    const { fn } = fetchQueue([anthropicOk("a"), anthropicOk("b"), anthropicOk("c")]);
    const client = createLlmClient(cfg(), log, { fetchFn: fn, maxCallsPerDay: 2, now: () => t });

    await expect(client.chat(ask)).resolves.toBe("a");
    await expect(client.chat(ask)).resolves.toBe("b");
    const err: unknown = await client.chat(ask).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmBudgetError);

    t += 24 * 3600 * 1000; // next UTC day → counter resets
    await expect(client.chat(ask)).resolves.toBe("c");
  });
});

// LocalProvider against a fake OpenAI-compatible server (what LM Studio exposes).
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildCompactSystemPrompt } from "@/lib/ai/prompt";
import { LocalProvider } from "@/lib/ai/local";
import { ProviderError } from "@/lib/ai/types";
import { SEED_CHARACTERS } from "@/lib/data/seed";

let models: string[] = ["text-embedding-nomic", "huihui-qwen3.5-4b-abliterated"];
let chunks: string[] = [];
let hold = false;
let modelsStatus = 200;
let requests: { url: string; body: Record<string, unknown> }[] = [];
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ url: req.url ?? "", body: raw ? JSON.parse(raw) : {} });
      if (req.url === "/v1/models") {
        res.writeHead(modelsStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model" })) }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        for (const [i, c] of chunks.entries()) {
          if (hold && i > 0) return; // keep the stream open
          send({ choices: [{ index: 0, delta: { content: c }, finish_reason: null }] });
        }
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 8 } });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => server.close());
beforeEach(() => {
  requests = [];
  chunks = [];
  hold = false;
  modelsStatus = 200;
  models = ["text-embedding-nomic", "huihui-qwen3.5-4b-abliterated"];
  process.env.LOCAL_AI_URL = base;
  delete process.env.LOCAL_MODEL;
  delete process.env.LOCAL_MAX_TOKENS;
});

const req = (signal = new AbortController().signal) => ({
  system: "You are Mira.",
  messages: [{ role: "user" as const, content: "Hi Mira" }],
  signal,
});

describe("LocalProvider (LM Studio)", () => {
  it("uses the loaded model from /v1/models and streams the reply without think tags", async () => {
    chunks = ["<think>She is cheerful", "</think>", "\n\n*waves* ", "Welcome!"];
    let out = "";
    const result = await new LocalProvider().generate({ ...req(), onText: (d) => (out += d) });
    expect(out).toBe("*waves* Welcome!");
    expect(result).toMatchObject({ model: "huihui-qwen3.5-4b-abliterated", stopReason: "end_turn", inputTokens: 50 });

    const chat = requests.find((r) => r.url === "/v1/chat/completions")!;
    expect(chat.body).toMatchObject({
      model: "huihui-qwen3.5-4b-abliterated",
      max_tokens: 400,
      stream: true,
      messages: [
        { role: "system", content: "You are Mira." },
        { role: "user", content: "Hi Mira" },
      ],
    });
    // Plain chat only: the model is never offered tools.
    expect(chat.body).not.toHaveProperty("tools");
    expect(chat.body).not.toHaveProperty("functions");
    expect(chat.body).not.toHaveProperty("tool_choice");
  });

  it("accepts the full chat-completions URL and LOCAL_MODEL / LOCAL_MAX_TOKENS overrides", async () => {
    process.env.LOCAL_AI_URL = `${base}/chat/completions`;
    process.env.LOCAL_MODEL = "my-model";
    process.env.LOCAL_MAX_TOKENS = "300";
    chunks = ["ok"];
    await new LocalProvider().generate({ ...req(), onText: () => {} });
    expect(requests.map((r) => r.url)).toEqual(["/v1/chat/completions"]);
    expect(requests[0].body).toMatchObject({ model: "my-model", max_tokens: 300 });
  });

  it("asks the caller to discard reasoning shown before a lone </think>", async () => {
    chunks = ["thinking about it", "</think>", "Hello!"];
    let out = "";
    let resets = 0;
    await new LocalProvider().generate({
      ...req(),
      onText: (d) => (out += d),
      onReset: () => {
        resets++;
        out = "";
      },
    });
    expect(out).toBe("Hello!");
    expect(resets).toBe(1);
  });

  it("says the server is off when nothing is listening", async () => {
    process.env.LOCAL_AI_URL = "http://127.0.0.1:9/v1";
    const err = await new LocalProvider().generate({ ...req(), onText: () => {} }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toBe("LM Studio server is off - open LM Studio and press Start Server.");
  });

  it("says when no model is loaded", async () => {
    models = [];
    const err = await new LocalProvider().generate({ ...req(), onText: () => {} }).catch((e) => e);
    expect(err.message).toMatch(/No model is loaded in LM Studio/);
  });

  it("stops when aborted", async () => {
    chunks = ["first", "never"];
    hold = true;
    const controller = new AbortController();
    const err = await new LocalProvider()
      .generate({ ...req(controller.signal), onText: () => controller.abort() })
      .catch((e) => e);
    expect(err).toMatchObject({ kind: "aborted" });
  });
});

describe("buildCompactSystemPrompt", () => {
  it("is short and keeps the character's identity and rules", () => {
    for (const seed of SEED_CHARACTERS) {
      const c = { ...seed, creatorId: null, creatorName: null, chatCount: 0, updatedAt: seed.createdAt };
      const prompt = buildCompactSystemPrompt(c, "Jaime");
      expect(prompt.length).toBeLessThan(1900);
      expect(prompt).toContain(`You are ${c.name}, talking with Jaime.`);
      expect(prompt).toContain(`Always stay in character as ${c.name}`);
    }
  });
});

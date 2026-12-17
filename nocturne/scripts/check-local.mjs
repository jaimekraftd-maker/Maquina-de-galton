// Checks the local AI server (LM Studio) the way Nocturne uses it: reads the loaded
// model from /v1/models and sends one short message. Run: npm run check:local
import { readFileSync } from "node:fs";

// Use LOCAL_AI_URL / LOCAL_MODEL from .env.local when present.
const env = {};
try {
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  // no .env.local: defaults
}
const base = (process.env.LOCAL_AI_URL || env.LOCAL_AI_URL || "http://localhost:1234/v1")
  .replace(/\/+$/, "")
  .replace(/\/chat\/completions$/, "");

console.log(`Checking ${base} ...`);
let models;
try {
  const res = await fetch(`${base}/models`);
  models = (await res.json()).data?.map((m) => m.id) ?? [];
} catch {
  console.error("✗ LM Studio server is off - open LM Studio and press Start Server.");
  process.exit(1);
}
console.log(`Models reported: ${models.length ? models.join(", ") : "(none)"}`);
const model = process.env.LOCAL_MODEL || env.LOCAL_MODEL || models.find((m) => !/embed/i.test(m));
if (!model) {
  console.error("✗ No model is loaded in LM Studio - load a model and try again.");
  process.exit(1);
}
console.log(`Using model: ${model}\nSending one message (a small GPU can take a while) ...`);

const started = Date.now();
const res = await fetch(`${base}/chat/completions`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model,
    messages: [
      { role: "system", content: "You are Mira, a cheerful barista on a space station. Reply in one or two short sentences." },
      { role: "user", content: "Hi Mira! What's the special today?" },
    ],
    max_tokens: 200,
    temperature: 0.8,
    stream: true,
  }),
});
if (!res.ok) {
  const body = await res.json().catch(() => null);
  console.error(`✗ LM Studio answered with an error: ${body?.error?.message ?? body?.error ?? res.status}`);
  process.exit(1);
}
// Streamed reply, read the same way Nocturne reads it.
let raw = "";
let first = 0;
const decoder = new TextDecoder();
let buffer = "";
for await (const chunk of res.body) {
  buffer += decoder.decode(chunk, { stream: true });
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line.startsWith("data:") || line === "data: [DONE]") continue;
    const text = JSON.parse(line.slice(5)).choices?.[0]?.delta?.content;
    if (text) {
      first ||= Date.now();
      raw += text;
    }
  }
}
const reply = raw.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^[\s\S]*?<\/think>/, "").trim();
const secs = (t) => ((t - started) / 1000).toFixed(1);
console.log(`\n✓ First words after ${first ? secs(first) : "?"}s, full reply after ${secs(Date.now())}s:\n${reply || "(empty: the model only produced reasoning)"}`);
if (raw.includes("think>")) console.log("\n(The model wrote <think> reasoning; Nocturne hides it.)");

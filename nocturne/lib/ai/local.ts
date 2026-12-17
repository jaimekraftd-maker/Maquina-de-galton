import "server-only";
import { config } from "@/lib/config";
import { ThinkStripper } from "./think";
import {
  ProviderError,
  type ChatProvider,
  type GenerateRequest,
  type GenerateResult,
  type ProviderProfile,
} from "./types";

const SERVER_OFF = "LM Studio server is off - open LM Studio and press Start Server.";
const NO_MODEL = "No model is loaded in LM Studio - load a model in LM Studio and try again.";

/**
 * A model running on this computer behind an OpenAI-compatible server — LM Studio
 * by default (http://localhost:1234/v1). No API key, nothing leaves the computer.
 *
 * Plain chat only: requests never include tools or functions, so the model cannot
 * run commands or touch files.
 */
export class LocalProvider implements ChatProvider {
  readonly id = "local";
  readonly profile: ProviderProfile;
  private resolved: { id: string; at: number } | null = null;

  constructor() {
    this.profile = {
      compact: true,
      maxHistoryMessages: config.local.maxHistoryMessages,
      historyTokens: config.local.historyTokens,
      recallTokens: 300,
      memoryChars: 800,
    };
  }

  get model() {
    return this.resolved?.id ?? (config.local.model || "local-model");
  }

  configurationProblem(): string | null {
    // Whether LM Studio is running is checked per request, with a friendly error.
    return null;
  }

  /** The model to use: LOCAL_MODEL if set, otherwise what LM Studio reports as loaded. */
  async resolveModel(signal: AbortSignal): Promise<string> {
    if (config.local.model) return config.local.model;
    if (this.resolved && Date.now() - this.resolved.at < 30_000) return this.resolved.id;

    const res = await this.request("/models", { method: "GET", signal });
    const body = (await res.json().catch(() => null)) as { data?: { id?: string }[] } | null;
    const ids = (body?.data ?? []).map((m) => m.id).filter((id): id is string => !!id);
    // Skip embedding models, which can't chat.
    const id = ids.find((m) => !/embed/i.test(m));
    if (!id) throw new ProviderError("not_configured", NO_MODEL, true);
    this.resolved = { id, at: Date.now() };
    return id;
  }

  async generate({ system, messages, signal, onText, onReset }: GenerateRequest): Promise<GenerateResult> {
    const timeout = AbortSignal.timeout(config.local.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    try {
      const model = await this.resolveModel(combined);
      const res = await this.request("/chat/completions", {
        method: "POST",
        signal: combined,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: system }, ...messages],
          max_tokens: config.local.maxTokens,
          temperature: config.local.temperature,
          stream: true,
        }),
      });

      let finish: string | null = null;
      let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
      const stripper = new ThinkStripper(onText, () => onReset?.());

      for await (const data of sseData(res)) {
        if (data === "[DONE]") break;
        let chunk: {
          choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
          usage?: typeof usage;
          error?: { message?: string };
        };
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        if (chunk.error) throw new ProviderError("unknown", lmStudioSays(chunk.error.message), true);
        const choice = chunk.choices?.[0];
        // Only `content` is the reply; `reasoning_content` (if LM Studio separates it) is ignored.
        const text = choice?.delta?.content;
        if (text) stripper.push(text);
        if (choice?.finish_reason) finish = choice.finish_reason;
        if (chunk.usage) usage = chunk.usage;
      }
      stripper.flush();

      if (!stripper.visible.trim() && finish === "length") {
        throw new ProviderError(
          "unknown",
          "The local model spent its whole reply length thinking. Try again, or turn off thinking for this model in LM Studio.",
          true,
        );
      }
      return {
        model,
        stopReason: finish === "length" ? "max_tokens" : finish === "stop" ? "end_turn" : finish,
        inputTokens: usage?.prompt_tokens,
        outputTokens: usage?.completion_tokens,
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (signal.aborted) throw new ProviderError("aborted", "Generation stopped.", false);
      if (timeout.aborted) {
        throw new ProviderError(
          "timeout",
          "The local model took too long to answer. Try again, or lower LOCAL_MAX_TOKENS in .env.local.",
          true,
        );
      }
      console.error("[ai] local model error:", err);
      throw new ProviderError("network", SERVER_OFF, true);
    }
  }

  private async request(path: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${config.local.baseUrl}${path}`, { ...init, cache: "no-store" });
    } catch (err) {
      if (init.signal.aborted) throw err;
      // Connection refused / host not found: the server isn't running.
      throw new ProviderError("network", SERVER_OFF, true);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
      const message = typeof body?.error === "string" ? body.error : body?.error?.message;
      if (res.status === 404 && path === "/models") throw new ProviderError("network", SERVER_OFF, true);
      if (/no models? (are )?loaded|model.*not (found|loaded)/i.test(message ?? "")) {
        this.resolved = null;
        throw new ProviderError("not_configured", NO_MODEL, true);
      }
      throw new ProviderError(res.status >= 500 ? "overloaded" : "bad_request", lmStudioSays(message), true);
    }
    return res;
  }
}

function lmStudioSays(message: string | undefined) {
  const text = (message ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return text ? `LM Studio couldn't answer: ${text}` : "LM Studio couldn't answer. Check the LM Studio window for details.";
}

/** Yields the `data:` payloads of a server-sent-events response. */
async function* sseData(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  const rest = buffer.trim();
  if (rest.startsWith("data:")) yield rest.slice(5).trim();
}

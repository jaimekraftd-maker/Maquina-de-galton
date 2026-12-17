export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateRequest {
  /** "chat" (default) is an in-character reply; "summary" is a plain task such as writing the chat memory. */
  purpose?: "chat" | "summary";
  system: string;
  messages: ChatTurn[];
  signal: AbortSignal;
  /** Called with each streamed text fragment, in order. */
  onText: (delta: string) => void;
  /** Discard everything streamed so far (e.g. it turned out to be hidden reasoning). */
  onReset?: () => void;
}

export interface GenerateResult {
  model: string;
  stopReason: string | null;
  inputTokens?: number;
  outputTokens?: number;
  /** The provider declined to answer (safety refusal). */
  refused?: boolean;
}

export type ProviderErrorKind =
  | "not_configured"
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "timeout"
  | "network"
  | "bad_request"
  | "aborted"
  | "unknown";

/** Normalized provider failure. `message` is safe to show to end users. */
export class ProviderError extends Error {
  constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * How much context a provider can handle. Small local models get a short system
 * prompt, only the last few messages, and no AI-written memory summaries.
 */
export interface ProviderProfile {
  compact: boolean;
  /** Most recent messages sent verbatim. */
  maxHistoryMessages: number;
  /** Token budget for those messages. */
  historyTokens: number;
  /** Token budget for older messages quoted because they relate to the latest one. */
  recallTokens: number;
  /** Longest memory summary (characters) passed along, if the chat has one. */
  memoryChars: number;
}

/**
 * A conversational model backend. Implementations live next to this file and
 * are selected by the AI_PROVIDER environment variable in ./index.ts.
 */
export interface ChatProvider {
  readonly id: string;
  readonly model: string;
  /** Set by providers that need a compact context (small local models). */
  readonly profile?: ProviderProfile;
  /** Human-readable reason when the provider cannot be used, or null if ready. */
  configurationProblem(): string | null;
  /** Streams a reply. Must reject with ProviderError("aborted") when `signal` fires. */
  generate(req: GenerateRequest): Promise<GenerateResult>;
}

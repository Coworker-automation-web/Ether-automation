/** What the rest of the app knows about an AI vendor. Prompts, keys and document text never appear in errors. */
export interface AiRequest {
  system: string;
  user: string;
  /** Earlier turns of a chat, oldest first. Empty for one-shot generations. */
  history?: ReadonlyArray<{ role: "user" | "model"; text: string }>;
  model: string;
  maxOutputTokens: number;
  temperature: number;
  /** Ground the answer with web search (only when the provider supports it). */
  web: boolean;
  signal: AbortSignal;
}

export type AiEvent = { type: "text"; text: string } | { type: "usage"; tokensIn: number; tokensOut: number };

export type AiFailureKind =
  | "invalid_key" // the key was rejected
  | "rate_limited" // the provider's quota for this key is spent
  | "region" // the provider refuses this region or use
  | "blocked" // the provider's safety filter declined the request
  | "unavailable"; // network, 5xx or a malformed reply

export class AiProviderError extends Error {
  constructor(readonly kind: AiFailureKind) {
    super(kind);
    this.name = "AiProviderError";
  }
}

export interface AiProvider {
  readonly id: "gemini";
  readonly supportsWeb: boolean;
  /** Text and usage events, ending when the provider is done. Throws AiProviderError. */
  stream(req: AiRequest): AsyncIterable<AiEvent>;
  /** True when the provider accepts the key, false when it rejects it; throws AiProviderError otherwise. */
  testKey(signal: AbortSignal): Promise<boolean>;
}

/** Built per request with the resolved key, so a key is never held longer than the request. */
export type AiProviderFactory = (apiKey: string) => AiProvider;

/** Collects a whole answer (summaries). */
export async function completeText(provider: AiProvider, req: AiRequest): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  let text = "";
  let tokensIn = 0;
  let tokensOut = 0;
  for await (const ev of provider.stream(req)) {
    if (ev.type === "text") text += ev.text;
    else {
      tokensIn = ev.tokensIn;
      tokensOut = ev.tokensOut;
    }
  }
  return { text, tokensIn, tokensOut };
}

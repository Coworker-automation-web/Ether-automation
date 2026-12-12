import { AiProviderError, type AiEvent, type AiProvider, type AiRequest } from "./provider";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
const MAX_LINE_CHARS = 1_000_000;

interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> }; finishReason?: unknown }>;
  promptFeedback?: { blockReason?: unknown };
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
}

/** Status and (never surfaced) body text decide the failure kind. */
async function failureFrom(res: Response): Promise<AiProviderError> {
  let body = "";
  try {
    body = (await res.text()).slice(0, 2000).toLowerCase();
  } catch {
    /* ignore */
  }
  if (body.includes("location is not supported") || body.includes("not available in your country")) return new AiProviderError("region");
  if (res.status === 401 || body.includes("api key not valid") || body.includes("api_key_invalid") || res.status === 403) return new AiProviderError("invalid_key");
  if (res.status === 429) return new AiProviderError("rate_limited");
  return new AiProviderError("unavailable");
}

/** Gemini over its REST/SSE API. The key travels in a header, never in the URL, so it cannot reach a log. */
export function createGeminiProvider(apiKey: string, fetchImpl: typeof fetch = fetch): AiProvider {
  return {
    id: "gemini",
    supportsWeb: true,

    async *stream(req: AiRequest): AsyncGenerator<AiEvent> {
      let res: Response;
      try {
        res = await fetchImpl(`${BASE}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          signal: req.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [
              ...(req.history ?? []).map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
              { role: "user", parts: [{ text: req.user }] },
            ],
            generationConfig: { maxOutputTokens: req.maxOutputTokens, temperature: req.temperature },
            ...(req.web ? { tools: [{ google_search: {} }] } : {}),
          }),
        });
      } catch {
        throw new AiProviderError("unavailable");
      }
      if (!res.ok) throw await failureFrom(res);
      if (!res.body) throw new AiProviderError("unavailable");

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let tokensIn = 0;
      let tokensOut = 0;
      try {
        for (;;) {
          let chunk: ReadableStreamReadResult<string>;
          try {
            chunk = await reader.read();
          } catch {
            throw new AiProviderError("unavailable");
          }
          if (chunk.done) break;
          buffer += chunk.value;
          if (buffer.length > MAX_LINE_CHARS) throw new AiProviderError("unavailable");
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).replace(/\r$/, "");
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            let data: GeminiChunk;
            try {
              data = JSON.parse(line.slice(5).trim()) as GeminiChunk;
            } catch {
              continue;
            }
            if (data.promptFeedback?.blockReason) throw new AiProviderError("blocked");
            const cand = data.candidates?.[0];
            for (const part of cand?.content?.parts ?? []) {
              if (typeof part.text === "string" && part.text.length > 0) yield { type: "text", text: part.text };
            }
            if (cand?.finishReason === "SAFETY" || cand?.finishReason === "PROHIBITED_CONTENT") throw new AiProviderError("blocked");
            const u = data.usageMetadata;
            if (u) {
              if (typeof u.promptTokenCount === "number") tokensIn = u.promptTokenCount;
              if (typeof u.candidatesTokenCount === "number") tokensOut = u.candidatesTokenCount;
            }
          }
        }
      } finally {
        reader.cancel().catch(() => undefined);
      }
      yield { type: "usage", tokensIn, tokensOut };
    },

    async testKey(signal: AbortSignal): Promise<boolean> {
      let res: Response;
      try {
        res = await fetchImpl(`${BASE}/models?pageSize=1`, { headers: { "x-goog-api-key": apiKey }, signal });
      } catch {
        throw new AiProviderError("unavailable");
      }
      if (res.ok) return true;
      const failure = await failureFrom(res);
      if (failure.kind === "invalid_key") return false;
      throw failure;
    },
  };
}

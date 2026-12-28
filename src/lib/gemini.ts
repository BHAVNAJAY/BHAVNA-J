/**
 * Thin wrapper around the official Google Gen AI SDK (@google/genai). Server-side only.
 * The API key is read from GEMINI_API_KEY and never leaves the server.
 */
import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";
import type { ChatTurn } from "./chatValidation";

/**
 * Model id checked against https://ai.google.dev/gemini-api/docs/models — "gemini-3.5-flash-lite" is the
 * stable, fastest, most cost-effective current model. Override with GEMINI_MODEL (e.g. "gemini-3.8-flash"
 * for stronger answers) without touching code.
 */
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const MAX_OUTPUT_TOKENS = 2048; // headroom: thinking models count reasoning tokens against this
/** Used when the main model is overloaded, out of quota or not answering. */
const FALLBACK_MODEL = "gemini-3.1-flash-lite";
/** Per attempt. Three attempts plus the question embedding must fit in the route's 60 s maxDuration. */
const ATTEMPT_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 500;

export class ChatError extends Error {
  constructor(
    public status: 429 | 500 | 502 | 503 | 504,
    public publicMessage: string
  ) {
    super(publicMessage);
  }
}

let client: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new ChatError(503, "The assistant isn't configured yet. Please try again later.");
  return (client ??= new GoogleGenAI({ apiKey }));
}

export async function generateAnswer(opts: { system: string; history: ChatTurn[]; message: string }): Promise<string> {
  const ai = getClient();
  const contents = [
    ...opts.history.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.text }] })),
    { role: "user", parts: [{ text: opts.message }] },
  ];

  // Gemini regularly has short "high demand" (503) spikes and stalled requests, so one failure is not final.
  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const attempts = [model, FALLBACK_MODEL, model];
  let failure = new ChatError(502, "The assistant ran into a problem. Please try again.");

  for (const [i, attemptModel] of attempts.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    const signal = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    try {
      const response = await ai.models.generateContent({
        model: attemptModel,
        contents,
        config: {
          systemInstruction: opts.system,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          // Short factual Q&A over a small knowledge base does not need long reasoning; LOW keeps replies fast.
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          abortSignal: signal,
        },
      });
      const text = response.text?.trim();
      if (text) return text;
      failure = new ChatError(502, "I couldn't put an answer together for that. Could you rephrase the question?");
    } catch (err) {
      failure = toChatError(err, signal.aborted);
      console.warn(`[chat] attempt ${i + 1} (${attemptModel}) failed: ${err instanceof ApiError ? err.status : signal.aborted ? "timeout" : "network"}`);
      if (failure.status === 503) break; // configuration problem: retrying cannot help
    }
  }
  throw failure;
}

function toChatError(err: unknown, timedOut: boolean): ChatError {
  if (err instanceof ApiError) {
    if (err.status === 429) return new ChatError(429, "The assistant is busy right now. Please try again in a minute.");
    if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404) {
      // bad key, wrong model id, blocked key… a configuration problem, not the visitor's fault
      return new ChatError(503, "The assistant is temporarily unavailable.");
    }
  } else if (timedOut) {
    return new ChatError(504, "That took too long. Please try again.");
  }
  return new ChatError(502, "The assistant ran into a problem. Please try again.");
}

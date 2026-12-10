import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyDictionaryAliases, recognitionKeywords } from "./dictionary.js";
import { removeFillerWords } from "./filler-words.js";
import {
  isPlausibleApiKey,
  OPENAI_API_HOST,
  OpenAITranscriptionError,
  transcribeWithOpenAI,
} from "./openai-transcription.js";
import type { TranscribeSettings } from "./settings.js";

type ModelRegistry = ExtensionContext["modelRegistry"];

export type Transcriber = (
  pcm: Float32Array,
  settings: TranscribeSettings,
  signal: AbortSignal,
) => Promise<string>;

export type ApiKeyResolution =
  | { ok: true; apiKey: string; source: "pi" | "env" }
  | { ok: false; error: OpenAITranscriptionError };

/**
 * Pi's OpenAI credential (auth.json, a key command, or the environment), then
 * OPENAI_API_KEY. A ChatGPT sign-in is OAuth and cannot call the audio API.
 */
export async function resolveOpenAIApiKey(
  registry: Pick<ModelRegistry, "getApiKeyForProvider" | "isUsingOAuth"> &
    Partial<Pick<ModelRegistry, "getAll">>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ApiKeyResolution> {
  let oauth = false;
  try {
    oauth = registry.isUsingOAuth({ provider: "openai" } as Parameters<ModelRegistry["isUsingOAuth"]>[0]);
  } catch { /* Older Pi versions: treat the credential as an API key. */ }
  // A key for an overridden `openai` endpoint (a proxy or gateway), or one whose
  // endpoint can't be confirmed, must not be sent to OpenAI.
  const customEndpoint = !oauth && usesCustomOpenAIEndpoint(registry);
  if (!oauth && !customEndpoint) {
    let key: string | undefined;
    try {
      key = (await registry.getApiKeyForProvider("openai"))?.trim();
    } catch { /* Fall back to the environment. */ }
    if (isPlausibleApiKey(key)) return { ok: true, apiKey: key, source: "pi" };
  }
  const envKey = env.OPENAI_API_KEY?.trim();
  if (isPlausibleApiKey(envKey)) return { ok: true, apiKey: envKey, source: "env" };
  return {
    ok: false,
    error: new OpenAITranscriptionError(
      oauth ? "oauth-only" : customEndpoint ? "custom-endpoint" : "missing-key",
    ),
  };
}

/** Fails closed: an endpoint Pi can't confirm counts as custom. */
function usesCustomOpenAIEndpoint(registry: Partial<Pick<ModelRegistry, "getAll">>): boolean {
  let models: ReturnType<ModelRegistry["getAll"]>;
  try {
    models = (registry.getAll?.() ?? []).filter((model) => model.provider === "openai");
  } catch {
    return true;
  }
  return models.length === 0 || models.some((model) => {
    try {
      return new URL(model.baseUrl).host !== OPENAI_API_HOST;
    } catch {
      return true;
    }
  });
}

/** Dictionary aliases first, then filler words, as t3code does. */
export function cleanTranscript(text: string, settings: TranscribeSettings): string {
  const corrected = applyDictionaryAliases(text, settings.dictionary);
  return (settings.removeFillerWords
    ? removeFillerWords(corrected, settings.transcriptionLanguage)
    : corrected
  ).trim();
}

export function createOpenAITranscriber(
  resolveKey: () => Promise<ApiKeyResolution>,
  options: { fetch?: typeof fetch } = {},
): Transcriber {
  return async (pcm, settings, signal) => {
    signal.throwIfAborted();
    // Resolved per take so a rotated or removed key is never reused.
    const key = await resolveKey();
    signal.throwIfAborted();
    if (!key.ok) throw key.error;
    const text = await transcribeWithOpenAI({
      apiKey: key.apiKey,
      pcm,
      language: settings.transcriptionLanguage,
      keywords: recognitionKeywords(settings.dictionary),
      signal,
      fetch: options.fetch,
    });
    return cleanTranscript(text, settings);
  };
}

export function createContextTranscriber(ctx: ExtensionContext): Transcriber {
  return createOpenAITranscriber(() => resolveOpenAIApiKey(ctx.modelRegistry));
}

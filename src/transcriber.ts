import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyDictionaryAliases, recognitionKeywords } from "./dictionary.js";
import { removeFillerWords } from "./filler-words.js";
import {
  CODEX_BASE_URL,
  isPlausibleApiKey,
  OPENAI_API_HOST,
  OpenAITranscriptionError,
  transcribeWithOpenAI,
} from "./openai-transcription.js";
import type { TranscribeSettings, TranscriptionProvider } from "./settings.js";

type ModelRegistry = ExtensionContext["modelRegistry"];
type AuthRegistry = Pick<ModelRegistry, "getApiKeyForProvider" | "isUsingOAuth"> &
  Partial<Pick<ModelRegistry, "getAll">>;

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
  registry: AuthRegistry,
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

export type TranscriptionAuth = ApiKeyResolution
  | { ok: true; source: "codex"; codex: { token: string; accountId: string } };

/** Pi handles auth.json, including refreshing expired OAuth credentials. */
export async function resolveTranscriptionAuth(
  registry: AuthRegistry,
  provider: TranscriptionProvider,
): Promise<TranscriptionAuth> {
  if (provider === "openai") return resolveOpenAIApiKey(registry);
  const missing = { ok: false, error: new OpenAITranscriptionError("missing-codex") } as const;
  try {
    const models = registry.getAll?.().filter((model) => model.provider === "openai-codex");
    if (!models?.[0] || models.some((model) => model.baseUrl.replace(/\/+$/, "") !== CODEX_BASE_URL)) {
      return { ok: false, error: new OpenAITranscriptionError("custom-codex-endpoint") };
    }
    if (!registry.isUsingOAuth(models[0])) return missing;
    const token = await registry.getApiKeyForProvider("openai-codex");
    if (!token || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return missing;
    // Pi's Codex provider reads the workspace from this access-token claim.
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"));
    const accountId = payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
    if (typeof accountId !== "string" || !/^[\w-]+$/.test(accountId)) return missing;
    return { ok: true, source: "codex", codex: { token, accountId } };
  } catch {
    // Never surface auth exceptions or token contents.
    return missing;
  }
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
  resolveAuth: (provider: TranscriptionProvider) => Promise<TranscriptionAuth>,
  options: { fetch?: typeof fetch } = {},
): Transcriber {
  return async (pcm, settings, signal) => {
    signal.throwIfAborted();
    // Resolved per take so a rotated or removed key is never reused.
    const auth = await resolveAuth(settings.transcriptionProvider);
    signal.throwIfAborted();
    if (!auth.ok) throw auth.error;
    const text = await transcribeWithOpenAI({
      ...(auth.source === "codex" ? { codex: auth.codex } : {
        apiKey: auth.apiKey,
        language: settings.transcriptionLanguage,
        keywords: recognitionKeywords(settings.dictionary),
      }),
      pcm,
      signal,
      fetch: options.fetch,
    });
    return cleanTranscript(text, settings);
  };
}

export function createContextTranscriber(ctx: ExtensionContext): Transcriber {
  return createOpenAITranscriber((provider) => resolveTranscriptionAuth(ctx.modelRegistry, provider));
}

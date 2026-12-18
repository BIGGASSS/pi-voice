import { CAPTURE_SAMPLE_RATE } from "./audio-constants.js";

/**
 * OpenAI speech-to-text, modelled on t3code's CloudSpeech service: the whole
 * recording is uploaded once as 16 kHz mono WAV after recording stops.
 */
export const OPENAI_API_HOST = "api.openai.com";
export const OPENAI_TRANSCRIPTION_URL = `https://${OPENAI_API_HOST}/v1/audio/transcriptions`;
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api";
export const OPENAI_TRANSCRIPTION_MODEL = "gpt-transcribe";
/** OpenAI rejects uploads above 25 MB, about 13 minutes of 16-bit 16 kHz audio. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** OpenAI rejects audio shorter than 0.1 s; such takes contain no speech anyway. */
export const MIN_SPEECH_SAMPLES = CAPTURE_SAMPLE_RATE / 10;
export const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const WAV_HEADER_BYTES = 44;

export type OpenAITranscriptionErrorReason =
  | "missing-codex"
  | "custom-codex-endpoint"
  | "rejected-codex"
  | "missing-key"
  | "oauth-only"
  | "custom-endpoint"
  | "rejected-key"
  | "rate-limit"
  | "too-long"
  | "unavailable";

const KEY_HELP = "Run /login to add an OpenAI API key, or restart Pi with OPENAI_API_KEY set.";

function reasonMessage(reason: OpenAITranscriptionErrorReason, detail?: string): string {
  switch (reason) {
    case "missing-codex":
      return "No usable OpenAI Codex sign-in. Run /login openai-codex in Pi to sign in with ChatGPT.";
    case "custom-codex-endpoint":
      return "Pi Voice requires the official OpenAI Codex endpoint. Check Pi's openai-codex provider.";
    case "rejected-codex":
      return "ChatGPT rejected the Codex sign-in. Run /login openai-codex in Pi and check your plan's access.";
    case "missing-key":
      return `No OpenAI API key is configured. ${KEY_HELP}`;
    case "oauth-only":
      return `Pi is signed in to OpenAI with a ChatGPT subscription, which can't be used as an API key. Choose OpenAI Codex in /voice-settings or set OPENAI_API_KEY.`;
    case "custom-endpoint":
      return "Pi's OpenAI provider uses a custom or unconfirmed endpoint, so its key isn't sent to OpenAI. Restart Pi with OPENAI_API_KEY set to an OpenAI API key.";
    case "rejected-key":
      return "OpenAI rejected the API key. Check its permissions and billing.";
    case "rate-limit":
      return "OpenAI reached a usage limit. Check the account's quota or try again later.";
    case "too-long":
      return "The recording is too long for OpenAI (25 MB, about 13 minutes). Record a shorter take.";
    case "unavailable":
      return `OpenAI couldn't transcribe this recording${detail ? `: ${detail}` : ". Try again later."}`;
  }
}

export class OpenAITranscriptionError extends Error {
  override readonly name = "OpenAITranscriptionError";
  readonly status: number | undefined;

  constructor(
    readonly reason: OpenAITranscriptionErrorReason,
    options: { detail?: string; status?: number; cause?: unknown } = {},
  ) {
    super(reasonMessage(reason, options.detail), { cause: options.cause });
    this.status = options.status;
  }
}

/** 16-bit PCM WAV; samples are clamped so clipped input cannot wrap around. */
export function encodeWav(samples: Float32Array, sampleRate = CAPTURE_SAMPLE_RATE): ArrayBuffer {
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) => {
    for (let index = 0; index < 4; index += 1) view.setUint8(at + index, value.charCodeAt(index));
  };
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - WAV_HEADER_BYTES, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(
      WAV_HEADER_BYTES + index * 2,
      Math.round(sample * (sample < 0 ? 32768 : 32767)),
      true,
    );
  }
  return buffer;
}

/** Reject values that are obviously not API keys (URLs, whitespace, control characters). */
export function isPlausibleApiKey(value: string | undefined): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    /^(?![a-z][a-z\d+.-]*:\/\/)[!-~]+$/i.test(value)
  );
}

export type OpenAITranscriptionRequest = {
  pcm: Float32Array;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  timeoutMs?: number;
} & (
  | { apiKey: string; language: string; keywords?: readonly string[] }
  | { codex: { token: string; accountId: string } }
);

function errorReason(status: number, codex: boolean): OpenAITranscriptionErrorReason {
  if (status === 429) return "rate-limit";
  if (status === 401 || status === 402 || status === 403) return codex ? "rejected-codex" : "rejected-key";
  if (status === 413) return "too-long";
  return "unavailable";
}

/** OpenAI's `{ error: { message } }`, bounded; never read for auth failures. */
async function errorDetail(response: Response): Promise<string> {
  try {
    const body: unknown = JSON.parse(await response.text());
    const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
    if (typeof message === "string" && message.trim()) {
      const oneLine = message.replace(/\s+/g, " ").trim();
      return `${oneLine.length > 200 ? `${oneLine.slice(0, 199)}…` : oneLine} (HTTP ${response.status})`;
    }
  } catch { /* Fall back to the status alone. */ }
  return `HTTP ${response.status}`;
}

export async function transcribeWithOpenAI(request: OpenAITranscriptionRequest): Promise<string> {
  const { signal } = request;
  signal?.throwIfAborted();
  if ("apiKey" in request && !isPlausibleApiKey(request.apiKey)) {
    throw new OpenAITranscriptionError("missing-key");
  }
  if (request.pcm.length < MIN_SPEECH_SAMPLES) return "";
  if (WAV_HEADER_BYTES + request.pcm.length * 2 > MAX_UPLOAD_BYTES) {
    throw new OpenAITranscriptionError("too-long");
  }

  const form = new FormData();
  const file = new Blob([encodeWav(request.pcm)], { type: "audio/wav" });
  let url: string;
  let headers: Record<string, string>;
  if ("codex" in request) {
    // openai/codex, codex-rs/backend-client/src/client.rs::transcribe_audio:
    // ChatGPT accepts a single file part, not model, language or keyword fields.
    url = `${CODEX_BASE_URL}/transcribe`;
    headers = {
      authorization: `Bearer ${request.codex.token}`,
      "ChatGPT-Account-Id": request.codex.accountId,
      "User-Agent": "pi-voice",
    };
    form.set("file", file, "audio.wav");
  } else {
    url = OPENAI_TRANSCRIPTION_URL;
    headers = { authorization: `Bearer ${request.apiKey}` };
    form.set("model", OPENAI_TRANSCRIPTION_MODEL);
    if (request.language !== "auto") form.set("languages[]", request.language);
    for (const keyword of request.keywords ?? []) form.append("keywords[]", keyword);
    form.set("file", file, "dictation.wav");
  }

  const timeout = AbortSignal.timeout(request.timeoutMs ?? TRANSCRIPTION_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await (request.fetch ?? fetch)(url, {
      method: "POST",
      headers,
      body: form,
      // Never follow a redirect with the key attached.
      redirect: "error",
      signal: requestSignal,
    });
  } catch (cause) {
    signal?.throwIfAborted();
    const detail = timeout.aborted ? "the request timed out" : undefined;
    throw new OpenAITranscriptionError("unavailable", { detail, cause });
  }

  if (!response.ok) {
    const reason = errorReason(response.status, "codex" in request);
    // As in Codex, don't surface backend error bodies that may contain speech.
    let detail: string | undefined;
    if (reason === "unavailable" && "apiKey" in request) {
      detail = await errorDetail(response);
    } else {
      await response.body?.cancel().catch(() => undefined);
      detail = `HTTP ${response.status}`;
    }
    signal?.throwIfAborted();
    throw new OpenAITranscriptionError(reason, { detail, status: response.status });
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    signal?.throwIfAborted();
    throw new OpenAITranscriptionError("unavailable", { detail: "invalid response", cause });
  }
  signal?.throwIfAborted();
  const text = (body as { text?: unknown } | null)?.text;
  if (typeof text !== "string") {
    throw new OpenAITranscriptionError("unavailable", { detail: "invalid response" });
  }
  return text;
}

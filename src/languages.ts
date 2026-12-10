/**
 * Explicit language hints OpenAI's transcription API accepts. Speech in other
 * languages still transcribes with automatic detection.
 */
export const OPENAI_TRANSCRIPTION_LANGUAGES: readonly string[] =
  "ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh".split(
    " ",
  );

/** "auto" lets OpenAI detect the language; otherwise an ISO 639-1 code. */
export type TranscriptionLanguage = string;

/** A base code, without a region or script. */
export function canonicalLanguage(language: string): string {
  return language.trim().toLowerCase().split(/[-_]/, 1)[0] ?? "";
}

/** A supported hint for a stored or requested language; anything else detects automatically. */
export function normalizeTranscriptionLanguage(value: unknown): TranscriptionLanguage {
  if (typeof value !== "string") return "auto";
  const code = canonicalLanguage(value);
  return OPENAI_TRANSCRIPTION_LANGUAGES.includes(code) ? code : "auto";
}

let displayNames: Intl.DisplayNames | undefined;

export function displayLanguage(code: string): string {
  try {
    displayNames ??= new Intl.DisplayNames(["en"], { type: "language" });
    return displayNames.of(code) ?? code;
  } catch {
    return code;
  }
}

export function transcriptionLanguageSummary(language: TranscriptionLanguage): string {
  return language === "auto" ? "Detect automatically" : displayLanguage(language);
}

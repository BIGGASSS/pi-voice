// Ported from t3code's apps/server/src/speech/fillerWords.ts.
const UNIVERSAL_FILLER_WORDS = [
  "uh",
  "uhm",
  "umm",
  "uhh",
  "uhhh",
  "ehh",
  "ehm",
  "ahm",
  "hmm",
  "hm",
  "mmm",
  "хм",
  "ммм",
] as const;

// Words such as "um" are real words in other languages (Portuguese "um"), so
// they are removed only when the transcription language is known.
const LANGUAGE_FILLER_WORDS: Readonly<Record<string, readonly string[]>> = {
  en: ["um", "ah", "eh"],
  de: ["äh", "ähm"],
  fr: ["euh"],
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function removeFillerWords(text: string, language?: string): string {
  const baseLanguage = language?.split(/[-_]/, 1)[0]?.toLowerCase();
  const words = [
    ...UNIVERSAL_FILLER_WORDS,
    ...(baseLanguage ? (LANGUAGE_FILLER_WORDS[baseLanguage] ?? []) : []),
  ];
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${words.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}_])([,.!?]?)`,
    "giu",
  );
  let lastEnd = -1;
  let lastStandalone = false;
  let lastKept = "";
  return text
    .replace(pattern, (match, punctuation: string, offset: number, source: string) => {
      // A filler that is its own sentence takes its punctuation with it;
      // mid-sentence it keeps punctuation that ends the retained speech.
      // Consecutive fillers count as one run.
      const gap = source.slice(lastEnd, offset);
      const standalone = lastEnd >= 0 && /^[^\S\r\n]*$/.test(gap)
        ? lastStandalone || lastKept !== ""
        : (() => {
            const before = source.slice(0, offset).replace(/[^\S\r\n]+$/, "");
            return before === "" || /[.!?\r\n]$/.test(before);
          })();
      const kept = standalone || punctuation === "," ? "" : punctuation;
      lastEnd = offset + match.length;
      lastStandalone = standalone;
      lastKept = kept;
      return kept;
    })
    .replace(/[^\S\r\n]{2,}/g, " ")
    .replace(/[^\S\r\n]*([\r\n])[^\S\r\n]*/g, "$1")
    // A removed word before sentence punctuation leaves a stray space or comma.
    .replace(/[^\S\r\n]+([.!?])/g, "$1")
    .replace(/,([.!?])/g, "$1")
    .trim();
}

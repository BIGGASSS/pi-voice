/**
 * Personal vocabulary, ported from t3code's speech dictionary. Every term is
 * sent to OpenAI as a recognition keyword; aliases are spellings that are
 * rewritten to their term after transcription.
 */
export type DictionaryEntry = { term: string; aliases: string[] };

export const MAX_DICTIONARY_ENTRIES = 100;
export const MAX_DICTIONARY_ALIASES = 8;
export const MAX_DICTIONARY_WORD_LENGTH = 50;

// These scripts are written without spaces, so a neighbor in one of them still ends a word.
const UNSPACED_SCRIPTS = "\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}";
const WORD_CHARACTER = `[[\\p{L}\\p{M}\\p{N}\\p{Pc}]--[${UNSPACED_SCRIPTS}]]`;

const normalizeWord = (word: string) => word.replace(/\s+/g, " ").trim();
const wordKey = (word: string) => normalizeWord(word).normalize("NFC").toLocaleLowerCase();
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Drop blank, overlong, and duplicate spellings; every spelling is unique across the dictionary. */
export function normalizeDictionary(entries: unknown): DictionaryEntry[] {
  if (!Array.isArray(entries)) return [];
  const seen = new Set<string>();
  const normalized: DictionaryEntry[] = [];
  for (const entry of entries) {
    if (normalized.length >= MAX_DICTIONARY_ENTRIES) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { term, aliases } = entry as { term?: unknown; aliases?: unknown };
    if (typeof term !== "string") continue;
    const preferred = normalizeWord(term);
    const key = wordKey(preferred);
    if (!preferred || preferred.length > MAX_DICTIONARY_WORD_LENGTH || seen.has(key)) continue;
    seen.add(key);
    const kept: string[] = [];
    for (const alias of Array.isArray(aliases) ? aliases : []) {
      if (typeof alias !== "string" || kept.length >= MAX_DICTIONARY_ALIASES) continue;
      const value = normalizeWord(alias);
      const aliasKey = wordKey(value);
      if (!value || value.length > MAX_DICTIONARY_WORD_LENGTH || seen.has(aliasKey)) continue;
      seen.add(aliasKey);
      kept.push(value);
    }
    normalized.push({ term: preferred, aliases: kept });
  }
  return normalized;
}

/** Terms OpenAI should listen for; its keyword list rejects markup and line breaks. */
export function recognitionKeywords(entries: readonly DictionaryEntry[]): string[] {
  return entries
    .map(({ term }) => term)
    .filter((term) => !/[<>\r\n]/.test(term))
    .slice(0, MAX_DICTIONARY_ENTRIES);
}

/** Rewrite whole-word aliases (and differently cased terms) to the preferred spelling. */
export function applyDictionaryAliases(text: string, entries: readonly DictionaryEntry[]): string {
  const spellings = entries
    .flatMap(({ term, aliases }) => [term, ...aliases].map((spelling) => ({ spelling, term })))
    .sort((left, right) => right.spelling.length - left.spelling.length);
  if (spellings.length === 0 || !text) return text;
  const lookup = new Map(spellings.map(({ spelling, term }) => [spelling.toLocaleLowerCase(), term]));
  const pattern = new RegExp(
    `(?<!${WORD_CHARACTER})(?:${spellings.map(({ spelling }) => escapePattern(spelling)).join("|")})(?!${WORD_CHARACTER})`,
    "giv",
  );
  return text.replace(pattern, (match) => lookup.get(match.toLocaleLowerCase()) ?? match);
}

export const DICTIONARY_EDITOR_HELP = `# One entry per line: the preferred spelling, optionally followed by a colon
# and comma-separated spellings to replace with it. Lines starting with # are ignored.
#
#   Kubernetes
#   Pi Voice: pie voice, pi voys
#
# Terms are sent to OpenAI as recognition hints. Up to ${MAX_DICTIONARY_ENTRIES} entries,
# ${MAX_DICTIONARY_ALIASES} replacements each, ${MAX_DICTIONARY_WORD_LENGTH} characters per spelling.
`;

export function formatDictionary(entries: readonly DictionaryEntry[]): string {
  const lines = entries.map(({ term, aliases }) =>
    aliases.length ? `${term}: ${aliases.join(", ")}` : term,
  );
  return `${DICTIONARY_EDITOR_HELP}\n${lines.join("\n")}${lines.length ? "\n" : ""}`;
}

/** Parse the editor format; `dropped` counts spellings normalization had to remove. */
export function parseDictionary(text: string): { entries: DictionaryEntry[]; dropped: number } {
  const raw: DictionaryEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf(":");
    const term = separator < 0 ? trimmed : trimmed.slice(0, separator);
    const aliases = separator < 0
      ? []
      : trimmed.slice(separator + 1).split(",").map(normalizeWord).filter(Boolean);
    raw.push({ term: normalizeWord(term), aliases });
  }
  const entries = normalizeDictionary(raw);
  const count = (list: readonly DictionaryEntry[]) =>
    list.reduce((total, entry) => total + 1 + entry.aliases.length, 0);
  return { entries, dropped: count(raw) - count(entries) };
}

export function dictionarySummary(entries: readonly DictionaryEntry[]): string {
  if (entries.length === 0) return "Empty";
  return entries.length === 1 ? "1 term" : `${entries.length} terms`;
}

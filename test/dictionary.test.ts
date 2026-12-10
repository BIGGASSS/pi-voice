import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyDictionaryAliases,
  DICTIONARY_EDITOR_HELP,
  dictionarySummary,
  formatDictionary,
  MAX_DICTIONARY_ALIASES,
  MAX_DICTIONARY_ENTRIES,
  MAX_DICTIONARY_WORD_LENGTH,
  normalizeDictionary,
  parseDictionary,
  recognitionKeywords,
} from "../src/dictionary.js";

test("normalization dedupes spellings case-insensitively across terms and aliases", () => {
  assert.deepEqual(normalizeDictionary([
    { term: "  Kubernetes ", aliases: ["kube", "KUBERNETES", "Kube", "  k8s  "] },
    { term: "kubernetes", aliases: ["other"] },
    { term: "KUBE", aliases: [] },
    { term: "Pi   Voice", aliases: ["K8S", "pie voice"] },
  ]), [
    { term: "Kubernetes", aliases: ["kube", "k8s"] },
    { term: "Pi Voice", aliases: ["pie voice"] },
  ]);
});

test("normalization drops malformed entries and enforces limits", () => {
  assert.deepEqual(normalizeDictionary(undefined), []);
  assert.deepEqual(normalizeDictionary({ term: "x" }), []);
  assert.deepEqual(normalizeDictionary([
    null, "word", 3, { aliases: ["no term"] }, { term: 5 }, { term: "   " },
    { term: "x".repeat(MAX_DICTIONARY_WORD_LENGTH + 1) },
    { term: "Kept", aliases: "not a list" },
    { term: "Aliases", aliases: [7, "", "y".repeat(MAX_DICTIONARY_WORD_LENGTH + 1), "ok"] },
  ]), [
    { term: "Kept", aliases: [] },
    { term: "Aliases", aliases: ["ok"] },
  ]);
  const long = "z".repeat(MAX_DICTIONARY_WORD_LENGTH);
  assert.deepEqual(normalizeDictionary([{ term: long }]), [{ term: long, aliases: [] }]);

  const many = Array.from({ length: MAX_DICTIONARY_ENTRIES + 5 }, (_, index) => ({ term: `term${index}` }));
  const normalized = normalizeDictionary(many);
  assert.equal(normalized.length, MAX_DICTIONARY_ENTRIES);
  assert.equal(normalized.at(-1)!.term, `term${MAX_DICTIONARY_ENTRIES - 1}`);

  const aliases = Array.from({ length: MAX_DICTIONARY_ALIASES + 3 }, (_, index) => `alias${index}`);
  assert.deepEqual(
    normalizeDictionary([{ term: "Term", aliases }])[0]!.aliases,
    aliases.slice(0, MAX_DICTIONARY_ALIASES),
  );
});

test("aliases replace whole words only, case-insensitively", () => {
  const entries = normalizeDictionary([
    { term: "Kubernetes", aliases: ["kube", "cube ernetes"] },
    { term: "TypeScript", aliases: [] },
  ]);
  assert.equal(
    applyDictionaryAliases("KUBE and Cube Ernetes, not kubectl or minikube; typescript!", entries),
    "Kubernetes and Kubernetes, not kubectl or minikube; TypeScript!",
  );
  assert.equal(applyDictionaryAliases("kube_config kube2 kubé", entries), "kube_config kube2 kubé");
  // Unspaced scripts still end a word.
  assert.equal(applyDictionaryAliases("用kube部署", entries), "用Kubernetes部署");
  assert.equal(applyDictionaryAliases("", entries), "");
  assert.equal(applyDictionaryAliases("kube", []), "kube");
});

test("longer spellings win over shorter overlapping ones", () => {
  const entries = normalizeDictionary([
    { term: "Pi", aliases: ["pie"] },
    { term: "Pi Voice", aliases: ["pie voice"] },
  ]);
  assert.equal(applyDictionaryAliases("pie voice uses pie and pi voice", entries), "Pi Voice uses Pi and Pi Voice");
});

test("special characters in spellings are matched literally", () => {
  const entries = normalizeDictionary([{ term: "C++", aliases: ["c plus plus"] }, { term: "Node.js", aliases: [] }]);
  assert.equal(applyDictionaryAliases("c plus plus and node.js, not nodexjs", entries), "C++ and Node.js, not nodexjs");
});

test("the editor format round-trips and reports dropped spellings", () => {
  const entries = [
    { term: "Kubernetes", aliases: [] },
    { term: "Pi Voice", aliases: ["pie voice", "pi voys"] },
  ];
  const formatted = formatDictionary(entries);
  assert.ok(formatted.startsWith(DICTIONARY_EDITOR_HELP));
  assert.match(formatted, /\nKubernetes\nPi Voice: pie voice, pi voys\n$/);
  assert.deepEqual(parseDictionary(formatted), { entries, dropped: 0 });
  assert.equal(formatDictionary([]), `${DICTIONARY_EDITOR_HELP}\n`);
  assert.deepEqual(parseDictionary(formatDictionary([])), { entries: [], dropped: 0 });

  assert.deepEqual(parseDictionary([
    "# comment: ignored",
    "",
    "  Kubernetes :  kube ,, k8s  ",
    "kubernetes",
    "Other: KUBE, other spelling",
    `${"x".repeat(MAX_DICTIONARY_WORD_LENGTH + 1)}: alias`,
  ].join("\r\n")), {
    entries: [
      { term: "Kubernetes", aliases: ["kube", "k8s"] },
      { term: "Other", aliases: ["other spelling"] },
    ],
    // The duplicate term, the duplicate alias, and the overlong term with its alias.
    dropped: 4,
  });
});

test("recognition keywords are the terms, skipping markup and line breaks", () => {
  assert.deepEqual(recognitionKeywords([
    { term: "Kubernetes", aliases: ["kube"] },
    { term: "<b>bold</b>", aliases: [] },
    { term: "a > b", aliases: [] },
    { term: "two\nlines", aliases: [] },
    { term: "carriage\rreturn", aliases: [] },
    { term: "Pi Voice", aliases: [] },
  ]), ["Kubernetes", "Pi Voice"]);
});

test("dictionary summaries count terms", () => {
  assert.equal(dictionarySummary([]), "Empty");
  assert.equal(dictionarySummary([{ term: "a", aliases: ["b"] }]), "1 term");
  assert.equal(dictionarySummary([{ term: "a", aliases: [] }, { term: "b", aliases: [] }]), "2 terms");
});

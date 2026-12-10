import { test } from "node:test";
import assert from "node:assert/strict";
import { transcriptionLanguageChoices } from "../src/language-picker.js";
import {
  canonicalLanguage,
  normalizeTranscriptionLanguage,
  OPENAI_TRANSCRIPTION_LANGUAGES,
  transcriptionLanguageSummary,
} from "../src/languages.js";

test("canonical languages drop case, whitespace, regions, and scripts", () => {
  assert.equal(canonicalLanguage(" TL-ph "), "tl");
  assert.equal(canonicalLanguage("zh_Hant"), "zh");
  assert.equal(canonicalLanguage("en-GB"), "en");
});

test("stored languages normalize to a supported hint or automatic detection", () => {
  assert.equal(normalizeTranscriptionLanguage("en-GB"), "en");
  assert.equal(normalizeTranscriptionLanguage(" PT-br "), "pt");
  assert.equal(normalizeTranscriptionLanguage("zh"), "zh");
  assert.equal(normalizeTranscriptionLanguage("auto"), "auto");
  // Languages OpenAI does not accept as a hint still transcribe with detection.
  assert.equal(normalizeTranscriptionLanguage("fil"), "auto");
  assert.equal(normalizeTranscriptionLanguage(""), "auto");
  assert.equal(normalizeTranscriptionLanguage(undefined), "auto");
  assert.equal(normalizeTranscriptionLanguage(42), "auto");
});

test("language summaries and picker choices put automatic detection first", () => {
  assert.equal(transcriptionLanguageSummary("auto"), "Detect automatically");
  assert.equal(transcriptionLanguageSummary("de"), "German");
  const choices = transcriptionLanguageChoices();
  assert.equal(choices[0]!.value, "auto");
  assert.deepEqual(
    choices.slice(1).map((choice) => choice.value).sort(),
    [...OPENAI_TRANSCRIPTION_LANGUAGES].sort(),
  );
  const labels = choices.slice(1).map((choice) => choice.label);
  assert.deepEqual(labels, [...labels].sort((left, right) => left.localeCompare(right)));
});

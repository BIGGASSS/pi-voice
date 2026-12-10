import assert from "node:assert/strict";
import { test } from "node:test";
import { removeFillerWords } from "../src/filler-words.js";

test("universal hesitations are removed in every language", () => {
  for (const language of [undefined, "auto", "en", "pt", "de"]) {
    assert.equal(removeFillerWords("Uh, I think hmm we should, uhm, ship it", language), "I think we should, ship it");
  }
});

test("'um' is only a filler word in English", () => {
  assert.equal(removeFillerWords("Um, I need um one more", "en"), "I need one more");
  assert.equal(removeFillerWords("Um, I need um one more", "en-US"), "I need one more");
  // Portuguese "um" means "one".
  assert.equal(removeFillerWords("Eu tenho um carro", "pt"), "Eu tenho um carro");
  assert.equal(removeFillerWords("Eu tenho um carro", "auto"), "Eu tenho um carro");
  assert.equal(removeFillerWords("Eu tenho um carro"), "Eu tenho um carro");
});

test("filler words inside other words are kept", () => {
  assert.equal(removeFillerWords("The human hummed an uhuru chant", "en"), "The human hummed an uhuru chant");
  assert.equal(removeFillerWords("umbrella hmm_x", "en"), "umbrella hmm_x");
});

test("spaces are tidied without merging lines", () => {
  assert.equal(removeFillerWords("  first uh  word \n uh second  line  ", "en"), "first word\n second line");
  assert.equal(removeFillerWords("uh hmm", "en"), "");
});

test("keeps sentence punctuation after a removed filler word", () => {
  assert.equal(removeFillerWords("Ship Pi Voice hmm.", "en"), "Ship Pi Voice.");
  assert.equal(removeFillerWords("Uh, ship it, um, today?", "en"), "ship it, today?");
});

test("a filler that is its own sentence takes its punctuation", () => {
  assert.equal(removeFillerWords("Um. Hello.", "en"), "Hello.");
  assert.equal(removeFillerWords("Uh.", "en"), "");
  assert.equal(removeFillerWords("Done. Hmm? Next", "en"), "Done. Next");
  assert.equal(removeFillerWords("Line one\nUh. Next", "en"), "Line one\nNext");
  assert.equal(removeFillerWords("Done. Uh, um? Next.", "en"), "Done. Next.");
  assert.equal(removeFillerWords("Ship it hmm, uh. Go", "en"), "Ship it. Go");
  assert.equal(removeFillerWords("Ship it, uh, um. Go.", "en"), "Ship it. Go.");
});

test("lines without filler words keep their indentation and spacing", () => {
  assert.equal(removeFillerWords("if ready:\n    run()", "en"), "if ready:\n    run()");
  assert.equal(removeFillerWords("if ready:\n    uh run()\n  done  now", "en"), "if ready:\n    run()\n  done  now");
});

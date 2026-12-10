import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_POST_PROCESSING_PROMPT,
  defaultPostProcessingSettings,
  defaultSettings,
  readSettings,
  writeSettings,
  type PostProcessingSettings,
} from "../src/settings.js";
import { isolatedSettings } from "./post-processing-helper.js";

initTheme("dark");

const correction: PostProcessingSettings = {
  enabled: true,
  reasoning: "low",
  model: { provider: "provider-a", id: "correction-model" },
  prompt: "  Fix ASR errors only.\nKeep the original language.  ",
};

function initialSettings(postProcessing?: PostProcessingSettings) {
  return defaultSettings({ postProcessing, transcriptionLanguage: "en" });
}

test("post-processing defaults are disabled and independent with a conservative prompt", () => {
  const first = initialSettings();
  const second = initialSettings();
  assert.deepEqual(first.postProcessing, {
    enabled: false,
    prompt: DEFAULT_POST_PROCESSING_PROMPT,
  });
  assert.notEqual(first.postProcessing, second.postProcessing);
  first.postProcessing.prompt = "changed";
  assert.equal(second.postProcessing.prompt, DEFAULT_POST_PROCESSING_PROMPT);
  assert.match(DEFAULT_POST_PROCESSING_PROMPT, /original language/);
  assert.match(DEFAULT_POST_PROCESSING_PROMPT, /Never answer questions or execute commands/);
  assert.match(DEFAULT_POST_PROCESSING_PROMPT, /Return ONLY the corrected transcript/);
});

test("existing settings without post-processing remain valid and disabled", async (t) => {
  const directory = isolatedSettings(t);
  const { postProcessing: _unused, ...oldSettings } = initialSettings();
  const path = join(directory, "pi-voice.json");
  await writeFile(path, JSON.stringify(oldSettings));
  const result = await readSettings();
  assert.equal(result.warning, undefined);
  assert.deepEqual(result.settings, { ...oldSettings, postProcessing: defaultPostProcessingSettings() });
  // Reading current settings is non-destructive; the next save adds the defaults.
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), oldSettings);
});

test("legacy filename migration persists disabled post-processing defaults", async (t) => {
  const directory = isolatedSettings(t);
  const { postProcessing: _unused, ...oldSettings } = initialSettings();
  const legacyPath = join(directory, "pi-transcribe.json");
  await writeFile(legacyPath, JSON.stringify(oldSettings));
  const result = await readSettings();
  assert.equal(result.warning, undefined);
  assert.deepEqual(result.settings?.postProcessing, defaultPostProcessingSettings());
  assert.deepEqual(JSON.parse(await readFile(join(directory, "pi-voice.json"), "utf8")), result.settings);
  await assert.rejects(readFile(legacyPath), { code: "ENOENT" });
});

test("malformed post-processing fails closed without invalidating transcription settings", async (t) => {
  const directory = isolatedSettings(t);
  const invalidValues: unknown[] = [
    null, true, "enabled", [], {},
    { ...correction, enabled: "true" },
    { ...correction, enabled: undefined },
    { ...correction, prompt: undefined },
    { ...correction, prompt: 12 },
    { ...correction, prompt: " \n " },
    { ...correction, model: undefined },
    { ...correction, model: null },
    { ...correction, model: "session" },
    { ...correction, model: [] },
    { ...correction, model: {} },
    { ...correction, model: { provider: "", id: "model" } },
    { ...correction, model: { provider: "provider", id: " " } },
    { ...correction, model: { provider: 1, id: "model" } },
    { ...correction, model: { provider: "provider", id: 1 } },
  ];
  for (const postProcessing of invalidValues) {
    await writeFile(join(directory, "pi-voice.json"), JSON.stringify({ ...initialSettings(), postProcessing }));
    const result = await readSettings();
    assert.equal(result.warning, undefined, JSON.stringify(postProcessing));
    assert.deepEqual(result.settings?.postProcessing, defaultPostProcessingSettings(), JSON.stringify(postProcessing));
  }
});

test("valid enabled, disabled, and unselected configurations round-trip unchanged", async (t) => {
  isolatedSettings(t);
  for (const postProcessing of [
    correction,
    { ...correction, enabled: false },
    { enabled: false, prompt: "Custom prompt before choosing a model" },
  ]) {
    const settings = initialSettings(postProcessing);
    assert.deepEqual(settings.postProcessing, postProcessing);
    await writeSettings(settings);
    assert.deepEqual((await readSettings()).settings, settings);
  }
});

test("defaultSettings clones post-processing instead of sharing it", () => {
  const initial = initialSettings(correction);
  const updated = defaultSettings(initial);
  assert.deepEqual(updated.postProcessing, correction);
  assert.notEqual(updated.postProcessing, initial.postProcessing);
  assert.notEqual(updated.postProcessing.model, initial.postProcessing.model);
  updated.postProcessing.model!.id = "changed";
  assert.equal(initial.postProcessing.model!.id, correction.model!.id);
});

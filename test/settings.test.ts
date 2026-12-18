import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { defaultSettings, readSettings, writeSettings } from "../src/settings.js";
import { DEFAULT_SHORTCUT } from "../src/shortcut-core.js";
import { isolatedSettings } from "./post-processing-helper.js";

const correction = {
  enabled: true,
  reasoning: "low" as const,
  model: { provider: "provider-a", id: "correction-model" },
  prompt: "Fix it.",
};

/** What the local-model version saved. */
function localSettings(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    backend: { type: "transcribe-cpp" },
    shortcut: "Alt+Ctrl+G",
    preferredLanguages: ["en", "zh"],
    transcriptionLanguage: "en-GB",
    chineseOutput: "traditional-taiwan",
    postProcessing: correction,
    microphone: { type: "device", name: "Test microphone", occurrence: 1 },
    model: { source: "catalog", id: "parakeet-unified-en-0.6b", path: "/tmp/model.gguf" },
    ...overrides,
  };
}

test("defaults are OpenAI settings with automatic detection and filler-word removal", () => {
  assert.deepEqual(defaultSettings(), {
    version: 2,
    shortcut: DEFAULT_SHORTCUT,
    transcriptionProvider: "openai",
    transcriptionLanguage: "auto",
    microphone: { type: "system-default" },
    dictionary: [],
    removeFillerWords: true,
    postProcessing: defaultSettings().postProcessing,
  });
  assert.equal(defaultSettings({ transcriptionLanguage: "klingon" }).transcriptionLanguage, "auto");
  const microphone = { type: "device" as const, name: "Mic", occurrence: 0 };
  assert.notEqual(defaultSettings({ microphone }).microphone, microphone);
});

test("version 1 settings migrate, keeping shortcut, microphone, and correction", async (t) => {
  const directory = isolatedSettings(t);
  const path = join(directory, "pi-voice.json");
  const original = localSettings();
  await writeFile(path, JSON.stringify(original));
  const result = await readSettings();
  assert.equal(result.warning, undefined);
  assert.equal(result.migratedFromLocal, true);
  assert.deepEqual(result.settings, {
    version: 2,
    shortcut: "ctrl+alt+g",
    transcriptionProvider: "openai",
    transcriptionLanguage: "en",
    microphone: { type: "device", name: "Test microphone", occurrence: 1 },
    dictionary: [],
    removeFillerWords: true,
    postProcessing: correction,
  });
  // Reading does not rewrite the file; the next save does.
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), original);
  await writeSettings(result.settings!);
  const saved = await readSettings();
  assert.equal(saved.migratedFromLocal, undefined);
  assert.deepEqual(saved.settings, result.settings);
});

test("version 1 languages OpenAI cannot hint fall back to automatic detection", async (t) => {
  const directory = isolatedSettings(t);
  for (const [stored, expected] of [["auto", "auto"], ["fil", "auto"], [undefined, "auto"], ["ZH-tw", "zh"]] as const) {
    await writeFile(join(directory, "pi-voice.json"), JSON.stringify(localSettings({ transcriptionLanguage: stored })));
    assert.equal((await readSettings()).settings?.transcriptionLanguage, expected, String(stored));
  }
});

test("version 1 settings under the legacy filename are not saved before cloud consent", async (t) => {
  const directory = isolatedSettings(t);
  await writeFile(join(directory, "pi-transcribe.json"), JSON.stringify(localSettings()));
  const result = await readSettings();
  assert.equal(result.migratedFromLocal, true);
  assert.equal(result.settings?.version, 2);
  await assert.rejects(stat(join(directory, "pi-voice.json")), { code: "ENOENT" });
  await stat(join(directory, "pi-transcribe.json"));
});

test("existing version 2 settings keep API-key billing", async (t) => {
  const directory = isolatedSettings(t);
  const { transcriptionProvider: _, ...existing } = defaultSettings();
  await writeFile(join(directory, "pi-voice.json"), JSON.stringify(existing));
  assert.deepEqual((await readSettings()).settings, defaultSettings());
});

test("version 2 settings round-trip with dictionary and filler-word preferences", async (t) => {
  isolatedSettings(t);
  const settings = defaultSettings({
    transcriptionLanguage: "pt",
    dictionary: [{ term: "Kubernetes", aliases: ["kube"] }],
    removeFillerWords: false,
  });
  await writeSettings(settings);
  const result = await readSettings();
  assert.deepEqual(result, { settings });
});

test("invalid stored values are normalized or rejected", async (t) => {
  const directory = isolatedSettings(t);
  const path = join(directory, "pi-voice.json");
  await writeFile(path, JSON.stringify({
    ...defaultSettings(),
    dictionary: [{ term: "A" }, { term: "a" }, "junk"],
    removeFillerWords: "yes",
  }));
  const normalized = await readSettings();
  assert.deepEqual(normalized.settings?.dictionary, [{ term: "A", aliases: [] }]);
  assert.equal(normalized.settings?.removeFillerWords, true);

  for (const invalid of [
    { ...defaultSettings(), version: 3 },
    { ...defaultSettings(), transcriptionProvider: "unknown" },
    { ...defaultSettings(), shortcut: 5 },
    { ...defaultSettings(), microphone: { type: "device", name: " ", occurrence: 0 } },
  ]) {
    await writeFile(path, JSON.stringify(invalid));
    const result = await readSettings();
    assert.equal(result.settings, undefined);
    assert.match(result.warning!, /Invalid settings/);
  }
});

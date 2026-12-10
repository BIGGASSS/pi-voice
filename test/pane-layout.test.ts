import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { transcriptionLanguageChoices } from "../src/language-picker.js";
import { defaultSettings, type TranscribeSettings } from "../src/settings.js";
import type { Transcriber } from "../src/transcriber.js";
import { TryItPane } from "../src/try-it.js";
import { SingleSelectPicker } from "../src/ui-components.js";
import { keybindings, testTheme, testTui } from "./ui-helpers.js";

initTheme("dark");
const DOWN = "\x1b[B";
const settings: TranscribeSettings = defaultSettings({
  shortcut: "ctrl+alt+z",
  transcriptionLanguage: "en",
});

type TestPane = Component & {
  handleInput?: (data: string) => void;
  dispose?: () => unknown;
};

test("editor-mounted panes respect the shared 80x24 row and width budget", async () => {
  const makeTui = () => testTui(24);
  const pendingTranscriber: Transcriber = () => new Promise<string>(() => {});
  const choices = Array.from({ length: 30 }, (_, index) => ({
    value: `choice-${index}`,
    label: `Choice ${index}`,
    description: `Description for choice ${index}`,
  }));

  const factories: [string, () => TestPane][] = [
    ["transcription language", () => new SingleSelectPicker(
      makeTui(), testTheme(), keybindings(), transcriptionLanguageChoices(), "auto",
      { title: "Transcription language", subtitle: "A fixed language improves accuracy.", searchable: true },
      () => {},
    )],
    ["single select", () => new SingleSelectPicker(
      makeTui(), testTheme(), keybindings(), choices, choices[0]!.value,
      { title: "Choose one", searchable: true }, () => {},
    )],
    ["Try It", () => new TryItPane(
      makeTui(), testTheme(), keybindings(), settings, pendingTranscriber, () => {},
    )],
  ];

  for (const [name, factory] of factories) {
    const pane = factory();
    for (let step = 0; step < 40; step += 1) {
      const lines = pane.render(80);
      assert.ok(lines.length <= 22, `${name}: ${lines.length} rows at step ${step}`);
      assert.ok(
        lines.every((line) => visibleWidth(line) <= 80),
        `${name}: line exceeds 80 columns`,
      );
      pane.handleInput?.(DOWN);
    }
    await pane.dispose?.();
  }
});

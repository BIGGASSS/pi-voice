import assert from "node:assert/strict";
import { test } from "node:test";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { VOICE_KEYBINDINGS, VoiceKeys } from "../src/keybindings.js";
import { keybindings } from "./ui-helpers.js";

const ESC = String.fromCharCode(0x1b);
const ctrl = (letter: string) => String.fromCharCode(letter.charCodeAt(0) - 96);
const matchesVoiceKeybinding = (data: string, id: Parameters<VoiceKeys["matches"]>[1]) =>
  new VoiceKeys(keybindings()).matches(data, id);

test("the table only contains bindings for panes that still exist", () => {
  assert.deepEqual(Object.keys(VOICE_KEYBINDINGS).sort(), [
    "voice.dictation.cancel",
    "voice.scroll.bottom",
    "voice.scroll.top",
    "voice.shortcut.useDefault",
    "voice.tryIt.language",
    "voice.tryIt.microphone",
    "voice.tryIt.shortcut",
  ]);
});

test("letter shortcuts accept either case and Kitty reports, never control keys", () => {
  for (const data of ["l", "L", `${ESC}[108u`, `${ESC}[108;2u`]) {
    assert.equal(matchesVoiceKeybinding(data, "voice.tryIt.language"), true, JSON.stringify(data));
  }
  for (const data of [ctrl("l"), "ll", `${ESC}[108;5u`]) {
    assert.equal(matchesVoiceKeybinding(data, "voice.tryIt.language"), false, JSON.stringify(data));
  }
});

test("VoiceKeys routes pi ids to the injected manager and local ids to the table", () => {
  const keys = new VoiceKeys(keybindings());
  assert.equal(keys.matches("\r", "tui.select.confirm"), true);
  assert.equal(keys.matches("m", "voice.tryIt.microphone"), true);
  assert.equal(keys.matches("m", "tui.select.confirm"), false);
  assert.deepEqual(keys.keys("tui.select.cancel"), ["escape", "ctrl+c"]);
  assert.equal(keys.keyText(["voice.scroll.top", "tui.select.cancel"]), "home/escape/ctrl+c");
  assert.equal(keys.navLabel(), "↑↓");
});

test("navigation labels follow rebound pi keys", () => {
  const host = new KeybindingsManager(TUI_KEYBINDINGS, {
    "tui.select.up": "ctrl+p",
    "tui.select.down": "ctrl+n",
  });
  const keys = new VoiceKeys(host);
  assert.equal(keys.navLabel(), "ctrl+p/ctrl+n");
  assert.equal(keys.matches(ctrl("p"), "tui.select.up"), true);
  assert.equal(keys.matches(`${ESC}[A`, "tui.select.up"), false);
});

test("voice ids in pi's user bindings override the table defaults", () => {
  const host = new KeybindingsManager(TUI_KEYBINDINGS, {
    "voice.tryIt.language": "g",
    "tui.select.confirm": "ctrl+m",
  });
  const keys = new VoiceKeys(host);
  assert.equal(keys.matches("g", "voice.tryIt.language"), true);
  assert.equal(keys.matches("l", "voice.tryIt.language"), false);
  assert.equal(keys.keyText("voice.tryIt.language"), "g");
  // Unrelated overrides leave the table alone.
  assert.equal(keys.matches("m", "voice.tryIt.microphone"), true);
});

test("legacy transcribe ids still apply unless the voice id is set", () => {
  const host = new KeybindingsManager(TUI_KEYBINDINGS, {
    "transcribe.tryIt.microphone": "x",
    "transcribe.tryIt.shortcut": "y",
    "voice.tryIt.shortcut": "z",
  });
  const keys = new VoiceKeys(host);
  assert.equal(keys.keyText("voice.tryIt.microphone"), "x");
  assert.equal(keys.keyText("voice.tryIt.shortcut"), "z");
  assert.equal(keys.keyText("voice.tryIt.language"), "l");
});

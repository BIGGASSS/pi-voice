import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Deferred } from "./deferred.js";
import type { DictationControllerOptions } from "../src/dictation-controller.js";
import { defaultSettings } from "../src/settings.js";
import { TryItPane, type TryItResult } from "../src/try-it.js";
import { FakeCapture, fakeTranscriber } from "./dictation-helper.js";
import { nextTurn } from "./helpers.js";
import { keybindings, testTheme, testTui } from "./ui-helpers.js";

initTheme("dark");
const RECORD = "\x07"; // ctrl+g
const ESC = "\x1b";

function harness(postProcess: DictationControllerOptions["postProcess"], enabled = true) {
  const transcriber = fakeTranscriber();
  const captures: FakeCapture[] = [];
  const results: TryItResult[] = [];
  let now = 0;
  const settings = defaultSettings({
    shortcut: "ctrl+g",
    transcriptionLanguage: "en",
    postProcessing: {
      enabled, reasoning: "low", model: { provider: "test-correction", id: "dedicated-llm" },
      prompt: "Conservatively correct this transcript.",
    },
  });
  const pane = new TryItPane(testTui(32), testTheme(), keybindings(), settings, transcriber.transcribe,
    (result) => results.push(result), {
      createCapture: () => {
        const capture = new FakeCapture();
        capture.pcm = new Float32Array(160_000);
        captures.push(capture);
        return capture;
      },
      postProcess,
      now: () => now,
    });
  return { pane, transcriber, captures, results, render: () => pane.render(80).join("\n"), time: (value: number) => { now = value; } };
}

async function recordAndTranscribe(h: ReturnType<typeof harness>, text = "raw uncorrected transcript"): Promise<void> {
  h.render();
  h.pane.handleInput(RECORD);
  await nextTurn();
  assert.equal(h.captures.at(-1)!.starts, 1);
  h.time(10_000);
  h.pane.handleInput(RECORD);
  await nextTurn();
  assert.match(h.render(), /Transcribing with OpenAI…/);
  const call = h.transcriber.calls.at(-1)!;
  assert.equal(call.pcm.length, 160_000);
  h.time(11_000);
  call.result.resolve(text);
  await nextTurn();
}

test("Try It stays busy during correction, then previews final and original transcripts", async (t) => {
  const correction = new Deferred<string>();
  const h = harness(() => correction.promise);
  t.after(async () => { correction.resolve("cleanup"); await h.pane.dispose(); });
  await recordAndTranscribe(h);
  const correcting = h.render();
  assert.match(correcting, /Correcting transcript…/);
  assert.match(correcting, /escape.*cancel/);
  assert.doesNotMatch(correcting, /raw uncorrected transcript|looks good/);
  for (const input of [RECORD, RECORD, "s", "m", "l", "\r"]) h.pane.handleInput(input);
  await nextTurn();
  assert.equal(h.captures.length, 1);
  assert.equal(h.transcriber.calls.length, 1);
  assert.deepEqual(h.results, []);
  assert.match(h.render(), /Correcting transcript…/);

  h.time(90_000); // Long LLM latency is not reported as transcription time.
  correction.resolve("Corrected transcript only.");
  await nextTurn();
  const result = h.render();
  assert.match(result, /Corrected transcript only\./);
  assert.match(result, /Transcribed 10\.0s of audio in 1\.0s/);
  assert.match(result, /looks good/);
  assert.match(result, /Final transcript:/);
  assert.match(result, /Original transcript:/);
  assert.match(result, /raw uncorrected transcript/);
  assert.doesNotMatch(result, /Correcting transcript…/);
  h.pane.handleInput("\r");
  assert.deepEqual(h.results, [{ action: "done" }]);
});

test("long original transcripts remain scrollable without overflowing the Try It pane", async (t) => {
  const h = harness(async () => "Short corrected text.");
  t.after(() => h.pane.dispose());
  const original = Array.from({ length: 40 }, (_, i) => `Original line ${i + 1} 中文`).join("\n");
  await recordAndTranscribe(h, original);
  const top = h.render();
  assert.match(top, /Final transcript:/);
  assert.match(top, /Original transcript:/);
  assert.match(top, /Original line 1 中文/);
  assert.doesNotMatch(top, /Original line 40/);
  h.pane.handleInput("\x1b[F"); // End
  assert.match(h.render(), /Original line 40 中文/);
  const narrow = h.pane.render(40);
  assert.ok(narrow.length <= 30);
  assert.ok(narrow.every((line) => visibleWidth(line) <= 40));
  h.pane.handleInput("\x1b[H"); // Home
  assert.match(h.render(), /Final transcript:/);
  assert.deepEqual(h.results, []);
});

test("Escape during correction aborts the take instead of leaving or showing raw text", async (t) => {
  const correction = new Deferred<string>();
  let signal: AbortSignal | undefined;
  const h = harness((_text, _settings, takeSignal) => {
    signal = takeSignal;
    takeSignal.addEventListener("abort", () => correction.reject(takeSignal.reason), { once: true });
    return correction.promise;
  });
  t.after(async () => { correction.resolve("cleanup"); await h.pane.dispose(); });
  await recordAndTranscribe(h);
  assert.match(h.render(), /Correcting transcript…/);
  assert.ok(signal);
  h.pane.handleInput(ESC);
  assert.equal(signal.aborted, true);
  await nextTurn();
  assert.deepEqual(h.results, []);
  assert.doesNotMatch(h.render(), /Correcting transcript|raw uncorrected transcript|Transcription failed|looks good/);
  assert.match(h.render(), /Your transcript will appear here/);
  assert.equal(h.captures[0]!.stops, 1);
  // Cancelling a take keeps Try It open; Escape from idle is still Skip.
  h.pane.handleInput(ESC);
  assert.deepEqual(h.results, [{ action: "skip" }]);
});

for (const action of ["escape", "dispose"] as const) {
  test(`Try It ${action} ignores a late correction even if it ignores abort`, async (t) => {
    const correction = new Deferred<string>();
    let signal: AbortSignal | undefined;
    const h = harness((_text, _settings, takeSignal) => {
      signal = takeSignal;
      return correction.promise;
    });
    t.after(async () => { correction.resolve("cleanup"); await h.pane.dispose(); });
    await recordAndTranscribe(h);
    assert.ok(signal);
    let disposal: Promise<void> | undefined;
    if (action === "escape") h.pane.handleInput(ESC);
    else disposal = h.pane.dispose();
    assert.equal(signal.aborted, true);
    correction.resolve("Late correction must be discarded");
    await disposal;
    await nextTurn();
    assert.deepEqual(h.results, []);
    assert.doesNotMatch(h.render(), /Late correction|raw uncorrected transcript|looks good|Correcting transcript/);
  });
}

for (const [label, text, enabled] of [["disabled", "uncorrected output", false], ["empty", "", true]] as const) {
  test(`Try It skips correction for ${label} transcripts`, async (t) => {
    let calls = 0;
    const h = harness(async () => { calls++; return "unexpected correction"; }, enabled);
    t.after(() => h.pane.dispose());
    await recordAndTranscribe(h, text);
    assert.equal(calls, 0);
    assert.doesNotMatch(h.render(), /Correcting transcript|unexpected correction|Original transcript|Final transcript:/);
    assert.match(h.render(), enabled ? /No speech detected/ : /uncorrected output/);
    h.pane.handleInput(ESC);
    assert.deepEqual(h.results, [{ action: "done" }]);
  });
}

test("Try It shows upload failures and can retry with the same settings", async (t) => {
  const h = harness(async (text) => text, false);
  t.after(() => h.pane.dispose());
  h.pane.handleInput(RECORD);
  await nextTurn();
  h.pane.handleInput(RECORD);
  await nextTurn();
  h.transcriber.calls[0]!.result.reject(new Error("OpenAI rejected the API key. Check its permissions and billing."));
  await nextTurn();
  const failed = h.render();
  assert.match(failed, /Transcription failed/);
  assert.match(failed, /OpenAI rejected the API key/);
  assert.match(failed, /try again/);
  h.pane.handleInput(RECORD);
  await nextTurn();
  assert.equal(h.captures.length, 2);
  h.pane.handleInput(RECORD);
  await nextTurn();
  assert.equal(h.transcriber.calls.length, 2);
  assert.equal(h.transcriber.calls[1]!.settings, h.transcriber.calls[0]!.settings);
  h.transcriber.calls[1]!.result.resolve("second take");
  await nextTurn();
  assert.match(h.render(), /second take/);
});

test("Try It shows the language and leaves to change it", async (t) => {
  const h = harness(async (text) => text, false);
  t.after(() => h.pane.dispose());
  assert.match(h.render(), /Language:\s+English \(l to change\)/);
  h.pane.handleInput("l");
  assert.deepEqual(h.results, [{ action: "language" }]);
});

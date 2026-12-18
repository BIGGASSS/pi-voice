import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { initTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { runOnboarding } from "../src/onboarding.js";
import { defaultSettings, readSettings, type TranscribeSettings } from "../src/settings.js";
import { showSettingsMenu } from "../src/settings-menu.js";
import { TryItPane } from "../src/try-it.js";
import { SingleSelectPicker } from "../src/ui-components.js";
import { Deferred } from "./deferred.js";
import { isolatedSettings } from "./post-processing-helper.js";
import { keybindings, testTheme, testTui } from "./ui-helpers.js";

initTheme("dark");

type Step = (pane: Component, done: (value: unknown) => void) => void | Promise<void>;
type Registry = { key?: string; oauthProvider?: string };

const ESC = "\x1b";

function scriptedContext(steps: Step[], registry: Registry = { key: "sk-test-key" }) {
  let index = 0;
  const lookups: string[] = [];
  const notifications: { message: string; type: string }[] = [];
  const ctx = {
    mode: "tui",
    modelRegistry: {
      getApiKeyForProvider: async (provider: string) => {
        lookups.push(provider);
        return registry.key;
      },
      isUsingOAuth: (model: { provider: string }) => model.provider === registry.oauthProvider,
      getAll: () => [
        { provider: "openai", baseUrl: "https://api.openai.com/v1" },
        { provider: "openai-codex", baseUrl: "https://chatgpt.com/backend-api" },
      ],
      getAvailable: () => [],
    },
    ui: {
      custom: async (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => {
        const result = new Deferred<unknown>();
        const pane = await factory(
          testTui(32), testTheme(), keybindings() as Parameters<typeof factory>[2],
          (value) => result.resolve(value),
        );
        try {
          const step = steps[index++];
          assert.ok(step, `Unexpected pane: ${pane.constructor.name}`);
          await step(pane, (value) => result.resolve(value));
          return await result.promise;
        } finally {
          await pane.dispose?.();
        }
      },
      notify: (message: string, type: string) => notifications.push({ message, type }),
    },
  } as unknown as ExtensionContext;
  return { ctx, notifications, lookups, assertFinished: () => assert.equal(index, steps.length) };
}

/** Onboarding must not depend on the developer's own OPENAI_API_KEY. */
function isolatedEnvironment(t: TestContext): string {
  const previous = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  return isolatedSettings(t);
}

const text = (pane: Component) => pane.render(100).join("\n").replace(/\s+/g, " ");

function consent(choice: "continue" | "exit" | "codex"): Step {
  return (pane) => {
    assert.ok(pane instanceof SingleSelectPicker);
    const rendered = text(pane);
    assert.match(rendered, /Pi Voice setup · 1 of 3 · Transcribe with OpenAI/);
    assert.match(rendered, /Recordings are uploaded to OpenAI/);
    assert.match(rendered, /OpenAI Codex \(ChatGPT\)/);
    assert.match(rendered, /billed to your OpenAI API account/);
    assert.match(rendered, /Use Pi's OpenAI API key or OPENAI_API_KEY/);
    if (choice === "codex") {
      pane.handleInput("\x1b[B");
      assert.match(text(pane), /\/login openai-codex/);
    }
    pane.handleInput(choice === "exit" ? ESC : "\r");
  };
}

function language(value: string | undefined, title = /Pi Voice setup · 2 of 3 · Transcription language/): Step {
  return (pane, done) => {
    assert.ok(pane instanceof SingleSelectPicker);
    assert.match(text(pane), title);
    done(value);
  };
}

function tryIt(result: unknown, check?: (rendered: string) => void): Step {
  return (pane, done) => {
    assert.ok(pane instanceof TryItPane);
    check?.(text(pane));
    done(result);
  };
}

test("consent, language, and Try it save the chosen language and shortcut", async (t) => {
  const directory = isolatedEnvironment(t);
  const script = scriptedContext([
    consent("continue"),
    (pane) => {
      assert.ok(pane instanceof SingleSelectPicker);
      assert.match(text(pane), /2 of 3/);
      for (const character of "German") pane.handleInput(character);
      pane.handleInput("\r");
    },
    tryIt({ action: "done" }, (rendered) => {
      assert.match(rendered, /Try it/);
      assert.match(rendered, /Language: German/);
      assert.match(rendered, /Shortcut: .*z/i);
    }),
  ]);
  const configured = await runOnboarding(script.ctx, "ctrl+alt+z");
  script.assertFinished();
  assert.deepEqual(script.lookups, ["openai"]);
  assert.deepEqual(configured, defaultSettings({ shortcut: "ctrl+alt+z", transcriptionLanguage: "de" }));
  assert.deepEqual((await readSettings()).settings, configured);
  assert.deepEqual(JSON.parse(await readFile(join(directory, "pi-voice.json"), "utf8")), configured);
  assert.deepEqual(script.notifications, []);
});

test("cancelling provider or language selection never resolves credentials or saves settings", async (t) => {
  isolatedEnvironment(t);
  for (const steps of [[consent("exit")], [consent("continue"), language(undefined)]]) {
    const script = scriptedContext(steps);
    assert.equal(await runOnboarding(script.ctx), undefined);
    script.assertFinished();
    assert.deepEqual(script.lookups, []);
    assert.equal((await readSettings()).settings, undefined);
  }
});

test("API-key setup rejects an openai ChatGPT sign-in but can use the environment key", async (t) => {
  isolatedEnvironment(t);
  const registry = { key: "oauth-token", oauthProvider: "openai" };
  const oauth = scriptedContext([consent("continue"), language("en")], registry);
  await runOnboarding(oauth.ctx);
  oauth.assertFinished();
  assert.match(oauth.notifications[0]!.message, /ChatGPT subscription, which can't be used/);

  process.env.OPENAI_API_KEY = "sk-from-env";
  const env = scriptedContext([consent("continue"), language("en"), tryIt({ action: "done" })], registry);
  await runOnboarding(env.ctx);
  env.assertFinished();
  assert.deepEqual(env.notifications, []);
});

test("Codex setup reaches Try it without running Pi's openai key command", async (t) => {
  isolatedEnvironment(t);
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } };
  const token = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
  const script = scriptedContext([
    consent("codex"), language("en"), tryIt({ action: "done" }),
  ], { key: token, oauthProvider: "openai-codex" });
  await runOnboarding(script.ctx);
  script.assertFinished();
  assert.deepEqual(script.lookups, ["openai-codex"]);
});

test("Codex setup saves the choice and skips Try it without Codex OAuth, even with an API key", async (t) => {
  isolatedEnvironment(t);
  const script = scriptedContext([
    consent("codex"), language("en", /only affects local filler-word removal/),
  ]);
  const settings = await runOnboarding(script.ctx);
  script.assertFinished();
  assert.deepEqual(script.lookups, []);
  assert.equal(settings?.transcriptionProvider, "openai-codex");
  assert.deepEqual((await readSettings()).settings, settings);
  assert.match(script.notifications[0]!.message, /\/login openai-codex/);
});

test("the settings picker can switch from Codex to API billing and cancel a later change", async (t) => {
  isolatedEnvironment(t);
  const configured = defaultSettings({ transcriptionProvider: "openai-codex" });
  const script = scriptedContext([
    (_, done) => done("provider"),
    (pane) => {
      assert.ok(pane instanceof SingleSelectPicker);
      assert.match(text(pane), /→ ✓ OpenAI Codex/);
      pane.handleInput("\x1b[A");
      pane.handleInput("\r");
    },
    (pane, done) => {
      assert.match(text(pane), /✓ OpenAI API key/);
      done("provider");
    },
    (pane) => pane.handleInput!(ESC),
    (_, done) => done(undefined),
  ]);
  await showSettingsMenu({} as never, script.ctx, configured, configured.shortcut);
  script.assertFinished();
  assert.equal(configured.transcriptionProvider, "openai");
  assert.deepEqual((await readSettings()).settings, configured);
});

test("Try it can change the language, saving it and returning to Try it", async (t) => {
  isolatedEnvironment(t);
  const script = scriptedContext([
    consent("continue"),
    language("de"),
    tryIt({ action: "language" }),
    language("fr", /Transcription language/),
    tryIt({ action: "skip" }, (rendered) => assert.match(rendered, /Language: French/)),
  ]);
  const configured = await runOnboarding(script.ctx);
  script.assertFinished();
  assert.equal(configured?.transcriptionLanguage, "fr");
  assert.deepEqual((await readSettings()).settings, configured);
});

test("cancelling a Try it language change keeps the saved language", async (t) => {
  isolatedEnvironment(t);
  const script = scriptedContext([
    consent("continue"),
    language("de"),
    tryIt({ action: "language" }),
    language(undefined, /Transcription language/),
    tryIt({ action: "done" }, (rendered) => assert.match(rendered, /Language: German/)),
  ]);
  const configured = await runOnboarding(script.ctx);
  script.assertFinished();
  assert.equal(configured?.transcriptionLanguage, "de");
  assert.deepEqual((await readSettings()).settings, configured);
});

test("replaying onboarding keeps other preferences from the previous settings", async (t) => {
  isolatedEnvironment(t);
  const previous: TranscribeSettings = defaultSettings({
    shortcut: "ctrl+alt+z",
    transcriptionLanguage: "pt",
    microphone: { type: "device", name: "Test microphone", occurrence: 1 },
    dictionary: [{ term: "Kubernetes", aliases: ["cube ernetes"] }],
    removeFillerWords: false,
    postProcessing: {
      enabled: true,
      reasoning: "low",
      model: { provider: "provider-a", id: "correction-model" },
      prompt: "Fix it.",
    },
  });
  const script = scriptedContext([
    consent("continue"),
    (pane, done) => {
      assert.ok(pane instanceof SingleSelectPicker);
      // The previous language is preselected.
      assert.match(text(pane), /→ ✓ Portuguese/);
      done("es");
    },
    tryIt({ action: "done" }),
  ]);
  const configured = await runOnboarding(script.ctx, "ctrl+shift+g", previous);
  script.assertFinished();
  assert.deepEqual(configured, { ...previous, shortcut: "ctrl+shift+g", transcriptionLanguage: "es" });
  assert.deepEqual((await readSettings()).settings, configured);
});

test("onboarding requires the interactive TUI", async () => {
  const script = scriptedContext([]);
  (script.ctx as { mode: string }).mode = "rpc";
  assert.equal(await runOnboarding(script.ctx), undefined);
  assert.deepEqual(script.notifications, [{
    message: "Pi Voice configuration requires the interactive TUI",
    type: "error",
  }]);
});

test("without a key, Try it is skipped before recording and setup still saves", async (t) => {
  isolatedEnvironment(t);
  const script = scriptedContext([consent("continue"), language("fr")], {});
  const configured = await runOnboarding(script.ctx);
  script.assertFinished();
  assert.equal(configured?.transcriptionLanguage, "fr");
  assert.deepEqual((await readSettings()).settings, configured);
  assert.equal(script.notifications.length, 1);
  assert.match(script.notifications[0]!.message, /No OpenAI API key is configured/);
});

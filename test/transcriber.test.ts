import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenAITranscriptionError } from "../src/openai-transcription.js";
import { defaultSettings } from "../src/settings.js";
import {
  createOpenAITranscriber,
  resolveOpenAIApiKey,
  type ApiKeyResolution,
} from "../src/transcriber.js";

function registry(key: string | undefined, oauth = false) {
  const lookups: string[] = [];
  return {
    lookups,
    getApiKeyForProvider: async (provider: string) => {
      lookups.push(provider);
      return key;
    },
    isUsingOAuth: () => oauth,
    getAll: () => [{ provider: "openai", baseUrl: "https://api.openai.com/v1" }] as never,
  };
}

test("Pi's OpenAI key is preferred over OPENAI_API_KEY", async () => {
  const pi = registry("  sk-pi  ");
  assert.deepEqual(await resolveOpenAIApiKey(pi, { OPENAI_API_KEY: "sk-env" }), {
    ok: true, apiKey: "sk-pi", source: "pi",
  });
  assert.deepEqual(pi.lookups, ["openai"]);
});

test("OPENAI_API_KEY is used when Pi has no usable key", async () => {
  for (const key of [undefined, "", "not a key"]) {
    assert.deepEqual(await resolveOpenAIApiKey(registry(key), { OPENAI_API_KEY: " sk-env\n" }), {
      ok: true, apiKey: "sk-env", source: "env",
    });
  }
  const failing = {
    getApiKeyForProvider: async () => { throw new Error("key command failed"); },
    isUsingOAuth: () => false,
  };
  assert.deepEqual(await resolveOpenAIApiKey(failing, { OPENAI_API_KEY: "sk-env" }), {
    ok: true, apiKey: "sk-env", source: "env",
  });
});

test("a ChatGPT sign-in is never used as an API key", async () => {
  const oauth = registry("oauth-access-token", true);
  const result = await resolveOpenAIApiKey(oauth, {});
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error instanceof OpenAITranscriptionError);
  assert.equal(!result.ok && result.error.reason, "oauth-only");
  assert.deepEqual(oauth.lookups, []);
  // The environment key still works alongside an OAuth sign-in.
  assert.deepEqual(await resolveOpenAIApiKey(oauth, { OPENAI_API_KEY: "sk-env" }), {
    ok: true, apiKey: "sk-env", source: "env",
  });
});

test("no key anywhere is a missing key", async () => {
  const result = await resolveOpenAIApiKey(registry(undefined), { OPENAI_API_KEY: "  " });
  assert.equal(!result.ok && result.error.reason, "missing-key");
  const throwingOAuth = {
    getApiKeyForProvider: async () => undefined,
    isUsingOAuth: () => { throw new Error("older Pi"); },
    getAll: () => [{ provider: "openai", baseUrl: "https://api.openai.com/v1" }] as never,
  };
  const older = await resolveOpenAIApiKey(throwingOAuth, {});
  assert.equal(!older.ok && older.error.reason, "missing-key");
});

function transcriberHarness(text: string, key: ApiKeyResolution = { ok: true, apiKey: "sk-test", source: "pi" }) {
  const forms: FormData[] = [];
  let resolutions = 0;
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    forms.push(init!.body as FormData);
    return Response.json({ text });
  }) as typeof globalThis.fetch;
  const transcribe = createOpenAITranscriber(async () => { resolutions++; return key; }, { fetch });
  return { forms, transcribe, resolutions: () => resolutions };
}

const pcm = new Float32Array(16_000);
const dictionary = [
  { term: "Kubernetes", aliases: ["cube ernetes"] },
  { term: "Pi Voice", aliases: ["pie voice"] },
];

test("the transcriber sends keywords and language, then applies aliases and removes filler words", async () => {
  const h = transcriberHarness("Um, uh, deploy cube ernetes with hmm pie voice.");
  const settings = defaultSettings({ transcriptionLanguage: "en", dictionary });
  const text = await h.transcribe(pcm, settings, new AbortController().signal);
  assert.equal(text, "deploy Kubernetes with Pi Voice.");
  const form = h.forms[0]!;
  assert.deepEqual(form.getAll("languages[]"), ["en"]);
  assert.deepEqual(form.getAll("keywords[]"), ["Kubernetes", "Pi Voice"]);
});

test("filler-word removal can be turned off", async () => {
  const h = transcriberHarness("  Um, uh, deploy cube ernetes  ");
  const settings = defaultSettings({ transcriptionLanguage: "auto", dictionary, removeFillerWords: false });
  assert.equal(await h.transcribe(pcm, settings, new AbortController().signal), "Um, uh, deploy Kubernetes");
  assert.deepEqual(h.forms[0]!.getAll("languages[]"), []);
});

test("the key is resolved for every take and a missing key fails before uploading", async () => {
  const ok = transcriberHarness("hello");
  await ok.transcribe(pcm, defaultSettings(), new AbortController().signal);
  await ok.transcribe(pcm, defaultSettings(), new AbortController().signal);
  assert.equal(ok.resolutions(), 2);

  const error = new OpenAITranscriptionError("missing-key");
  const missing = transcriberHarness("unused", { ok: false, error });
  await assert.rejects(missing.transcribe(pcm, defaultSettings(), new AbortController().signal), (cause) => cause === error);
  assert.equal(missing.forms.length, 0);

  const controller = new AbortController();
  const reason = new Error("cancelled");
  controller.abort(reason);
  const aborted = transcriberHarness("unused");
  await assert.rejects(aborted.transcribe(pcm, defaultSettings(), controller.signal), (cause) => cause === reason);
  assert.equal(aborted.resolutions(), 0);
  assert.equal(aborted.forms.length, 0);
});

test("a key for a custom openai endpoint is never sent to OpenAI", async () => {
  const model = (baseUrl: string) => ({ provider: "openai", baseUrl });
  const official = { ...registry("sk-pi"), getAll: () => [model("https://api.openai.com/v1"), { provider: "other", baseUrl: "http://localhost" }] };
  assert.deepEqual(await resolveOpenAIApiKey(official as never, {}), { ok: true, apiKey: "sk-pi", source: "pi" });

  const gateway = { ...registry("gateway-key"), getAll: () => [model("https://gateway.example/v1")] };
  assert.deepEqual(await resolveOpenAIApiKey(gateway as never, { OPENAI_API_KEY: "sk-env" }), {
    ok: true, apiKey: "sk-env", source: "env",
  });
  assert.deepEqual(gateway.lookups, []);
  const missing = await resolveOpenAIApiKey(gateway as never, {});
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.error.reason, "custom-endpoint");
});

test("an endpoint Pi can't confirm counts as custom", async () => {
  const { getAll: _official, ...base } = registry("sk-pi");
  const unconfirmed = [
    base,
    { ...base, getAll: () => { throw new Error("registry unavailable"); } },
    { ...base, getAll: () => [] },
  ];
  for (const candidate of unconfirmed) {
    assert.deepEqual(await resolveOpenAIApiKey(candidate as never, { OPENAI_API_KEY: "sk-env" }), {
      ok: true, apiKey: "sk-env", source: "env",
    });
    const missing = await resolveOpenAIApiKey(candidate as never, {});
    assert.equal(!missing.ok && missing.error.reason, "custom-endpoint");
  }
  assert.deepEqual(base.lookups, []);
});

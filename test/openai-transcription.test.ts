import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_UPLOAD_BYTES,
  MIN_SPEECH_SAMPLES,
  OPENAI_TRANSCRIPTION_URL,
  OpenAITranscriptionError,
  transcribeWithOpenAI,
  type OpenAITranscriptionErrorReason,
} from "../src/openai-transcription.js";

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response | Promise<Response> = () => Response.json({ text: "hello" })) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const speech = (length = 1_600) => Float32Array.from({ length }, (_, index) => (index % 2 ? 0.5 : -0.5));

test("uploads a 16 kHz WAV with the key, model, language, and keywords", async () => {
  const pcm = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2, ...new Array(MIN_SPEECH_SAMPLES).fill(0)]);
  const { calls, fetch } = fakeFetch();
  const text = await transcribeWithOpenAI({
    apiKey: "sk-test",
    pcm,
    language: "de",
    keywords: ["Kubernetes", "Pi Voice"],
    fetch,
  });
  assert.equal(text, "hello");
  assert.equal(calls.length, 1);
  const { url, init } = calls[0]!;
  assert.equal(url, OPENAI_TRANSCRIPTION_URL);
  assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.deepEqual(init.headers, { authorization: "Bearer sk-test" });
  assert.ok(init.signal instanceof AbortSignal);

  const form = init.body as FormData;
  assert.ok(form instanceof FormData);
  assert.deepEqual([...form.keys()], ["model", "languages[]", "keywords[]", "keywords[]", "file"]);
  assert.equal(form.get("model"), "gpt-transcribe");
  assert.deepEqual(form.getAll("languages[]"), ["de"]);
  assert.deepEqual(form.getAll("keywords[]"), ["Kubernetes", "Pi Voice"]);

  const file = form.get("file") as File;
  assert.equal(file.name, "dictation.wav");
  assert.equal(file.type, "audio/wav");
  const view = new DataView(await file.arrayBuffer());
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));
  assert.equal(view.byteLength, 44 + pcm.length * 2);
  assert.equal(tag(0), "RIFF");
  assert.equal(view.getUint32(4, true), view.byteLength - 8);
  assert.equal(tag(8), "WAVE");
  assert.equal(tag(12), "fmt ");
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint32(28, true), 32_000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(tag(36), "data");
  assert.equal(view.getUint32(40, true), pcm.length * 2);
  const samples = Array.from({ length: 7 }, (_, index) => view.getInt16(44 + index * 2, true));
  // Out-of-range input clamps instead of wrapping around.
  assert.deepEqual(samples, [0, 16384, -16384, 32767, -32768, 32767, -32768]);
});

test("automatic detection sends no language and no keywords by default", async () => {
  const { calls, fetch } = fakeFetch();
  await transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "auto", fetch });
  const form = calls[0]!.init.body as FormData;
  assert.deepEqual([...form.keys()], ["model", "file"]);
});

const statusCases: [number, OpenAITranscriptionErrorReason][] = [
  [401, "rejected-key"],
  [403, "rejected-key"],
  [429, "rate-limit"],
  [413, "too-long"],
  [500, "unavailable"],
  [503, "unavailable"],
];

for (const [status, reason] of statusCases) {
  test(`HTTP ${status} is reported as ${reason}`, async () => {
    const { fetch } = fakeFetch(() => Response.json(
      { error: { message: "Server  exploded\n badly" } },
      { status },
    ));
    const error = await transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", fetch })
      .then(() => assert.fail("expected a rejection"), (error: unknown) => error);
    assert.ok(error instanceof OpenAITranscriptionError);
    assert.equal(error.reason, reason);
    assert.equal(error.status, status);
    if (reason === "unavailable") {
      assert.match(error.message, new RegExp(`Server exploded badly \\(HTTP ${status}\\)`));
    } else {
      // Only server failures echo OpenAI's message.
      assert.doesNotMatch(error.message, /exploded/);
    }
  });
}

test("Codex failures don't expose backend speech or suggest changing the API key", async () => {
  for (const status of [401, 403, 500]) {
    const { calls, fetch } = fakeFetch(() => Response.json({ error: { message: "private speech" } }, { status }));
    await assert.rejects(
      transcribeWithOpenAI({ codex: { token: "token", accountId: "acct" }, pcm: speech(), fetch }),
      (error: unknown) => {
        assert.ok(error instanceof OpenAITranscriptionError);
        assert.doesNotMatch(error.message, /private speech|API key/);
        assert.match(error.message, status === 500 ? /HTTP 500/ : /\/login openai-codex/);
        return true;
      },
    );
    assert.equal(calls.length, 1);
  }
});

test("a server failure without a JSON error falls back to the status", async () => {
  const { fetch } = fakeFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", fetch }),
    (error: unknown) => error instanceof OpenAITranscriptionError &&
      error.reason === "unavailable" && /HTTP 502/.test(error.message) && !/html/.test(error.message),
  );
});

test("network failures and malformed responses are unavailable", async () => {
  const network = fakeFetch(() => { throw new TypeError("fetch failed"); });
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", fetch: network.fetch }),
    (error: unknown) => error instanceof OpenAITranscriptionError && error.reason === "unavailable" &&
      error.cause instanceof TypeError,
  );
  const malformed = fakeFetch(() => Response.json({ transcript: "wrong field" }));
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", fetch: malformed.fetch }),
    (error: unknown) => error instanceof OpenAITranscriptionError && /invalid response/.test(error.message),
  );
});

test("aborting propagates the caller's reason, not a wrapped error", async () => {
  const controller = new AbortController();
  const reason = new Error("Dictation cancelled");
  const { calls, fetch } = fakeFetch(({ init }) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    controller.abort(reason);
  }));
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", signal: controller.signal, fetch }),
    (error: unknown) => error === reason,
  );
  assert.equal(calls.length, 1);

  // An already aborted take never uploads.
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", signal: controller.signal, fetch }),
    (error: unknown) => error === reason,
  );
  assert.equal(calls.length, 1);
});

test("an abort after the response arrives still wins over its result", async () => {
  const controller = new AbortController();
  const reason = new Error("Dictation cancelled");
  const { fetch } = fakeFetch(() => {
    controller.abort(reason);
    return Response.json({ text: "late text" });
  });
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", signal: controller.signal, fetch }),
    (error: unknown) => error === reason,
  );
});

test("a timeout is reported as unavailable", async () => {
  const { fetch } = fakeFetch(({ init }) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
  }));
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(), language: "en", fetch, timeoutMs: 5 }),
    (error: unknown) => error instanceof OpenAITranscriptionError && error.reason === "unavailable" &&
      /timed out/.test(error.message),
  );
});

test("audio shorter than 0.1 s returns an empty transcript without uploading", async () => {
  const { calls, fetch } = fakeFetch();
  assert.equal(MIN_SPEECH_SAMPLES, 1_600);
  assert.equal(
    await transcribeWithOpenAI({ apiKey: "sk-test", pcm: speech(MIN_SPEECH_SAMPLES - 1), language: "en", fetch }),
    "",
  );
  assert.equal(await transcribeWithOpenAI({ apiKey: "sk-test", pcm: new Float32Array(), language: "en", fetch }), "");
  assert.equal(calls.length, 0);
});

test("oversized audio is too long and never uploaded", async () => {
  const { calls, fetch } = fakeFetch();
  const samples = Math.floor((MAX_UPLOAD_BYTES - 44) / 2) + 1;
  await assert.rejects(
    transcribeWithOpenAI({ apiKey: "sk-test", pcm: new Float32Array(samples), language: "en", fetch }),
    (error: unknown) => error instanceof OpenAITranscriptionError && error.reason === "too-long",
  );
  assert.equal(calls.length, 0);
});

test("implausible keys are a missing key and never uploaded", async () => {
  const { calls, fetch } = fakeFetch();
  for (const apiKey of ["", "sk with space", "https://example.com/key", "sk-\n", "sk-ключ", "x".repeat(4097)]) {
    await assert.rejects(
      transcribeWithOpenAI({ apiKey, pcm: speech(), language: "en", fetch }),
      (error: unknown) => error instanceof OpenAITranscriptionError && error.reason === "missing-key",
      JSON.stringify(apiKey.slice(0, 30)),
    );
  }
  assert.equal(calls.length, 0);
});

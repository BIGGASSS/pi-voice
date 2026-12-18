# Pi Voice

Speech-to-text dictation for Pi, powered by OpenAI.

Press a keyboard shortcut, talk, and the resulting transcript will be put directly into your chat. Choose between an OpenAI API key and your ChatGPT plan through OpenAI Codex.

## Install

Install the npm package:

```bash
pi install npm:@earendil-works/pi-voice
```

If you prefer being on the development tip, you can install from GitHub:

```bash
pi install ssh://git@github.com/earendil-works/pi-voice
```

## Transcription provider

Choose a provider during setup or in **/voice-settings → Transcription provider**. Existing API-key installations keep their current billing path. Pi Voice saves only the choice, not the credentials, and never falls back to the other provider.

### OpenAI Codex (ChatGPT)

Run `/login openai-codex` in Pi, sign in with ChatGPT, and choose **OpenAI Codex (ChatGPT)**. Pi manages the OAuth credentials in its own `auth.json` and refreshes them as needed. No Codex CLI installation, separate Codex login, or API key is required.

Pi Voice uses the same [dictation endpoint as Codex](https://github.com/openai/codex/blob/1b58a74538347fdf54e7cbe6f85000fbfb78551b/codex-rs/backend-client/src/client.rs#L514-L548). Access depends on your ChatGPT account. Only the recording is uploaded: Codex detects the language automatically and receives no dictionary hints. The language setting still controls local filler-word removal. Dictionary replacements and optional post-processing work with both providers.

### OpenAI API key

This provider uses `gpt-transcribe`, following the cloud transcription in [T3 Code](https://github.com/pingdotgg/t3code). Pi Voice looks for:

1. an `openai` API key added with `/login` (or set in `auth.json`, including `!command` keys), then
2. the `OPENAI_API_KEY` environment variable.

A ChatGPT sign-in under `openai` isn't an API key. In that case this provider uses `OPENAI_API_KEY` instead. The same applies when Pi's `openai` provider points at a custom endpoint, such as a gateway, or its endpoint can't be confirmed: that key is never sent to OpenAI. Transcription is billed to that OpenAI API account.

**Privacy (both providers):** each recording is uploaded to OpenAI when you stop recording. Nothing is sent while you are still speaking or after you cancel with `Esc`.

## Usage

The extension registers:

- a configurable terminal shortcut (`Ctrl+Alt+Z` by default) to start and stop recording;
- `/voice-settings` for the transcription provider and sign-in status, language, dictionary, filler-word removal, post-processing, microphone, and shortcut settings.

`/transcribe` remains available as a compatibility alias for `/voice-settings`. The `/voice` command is reserved for a future voice mode.

Press the shortcut while Pi has focus, speak, then press it again. A live level meter appears above the editor while recording. `Esc` cancels recording or an in-flight upload. The recording is uploaded once as 16 kHz mono WAV and the transcript is inserted at the editor cursor. Pi Voice limits uploads to 25 MB (about 13 minutes). Requests time out after two minutes. The shortcut is a Pi terminal binding, not a global OS hotkey.

The first press runs a short setup: choose a cloud transcription provider, choose a language, and try a recording.

### Transcription language

With an API key, choose **Detect automatically** or one of the languages OpenAI accepts as an explicit hint. A fixed language usually improves accuracy. Automatic detection also handles languages that aren't listed.

### Dictionary

**Dictionary** in `/voice-settings` opens an editor with one entry per line:

```
Kubernetes
Pi Voice: pie voice, pi voys
```

With an API key, every term is sent to OpenAI as a recognition keyword. With either provider, spellings after the colon are replaced with the term in the transcript, matching whole words regardless of case. Each spelling may be up to 50 characters. You can add up to 100 terms with up to 8 replacements each.

### Filler words

**Remove filler words** is on by default. It strips hesitations such as "uh", "hmm", and "ehm". Lines without filler words, such as dictated code, are left untouched. "um", "ah", and "eh" are only removed when the transcription language is English, because they are real words in other languages.

## Upgrading from pi-transcribe

It's recommended to install Pi Voice via NPM. If you have an older install of pi-transcribe uninstall it via:

```bash
pi remove git:github.com/earendil-works/pi-transcribe
```

If you installed it into a project with `-l`, run `pi remove -l git:github.com/earendil-works/pi-transcribe` from that project instead. Then install Pi Voice with:

```bash
pi install npm:@earendil-works/pi-voice
```

Settings from the earlier local-model versions are upgraded automatically. Your shortcut, microphone, language (when OpenAI supports it), and post-processing are kept. Downloaded local models are no longer used and can be deleted.

## Optional transcript correction

LLM post-processing is **off by default**. In `/voice-settings` → **Post-processing**, choose a specific reasoning-capable LLM from your available Pi providers and a **Reasoning level**, then enable correction. An explicit non-off reasoning level is required: there is no implicit default or inherited session level. The picker offers only levels supported by the chosen model (`minimal`, `low`, `medium`, `high`, and, where supported, `xhigh` or `max`). These selections are independent of—and never change—the main session model or thinking level.

**When enabled, transcript text is also sent to the chosen provider and may cost money.** Leave post-processing disabled to keep Pi Voice from sending transcripts to an LLM. Dictionary spellings are applied again after correction.

The default prompt conservatively fixes ASR typos and punctuation, preserving meaning and the original language. It tells the LLM not to answer or execute dictated commands and to return only the corrected transcript. Use **Edit correction prompt** to edit the full prompt, or **Reset correction prompt** to restore the default. Review corrected text before submitting it: LLMs can make mistakes.

Correction runs after OpenAI transcription finishes and before text is pasted into the editor. Afterward, the original transcript is shown separately in the chat area for comparison; only the final text is inserted into the editor. The original is UI-only and is not added to the model conversation. The Try it preview shows both versions as well. `Esc` cancels both stages. If the LLM is unavailable, fails, returns empty/incomplete output, or takes longer than 30 seconds, Pi Voice warns and keeps the original transcript instead.

Higher reasoning levels can increase latency and cost; correction still has the same 30-second timeout. Switching correction models preserves a supported reasoning level. If the level is incompatible, an enabled configuration requires you to choose a new level before saving the switch; while disabled, the level is cleared and must be chosen before enabling. Canceling enable or an enabled model switch leaves the previous configuration unchanged.

Changes save immediately in Pi's agent settings directory (`~/.pi/agent/pi-voice.json` by default). The chosen LLM, reasoning level, and prompt are retained when correction is disabled. Existing enabled configurations without a valid explicit reasoning level load disabled with a warning, preserving the model and prompt: choose **Reasoning level** and re-enable correction. Other older configurations remain disabled until you opt in.

## Developing & Building Pi Voice

To develop or run it from a checkout:

```bash
git clone git@github.com:earendil-works/pi-voice.git
cd pi-voice
npm install --ignore-scripts
pi -e .
```

If you want to be able to re-run onboarding you can enable the debug env var when starting Pi. This enables the `/voice-onboarding` command.

```bash
PI_VOICE_DEBUG=1 pi -e /absolute/path/to/pi-voice
```

Run `/voice-onboarding` to replay setup. Canceling before choosing a language leaves the current configuration unchanged.

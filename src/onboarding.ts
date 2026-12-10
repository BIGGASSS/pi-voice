import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { testMicrophonePermission } from "./audio.js";
import { chooseTranscriptionLanguage } from "./language-picker.js";
import { chooseMicrophone, microphonesEqual } from "./microphone-picker.js";
import { OPENAI_TRANSCRIPTION_MODEL } from "./openai-transcription.js";
import { defaultSettings, writeSettings, type TranscribeSettings } from "./settings.js";
import { DEFAULT_SHORTCUT } from "./shortcut-core.js";
import { createShortcutPicker } from "./shortcuts.js";
import { resolveOpenAIApiKey, type ApiKeyResolution } from "./transcriber.js";
import { tryVoice } from "./try-it.js";
import { SingleSelectPicker, type SingleSelectChoice } from "./ui-components.js";

function requireTui(ctx: ExtensionContext): boolean {
  if (ctx.mode === "tui") return true;
  ctx.ui.notify("Pi Voice configuration requires the interactive TUI", "error");
  return false;
}

type ConsentChoice = "continue" | "recheck";

function keyStatus(key: ApiKeyResolution): string {
  if (key.ok) {
    return key.source === "env"
      ? "✓ Using the OPENAI_API_KEY environment variable."
      : "✓ Using Pi's OpenAI credential.";
  }
  return `✗ ${key.error.message}`;
}

/** Step 1: say plainly that audio leaves the machine, and which key pays for it. */
async function confirmCloudTranscription(ctx: ExtensionContext): Promise<boolean> {
  while (true) {
    const key = await resolveOpenAIApiKey(ctx.modelRegistry);
    const choices: SingleSelectChoice<ConsentChoice>[] = [
      {
        value: "continue",
        label: "Continue",
        description: key.ok
          ? "Choose a transcription language, then try a recording"
          : "Set up the rest now and add a key before your first recording",
      },
      ...(key.ok ? [] : [{
        value: "recheck" as const,
        label: "Check the API key again",
        description: "After /login in another Pi session, or after changing auth.json",
      }]),
    ];
    const choice = await ctx.ui.custom<ConsentChoice | undefined>((tui, theme, keybindings, done) =>
      new SingleSelectPicker(
        tui,
        theme,
        keybindings,
        choices,
        undefined,
        {
          title: "Pi Voice setup · 1 of 3 · Transcribe with OpenAI",
          subtitle:
            `Recordings are uploaded to OpenAI (${OPENAI_TRANSCRIPTION_MODEL}) when you stop recording, ` +
            `and usage is billed to your OpenAI API account.\n${keyStatus(key)}`,
          cancelLabel: "exit",
        },
        done,
      ),
    );
    if (choice === "continue") return true;
    if (choice !== "recheck") return false;
  }
}

async function chooseOnboardingShortcut(
  ctx: ExtensionContext,
  current: string,
): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>((tui, theme, keybindings, done) =>
    createShortcutPicker(tui, theme, keybindings, current, done),
  );
}

async function saveOnboardingSettings(
  ctx: ExtensionContext,
  settings: TranscribeSettings,
): Promise<boolean> {
  try {
    await writeSettings(settings);
    return true;
  } catch (error) {
    ctx.ui.notify(
      `Could not save settings: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return false;
  }
}

/** The Try it step, with its shortcut, microphone, and language adjustments looping back into it. */
async function finishOnboarding(
  ctx: ExtensionContext,
  initial: TranscribeSettings,
): Promise<TranscribeSettings> {
  let configured = initial;
  while (true) {
    const result = await tryVoice(ctx, configured);
    let updated: TranscribeSettings | undefined;
    if (result?.action === "language") {
      const transcriptionLanguage = await chooseTranscriptionLanguage(
        ctx,
        configured.transcriptionLanguage,
      );
      if (transcriptionLanguage && transcriptionLanguage !== configured.transcriptionLanguage) {
        updated = { ...configured, transcriptionLanguage };
      }
    } else if (result?.action === "shortcut") {
      const shortcut = await chooseOnboardingShortcut(ctx, configured.shortcut);
      if (shortcut && shortcut !== configured.shortcut) updated = { ...configured, shortcut };
    } else if (result?.action === "microphone") {
      const permission = await testMicrophonePermission();
      const microphone = await chooseMicrophone(ctx, configured.microphone, permission);
      if (microphone && !microphonesEqual(microphone, configured.microphone)) {
        updated = { ...configured, microphone };
      }
    } else {
      return configured;
    }
    if (updated && await saveOnboardingSettings(ctx, updated)) configured = updated;
  }
}

/**
 * Consent, language, then Try it. Settings are written once a language is
 * chosen; `previous` keeps the other preferences when onboarding is replayed.
 */
export async function runOnboarding(
  ctx: ExtensionContext,
  shortcut = DEFAULT_SHORTCUT,
  previous?: TranscribeSettings,
): Promise<TranscribeSettings | undefined> {
  if (!requireTui(ctx)) return undefined;
  if (!await confirmCloudTranscription(ctx)) return undefined;

  const transcriptionLanguage = await chooseTranscriptionLanguage(
    ctx,
    previous?.transcriptionLanguage ?? "auto",
    { title: "Pi Voice setup · 2 of 3 · Transcription language", cancelLabel: "exit" },
  );
  if (!transcriptionLanguage) return undefined;

  const configured = defaultSettings({ ...previous, shortcut, transcriptionLanguage });
  if (!await saveOnboardingSettings(ctx, configured)) return undefined;
  return finishOnboarding(ctx, configured);
}

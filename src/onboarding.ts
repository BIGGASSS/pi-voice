import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { testMicrophonePermission } from "./audio.js";
import { chooseTranscriptionLanguage } from "./language-picker.js";
import { chooseMicrophone, microphonesEqual } from "./microphone-picker.js";
import { chooseTranscriptionProvider } from "./provider-picker.js";
import { defaultSettings, writeSettings, type TranscribeSettings } from "./settings.js";
import { DEFAULT_SHORTCUT } from "./shortcut-core.js";
import { createShortcutPicker } from "./shortcuts.js";
import { tryVoice } from "./try-it.js";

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
        { provider: configured.transcriptionProvider },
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
  const transcriptionProvider = await chooseTranscriptionProvider(
    ctx, previous?.transcriptionProvider, "Pi Voice setup · 1 of 3 · Transcribe with OpenAI",
  );
  if (!transcriptionProvider) return undefined;

  const transcriptionLanguage = await chooseTranscriptionLanguage(
    ctx,
    previous?.transcriptionLanguage ?? "auto",
    { title: "Pi Voice setup · 2 of 3 · Transcription language", cancelLabel: "exit", provider: transcriptionProvider },
  );
  if (!transcriptionLanguage) return undefined;

  const configured = defaultSettings({ ...previous, shortcut, transcriptionProvider, transcriptionLanguage });
  if (!await saveOnboardingSettings(ctx, configured)) return undefined;
  return finishOnboarding(ctx, configured);
}

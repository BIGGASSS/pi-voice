import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { testMicrophonePermission } from "./audio.js";
import {
  dictionarySummary,
  formatDictionary,
  parseDictionary,
} from "./dictionary.js";
import { chooseTranscriptionLanguage, CODEX_LANGUAGE_HELP } from "./language-picker.js";
import { transcriptionLanguageSummary } from "./languages.js";
import {
  chooseMicrophone,
  microphonePermissionSummary,
  microphonesEqual,
  microphoneSummary,
  type MicrophonePermission,
} from "./microphone-picker.js";
import { chooseTranscriptionProvider, PROVIDER_LABELS } from "./provider-picker.js";
import { postProcessingSummary, showPostProcessingMenu } from "./post-processing-menu.js";
import { writeSettings, type TranscribeSettings } from "./settings.js";
import { displayShortcut } from "./shortcut-core.js";
import { createShortcutPicker } from "./shortcuts.js";
import { resolveTranscriptionAuth, type TranscriptionAuth } from "./transcriber.js";
import {
  padToWidth,
  SingleSelectPicker,
  type SingleSelectChoice,
} from "./ui-components.js";

const MACOS_MICROPHONE_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const SETTINGS_LABEL_WIDTH = 25;
// Text padding (2), cursor gutter (2), label column, and its gap (2).
const SETTINGS_ROW_OVERHEAD = SETTINGS_LABEL_WIDTH + 6;

type SettingsAction =
  | "provider"
  | "transcription-language"
  | "dictionary"
  | "filler-words"
  | "post-processing"
  | "microphone"
  | "shortcut";

type SettingsHomeChoice = SingleSelectChoice<SettingsAction> & {
  summary: string;
  /** Render the summary in the error color. */
  alert?: boolean;
};

async function saveUpdatedSettings(
  ctx: ExtensionContext,
  configured: TranscribeSettings,
  updated: TranscribeSettings,
  successMessage?: string,
): Promise<boolean> {
  try {
    await writeSettings(updated);
    Object.assign(configured, updated);
    if (successMessage) ctx.ui.notify(successMessage, "info");
    return true;
  } catch (error) {
    ctx.ui.notify(
      `Could not save settings: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return false;
  }
}

function settingsHomeChoices(
  configured: TranscribeSettings,
  permission: MicrophonePermission,
  auth: TranscriptionAuth,
): SettingsHomeChoice[] {
  const codex = configured.transcriptionProvider === "openai-codex";
  const provider = PROVIDER_LABELS[configured.transcriptionProvider];
  const choices: SettingsHomeChoice[] = [
    {
      value: "provider",
      label: "Transcription provider",
      summary: auth.ok ? `✓ ${auth.source === "env" ? "OPENAI_API_KEY" : provider}` : `✗ ${provider}`,
      alert: !auth.ok,
      description: auth.ok ? "Choose between OpenAI API billing and your ChatGPT plan" : auth.error.message,
    },
    {
      value: "transcription-language",
      label: "Transcription language",
      summary: transcriptionLanguageSummary(configured.transcriptionLanguage),
      description: codex
        ? CODEX_LANGUAGE_HELP
        : "Language expected in recordings, or automatic detection",
    },
    {
      value: "dictionary",
      label: "Dictionary",
      summary: dictionarySummary(configured.dictionary),
      description: codex
        ? "Replace misheard spellings locally. Codex does not receive dictionary hints."
        : "Names and jargon sent to OpenAI as hints, plus misheard spellings to replace",
    },
    {
      value: "filler-words",
      label: "Remove filler words",
      summary: configured.removeFillerWords ? "On" : "Off",
      description: "Remove hesitations such as \"uh\" and \"hmm\" from transcripts",
    },
  ];

  choices.push(
    {
      value: "post-processing",
      label: "Post-processing",
      summary: postProcessingSummary(configured.postProcessing),
      description: "Optional LLM correction: sends transcripts to a chosen provider and may cost money",
    },
    {
      value: "microphone",
      label: "Microphone",
      // A permission problem replaces the device summary so it is visible
      // from the home screen; selecting the row then goes straight to the
      // System Settings fix.
      ...(permission.status === "denied" && process.platform === "darwin"
        ? {
            summary: "✗ Access denied",
            alert: true,
            description: "Grant microphone access to the terminal application running Pi",
          }
        : {
            summary: microphoneSummary(configured.microphone),
            description: "Input device used for dictation",
          }),
    },
    {
      value: "shortcut",
      label: "Shortcut",
      summary: displayShortcut(configured.shortcut),
      description: "Terminal shortcut that starts and stops microphone dictation",
    },
  );

  return choices;
}

async function showSettingsHome(
  ctx: ExtensionContext,
  configured: TranscribeSettings,
  permission: MicrophonePermission,
  auth: TranscriptionAuth,
): Promise<SettingsAction | undefined> {
  return ctx.ui.custom<SettingsAction | undefined>((tui, theme, keybindings, done) => {
    const choices = settingsHomeChoices(configured, permission, auth);
    const rows = new Map(choices.map((choice) => [choice.value, choice]));
    return new SingleSelectPicker(
      tui,
      theme,
      keybindings,
      choices,
      undefined,
      {
        title: "Pi Voice settings",
        cancelLabel: "close",
        renderLabel: (choice, active, width) => {
          const row = rows.get(choice.value);
          const labelText = padToWidth(choice.label, SETTINGS_LABEL_WIDTH);
          const label = active ? theme.fg("accent", labelText) : labelText;
          // Long summaries (language lists, microphone names) truncate so
          // they never wrap the row and break the column layout.
          const summary = truncateToWidth(
            row?.summary ?? "",
            Math.max(12, width - SETTINGS_ROW_OVERHEAD),
            "…",
          );
          const value = row?.alert
            ? theme.fg("error", summary)
            : theme.fg("dim", summary);
          return `${label}  ${value}`;
        },
      },
      done,
    );
  });
}

async function editDictionary(
  ctx: ExtensionContext,
  configured: TranscribeSettings,
): Promise<TranscribeSettings["dictionary"] | undefined> {
  const edited = await ctx.ui.editor("Pi Voice dictionary", formatDictionary(configured.dictionary));
  if (edited === undefined) return undefined;
  const { entries, dropped } = parseDictionary(edited);
  if (dropped > 0) {
    ctx.ui.notify(
      `Skipped ${dropped} duplicate, overlong, or excess ${dropped === 1 ? "spelling" : "spellings"}`,
      "warning",
    );
  }
  return entries;
}

async function chooseShortcut(
  ctx: ExtensionContext,
  current: string,
): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>((tui, theme, keybindings, done) =>
    createShortcutPicker(tui, theme, keybindings, current, done),
  );
}

export async function openMacOSMicrophoneSettings(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  if (process.platform !== "darwin") return;
  const result = await pi.exec("open", [MACOS_MICROPHONE_SETTINGS_URL]);
  if (result.code === 0) {
    ctx.ui.notify(
      "Enable microphone access for your terminal app, then return to Pi and try recording. A terminal restart may be required.",
      "info",
    );
  } else {
    ctx.ui.notify(
      "Could not open System Settings. Open Privacy & Security → Microphone manually.",
      "error",
    );
  }
}

export async function offerMacOSPermissionHelp(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  if (process.platform !== "darwin") return;
  const openSettings = await ctx.ui.confirm(
    "Microphone access",
    "Microphone capture failed. Open macOS Privacy & Security → Microphone settings?",
  );
  if (openSettings) await openMacOSMicrophoneSettings(pi, ctx);
}

export async function showSettingsMenu(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  configured: TranscribeSettings,
  registeredShortcut: string,
): Promise<boolean> {
  if (ctx.mode !== "tui") {
    ctx.ui.notify("Pi Voice settings require the interactive TUI", "error");
    return false;
  }

  let reload = configured.shortcut !== registeredShortcut;
  // Checked on open and refreshed whenever the Microphone row is activated,
  // where access problems are surfaced and fixed.
  let [permission, auth] = await Promise.all([
    testMicrophonePermission(),
    resolveTranscriptionAuth(ctx.modelRegistry, configured.transcriptionProvider),
  ]);
  while (true) {
    const action = await showSettingsHome(ctx, configured, permission, auth);
    if (!action) return reload;

    if (action === "provider") {
      const transcriptionProvider = await chooseTranscriptionProvider(ctx, configured.transcriptionProvider);
      if (!transcriptionProvider) continue;
      if (transcriptionProvider !== configured.transcriptionProvider) {
        await saveUpdatedSettings(ctx, configured, { ...configured, transcriptionProvider });
      }
      auth = await resolveTranscriptionAuth(ctx.modelRegistry, configured.transcriptionProvider);
      continue;
    }

    if (action === "transcription-language") {
      const transcriptionLanguage = await chooseTranscriptionLanguage(
        ctx,
        configured.transcriptionLanguage,
        { provider: configured.transcriptionProvider },
      );
      if (
        !transcriptionLanguage ||
        transcriptionLanguage === configured.transcriptionLanguage
      ) {
        continue;
      }
      await saveUpdatedSettings(
        ctx,
        configured,
        { ...configured, transcriptionLanguage },
        `Transcription language saved as ${transcriptionLanguageSummary(transcriptionLanguage)}`,
      );
      continue;
    }

    if (action === "dictionary") {
      const dictionary = await editDictionary(ctx, configured);
      if (!dictionary) continue;
      await saveUpdatedSettings(
        ctx,
        configured,
        { ...configured, dictionary },
        dictionary.length ? `Dictionary saved (${dictionarySummary(dictionary)})` : "Dictionary cleared",
      );
      continue;
    }

    if (action === "filler-words") {
      const removeFillerWords = !configured.removeFillerWords;
      await saveUpdatedSettings(
        ctx,
        configured,
        { ...configured, removeFillerWords },
        `Filler word removal ${removeFillerWords ? "enabled" : "disabled"}`,
      );
      continue;
    }

    if (action === "post-processing") {
      await showPostProcessingMenu(ctx, configured, (postProcessing, message) =>
        saveUpdatedSettings(ctx, configured, { ...configured, postProcessing }, message),
      );
      continue;
    }

    if (action === "microphone") {
      permission = await testMicrophonePermission();
      if (permission.status === "denied" && process.platform === "darwin") {
        // Choosing a device is pointless while capture is blocked; go
        // straight to the fix.
        await openMacOSMicrophoneSettings(pi, ctx);
        continue;
      }
      const microphone = await chooseMicrophone(ctx, configured.microphone, permission);
      if (!microphone || microphonesEqual(microphone, configured.microphone)) continue;
      const summary = microphoneSummary(microphone);
      await saveUpdatedSettings(
        ctx,
        configured,
        { ...configured, microphone },
        `Microphone saved as ${summary}`,
      );
      continue;
    }

    if (action === "shortcut") {
      const shortcut = await chooseShortcut(ctx, configured.shortcut);
      if (!shortcut || shortcut === configured.shortcut) continue;
      const saved = await saveUpdatedSettings(ctx, configured, {
        ...configured,
        shortcut,
      });
      if (saved) {
        reload = configured.shortcut !== registeredShortcut;
        ctx.ui.notify(
          `Shortcut saved as ${displayShortcut(shortcut)}. It will apply when settings close; other open Pi processes must be reloaded separately.`,
          "info",
        );
      }
    }
  }
}

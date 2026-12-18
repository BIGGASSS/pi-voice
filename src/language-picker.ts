import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  displayLanguage,
  OPENAI_TRANSCRIPTION_LANGUAGES,
  type TranscriptionLanguage,
} from "./languages.js";
import type { TranscriptionProvider } from "./settings.js";
import { SingleSelectPicker, type SingleSelectChoice } from "./ui-components.js";

export const CODEX_LANGUAGE_HELP =
  "Codex detects the language automatically. This setting only affects local filler-word removal.";

export function transcriptionLanguageChoices(): SingleSelectChoice<TranscriptionLanguage>[] {
  return [
    {
      value: "auto",
      label: "Detect automatically",
      description: "OpenAI detects the spoken language, including languages not listed here",
    },
    ...OPENAI_TRANSCRIPTION_LANGUAGES
      .map((code) => ({ value: code, label: displayLanguage(code) }))
      .sort((left, right) => left.label.localeCompare(right.label)),
  ];
}

export async function chooseTranscriptionLanguage(
  ctx: ExtensionContext,
  current: TranscriptionLanguage,
  options: { title?: string; subtitle?: string; cancelLabel?: string; provider?: TranscriptionProvider } = {},
): Promise<TranscriptionLanguage | undefined> {
  return ctx.ui.custom<TranscriptionLanguage | undefined>((tui, theme, keybindings, done) =>
    new SingleSelectPicker(
      tui,
      theme,
      keybindings,
      transcriptionLanguageChoices(),
      current,
      {
        title: options.title ?? "Transcription language",
        subtitle:
          options.subtitle ??
          (options.provider === "openai-codex"
            ? CODEX_LANGUAGE_HELP
            : "A fixed language improves accuracy; automatic detection handles mixed or other languages."),
        searchable: true,
        cancelLabel: options.cancelLabel ?? "back",
      },
      done,
    ),
  );
}

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  displayLanguage,
  OPENAI_TRANSCRIPTION_LANGUAGES,
  type TranscriptionLanguage,
} from "./languages.js";
import { SingleSelectPicker, type SingleSelectChoice } from "./ui-components.js";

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
  options: { title?: string; subtitle?: string; cancelLabel?: string } = {},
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
          "A fixed language improves accuracy; automatic detection handles mixed or other languages.",
        searchable: true,
        cancelLabel: options.cancelLabel ?? "back",
      },
      done,
    ),
  );
}

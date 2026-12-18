import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { OPENAI_TRANSCRIPTION_MODEL } from "./openai-transcription.js";
import type { TranscriptionProvider } from "./settings.js";
import { resolveOpenAIApiKey } from "./transcriber.js";
import { SingleSelectPicker, type SingleSelectChoice } from "./ui-components.js";

export const PROVIDER_LABELS = {
  openai: "OpenAI API key",
  "openai-codex": "OpenAI Codex (ChatGPT)",
};

export async function chooseTranscriptionProvider(
  ctx: ExtensionContext,
  current?: TranscriptionProvider,
  setupTitle?: string,
): Promise<TranscriptionProvider | undefined> {
  if (ctx.mode !== "tui") {
    ctx.ui.notify("Pi Voice configuration requires the interactive TUI", "error");
    return undefined;
  }
  let keyHelp = "Use Pi's OpenAI API key or OPENAI_API_KEY.";
  if (setupTitle && current !== "openai-codex") {
    const key = await resolveOpenAIApiKey(ctx.modelRegistry);
    keyHelp = !key.ok ? `✗ ${key.error.message}` : key.source === "env"
      ? "✓ Using the OPENAI_API_KEY environment variable."
      : "✓ Using Pi's OpenAI credential.";
  }
  const choices: SingleSelectChoice<TranscriptionProvider>[] = [
    {
      value: "openai",
      label: PROVIDER_LABELS.openai,
      description: `Usage of ${OPENAI_TRANSCRIPTION_MODEL} is billed to your OpenAI API account.\n${keyHelp}`,
    },
    {
      value: "openai-codex",
      label: PROVIDER_LABELS["openai-codex"],
      description: "Use your ChatGPT plan. Sign in with /login openai-codex in Pi.\nCodex detects the language automatically and receives no dictionary hints.",
    },
  ];
  return ctx.ui.custom<TranscriptionProvider | undefined>((tui, theme, keybindings, done) =>
    new SingleSelectPicker(tui, theme, keybindings, choices, current, {
      title: setupTitle ?? "Transcription provider",
      subtitle: "Recordings are uploaded to OpenAI when you stop. Choose an account.",
      cancelLabel: setupTitle ? "exit" : "back",
    }, done),
  );
}

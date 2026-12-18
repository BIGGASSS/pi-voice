import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { normalizeDictionary, type DictionaryEntry } from "./dictionary.js";
import {
  normalizeTranscriptionLanguage,
  type TranscriptionLanguage,
} from "./languages.js";
import { DEFAULT_SHORTCUT, normalizeShortcut } from "./shortcut-core.js";
import { legacySettingsPath, settingsPath } from "./settings-path.js";
import {
  validatePostProcessingSettings,
  type PostProcessingSettings,
} from "./post-processing-settings.js";

export {
  DEFAULT_POST_PROCESSING_PROMPT,
  defaultPostProcessingSettings,
  type PostProcessingReasoningLevel,
  type PostProcessingSettings,
} from "./post-processing-settings.js";
export type { DictionaryEntry } from "./dictionary.js";
export type { TranscriptionLanguage } from "./languages.js";

const SETTINGS_VERSION = 2;

export type MicrophoneSetting =
  | { type: "system-default" }
  | { type: "device"; name: string; occurrence: number };

export const DEFAULT_MICROPHONE: MicrophoneSetting = { type: "system-default" };

export type TranscriptionProvider = "openai" | "openai-codex";

export type TranscribeSettings = {
  version: 2;
  shortcut: string;
  transcriptionProvider: TranscriptionProvider;
  transcriptionLanguage: TranscriptionLanguage;
  microphone: MicrophoneSetting;
  dictionary: DictionaryEntry[];
  removeFillerWords: boolean;
  postProcessing: PostProcessingSettings;
};

type SettingsReadResult = {
  settings?: TranscribeSettings;
  warning?: string;
  /** Settings were saved by the local-model version, which never uploaded audio. */
  migratedFromLocal?: boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateMicrophone(value: unknown): MicrophoneSetting | undefined {
  if (!isObject(value)) return undefined;
  if (value.type === "system-default") return { type: "system-default" };
  if (
    value.type !== "device" ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    !Number.isInteger(value.occurrence) ||
    (value.occurrence as number) < 0
  ) {
    return undefined;
  }
  return { type: "device", name: value.name, occurrence: value.occurrence as number };
}

/** Version 1 stored a local model; its shortcut, language, microphone, and correction carry over. */
function validateSettings(value: unknown): TranscribeSettings | undefined {
  if (!isObject(value) || (value.version !== 1 && value.version !== SETTINGS_VERSION)) {
    return undefined;
  }
  const shortcut =
    typeof value.shortcut === "string" ? normalizeShortcut(value.shortcut) : undefined;
  const microphone = validateMicrophone(value.microphone);
  if (!shortcut || !microphone) return undefined;
  // Existing settings used the API key. Never silently bill it for an unknown provider.
  const provider = value.transcriptionProvider;
  if (provider !== undefined && provider !== "openai" && provider !== "openai-codex") return undefined;
  return {
    version: SETTINGS_VERSION,
    shortcut,
    transcriptionProvider: provider ?? "openai",
    transcriptionLanguage: normalizeTranscriptionLanguage(value.transcriptionLanguage),
    microphone,
    dictionary: normalizeDictionary(value.dictionary),
    removeFillerWords:
      typeof value.removeFillerWords === "boolean" ? value.removeFillerWords : true,
    postProcessing: validatePostProcessingSettings(value.postProcessing),
  };
}

async function readSettingsFile(path: string): Promise<SettingsReadResult> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    const settings = validateSettings(parsed);
    if (!settings) return { warning: `Invalid settings in ${path}; configuration is required.` };
    const needsReasoning =
      isObject(parsed) &&
      isObject(parsed.postProcessing) &&
      parsed.postProcessing.enabled === true &&
      settings.postProcessing.model !== undefined &&
      settings.postProcessing.reasoning === undefined;
    return {
      settings,
      ...(isObject(parsed) && parsed.version === 1 ? { migratedFromLocal: true } : {}),
      ...(needsReasoning ? {
        warning: "Post-processing is disabled: choose a required reasoning level in /voice-settings → Post-processing, then enable it again. Your model and prompt have been kept.",
      } : {}),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    return {
      warning: `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function readSettings(): Promise<SettingsReadResult> {
  const currentPath = settingsPath();
  const current = await readSettingsFile(currentPath);
  if (current.settings || current.warning) return current;

  const legacyPath = legacySettingsPath();
  const legacy = await readSettingsFile(legacyPath);
  // Local-model settings are saved only after the user agrees to cloud transcription.
  if (!legacy.settings || legacy.migratedFromLocal) return legacy;

  try {
    await writeSettings(legacy.settings);
    await unlink(legacyPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    return legacy;
  } catch (error) {
    return {
      settings: legacy.settings,
      migratedFromLocal: legacy.migratedFromLocal,
      warning: `Loaded legacy settings from ${legacyPath}, but could not migrate them to ${currentPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function writeSettings(settings: TranscribeSettings): Promise<void> {
  const path = settingsPath();
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  const content = `${JSON.stringify(settings, null, 2)}\n`;

  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export function defaultSettings(
  options: Partial<Omit<TranscribeSettings, "version">> = {},
): TranscribeSettings {
  return {
    version: SETTINGS_VERSION,
    shortcut: options.shortcut ?? DEFAULT_SHORTCUT,
    transcriptionProvider: options.transcriptionProvider ?? "openai",
    transcriptionLanguage: normalizeTranscriptionLanguage(options.transcriptionLanguage),
    microphone: { ...(options.microphone ?? DEFAULT_MICROPHONE) },
    dictionary: normalizeDictionary(options.dictionary ?? []),
    removeFillerWords: options.removeFillerWords ?? true,
    postProcessing: validatePostProcessingSettings(options.postProcessing),
  };
}

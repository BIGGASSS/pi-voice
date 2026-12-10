import { CAPTURE_SAMPLE_RATE } from "./audio-constants.js";
import type { MicrophoneSetting, TranscribeSettings } from "./settings.js";
import type { Transcriber } from "./transcriber.js";

export type DictationCapture = {
  onFrame?: (frame: Int16Array) => void;
  start(): void;
  stop(): Promise<{ pcm: Float32Array }>;
};
export type DictationResult = {
  text: string;
  /** Transcript before LLM correction, retained only when post-processing was attempted. */
  originalText?: string;
  speechSeconds: number;
  transcribeSeconds: number;
};
export type DictationState =
  | { phase: "idle" | "starting" | "listening" | "transcribing" | "post-processing" | "cancelling" | "disposed" }
  | { phase: "result"; result: DictationResult }
  | { phase: "error"; stage: "capture" | "transcription"; cause: unknown };
export type DictationControllerOptions = {
  createCapture: (microphone: MicrophoneSetting) => DictationCapture;
  transcribe: Transcriber;
  now?: () => number;
  onChange?: (state: DictationState) => void;
  onFrame?: (frame: Int16Array) => void;
  postProcess?: (text: string, settings: TranscribeSettings, signal: AbortSignal) => Promise<string>;
};
type Take = {
  settings: TranscribeSettings;
  abort: AbortController;
  capture?: DictationCapture;
  stopping?: Promise<{ pcm: Float32Array }>;
  submission?: Promise<DictationResult | undefined>;
};

const BUSY_PHASES: readonly DictationState["phase"][] = [
  "listening", "transcribing", "post-processing", "cancelling",
];

/** Owns one capture → upload → correction lifecycle at a time. */
export class DictationController {
  private current: DictationState = { phase: "idle" };
  private take: Take | undefined;
  private disposed = false;
  private cleanup: Promise<void> = Promise.resolve();
  private starting: Promise<void> | undefined;
  private startedAt = 0;
  private readonly now: () => number;

  constructor(private readonly options: DictationControllerOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  get state(): DictationState { return this.current; }
  get elapsedMs(): number { return Math.max(0, this.now() - this.startedAt); }

  private setState(state: DictationState): void {
    if (this.disposed) return;
    this.current = state;
    // Presentation must not strand the take or drop recorded audio.
    try { this.options.onChange?.(this.current); } catch { /* UI owns rendering errors. */ }
  }

  start(settings: TranscribeSettings): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.current.phase === "starting") return this.starting ?? Promise.resolve();
    if (BUSY_PHASES.includes(this.current.phase)) return Promise.resolve();
    const take: Take = { settings, abort: new AbortController() };
    this.take = take;
    this.setState({ phase: "starting" });
    const work = this.cleanup.then(() => {
      if (this.disposed || this.take !== take) return;
      try {
        const capture = this.options.createCapture(settings.microphone);
        capture.onFrame = (frame) => {
          if (this.disposed || this.take !== take || take.abort.signal.aborted) return;
          try { this.options.onFrame?.(frame); } catch { /* Audio is still recorded. */ }
        };
        capture.start();
        take.capture = capture;
        this.startedAt = this.now();
        this.setState({ phase: "listening" });
      } catch (cause) {
        this.take = undefined;
        this.setState({ phase: "error", stage: "capture", cause });
      }
    });
    this.starting = work;
    return work;
  }

  private stopCapture(take: Take): Promise<{ pcm: Float32Array }> {
    if (take.stopping) return take.stopping;
    const capture = take.capture;
    take.capture = undefined;
    if (!capture) return Promise.resolve({ pcm: new Float32Array() });
    capture.onFrame = undefined;
    // Normalize synchronous failures too; native implementations normally reject.
    try { take.stopping = capture.stop(); }
    catch (error) { take.stopping = Promise.reject(error); }
    return take.stopping;
  }

  stop(): Promise<DictationResult | undefined> {
    const take = this.take;
    if (!take || this.disposed) return Promise.resolve(undefined);
    if (take.submission) return take.submission;
    if (this.current.phase !== "listening") return Promise.resolve(undefined);
    this.setState({ phase: "transcribing" });
    let stage: "capture" | "transcription" = "capture";
    const live = () => !this.disposed && this.take === take && !take.abort.signal.aborted;
    take.submission = this.stopCapture(take).then(async ({ pcm }) => {
      // Cancellation while the native microphone is stopping must never upload.
      if (!live()) return undefined;
      stage = "transcription";
      const uploadedAt = this.now();
      let text = await this.options.transcribe(pcm, take.settings, take.abort.signal);
      if (!live()) return undefined;
      const transcribeSeconds = Math.max(0, (this.now() - uploadedAt) / 1000);
      let originalText: string | undefined;
      if (text.trim() && take.settings.postProcessing.enabled && this.options.postProcess) {
        originalText = text;
        this.setState({ phase: "post-processing" });
        text = await this.options.postProcess(text, take.settings, take.abort.signal);
        if (!live()) return undefined;
      }
      const result: DictationResult = {
        text,
        ...(originalText !== undefined ? { originalText } : {}),
        speechSeconds: pcm.length / CAPTURE_SAMPLE_RATE,
        transcribeSeconds,
      };
      this.take = undefined;
      this.setState({ phase: "result", result });
      return result;
    }).catch((cause: unknown) => {
      if (!live()) return undefined;
      this.take = undefined;
      this.setState({ phase: "error", stage, cause });
      return undefined;
    });
    return take.submission;
  }

  /** Cancel is serialized with capture teardown, so retries never overlap devices. */
  cancel(): Promise<void> {
    const take = this.take;
    this.take = undefined; // Invalidate callbacks before touching native resources.
    if (!take) return this.cleanup;
    take.abort.abort(new Error("Dictation cancelled"));
    this.setState({ phase: "cancelling" });
    const cleanup = Promise.all([
      this.cleanup,
      this.stopCapture(take).catch(() => undefined),
      take.submission,
      this.starting,
    ]).then(() => {
      if (this.cleanup === cleanup) this.setState({ phase: "idle" });
    });
    this.cleanup = cleanup;
    return cleanup;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.current = { phase: "disposed" };
    return this.cancel();
  }
}

import { Deferred } from "./deferred.js";
import type { DictationCapture } from "../src/dictation-controller.js";
import type { TranscribeSettings } from "../src/settings.js";
import type { Transcriber } from "../src/transcriber.js";

export class FakeCapture implements DictationCapture {
  onFrame?: (frame: Int16Array) => void;
  starts = 0;
  stops = 0;
  startError: Error | undefined;
  stopError: Error | undefined;
  stopGate: Deferred<{ pcm: Float32Array }> | undefined;
  pcm = new Float32Array(16000);
  start(): void {
    this.starts++;
    if (this.startError) throw this.startError;
  }
  stop(): Promise<{ pcm: Float32Array }> {
    this.stops++;
    if (this.stopError) return Promise.reject(this.stopError);
    return this.stopGate?.promise ?? Promise.resolve({ pcm: this.pcm });
  }
}

/** One upload: the arguments it received and a gate that settles its result. */
export type TranscribeCall = {
  pcm: Float32Array;
  settings: TranscribeSettings;
  signal: AbortSignal;
  result: Deferred<string>;
};

/** A fake `Transcriber` whose every call is recorded and settled by the test. */
export function fakeTranscriber() {
  const calls: TranscribeCall[] = [];
  const transcribe: Transcriber = (pcm, settings, signal) => {
    const result = new Deferred<string>();
    calls.push({ pcm, settings, signal, result });
    return result.promise;
  };
  return { calls, transcribe };
}

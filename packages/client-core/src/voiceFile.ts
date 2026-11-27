import type { VoiceNote } from "@ownbase/protocol";

// Apart from recording (voice.ts), which only the recorder loads: uploading
// reads this, and it is in the first download.

/** A voice message as the composer sends it: a sound file that carries its `VoiceNote`. */
export interface VoiceFile extends File {
  readonly voice: VoiceNote;
}

export function voiceFile(blob: Blob, name: string, voice: VoiceNote): VoiceFile {
  return Object.assign(new File([blob], name, { type: blob.type }), { voice });
}

export function voiceOf(file: Blob): VoiceNote | null {
  const voice = (file as Partial<VoiceFile>).voice;
  return voice && typeof voice.durationMs === "number" ? voice : null;
}

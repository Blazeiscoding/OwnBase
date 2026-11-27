import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import type { VoiceFile } from "@ownbase/client-core";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import type { VoicePhase } from "./VoiceRecorder.js";

// Recording is now and then, so the recorder loads on the first press.
const VoiceRecorder = lazy(() =>
  import("./VoiceRecorder.js").then((module) => ({ default: module.VoiceRecorder })),
);

/** How far a held finger slides before the recording is thrown away. */
const SLIDE_TO_CANCEL_PX = 64;

/**
 * The composer's voice message (K20): its microphone button and, while one
 * is being made, the recorder above the box. With a mouse or keyboard the
 * button starts and stops recording; on a touchscreen it records while held
 * and throws the recording away when the finger slides off.
 */
export function useVoiceMessage({
  enabled,
  onSend,
  onNote,
}: {
  enabled: boolean;
  onSend: (file: VoiceFile) => boolean;
  onNote: (note: string | null) => void;
}): { button: ReactNode; recorder: ReactNode; discard: () => void } {
  const [voice, setVoice] = useState<{ hold: boolean; stop: boolean } | null>(null);
  const [phase, setPhase] = useState<VoicePhase>("starting");
  const button = useRef<HTMLButtonElement>(null);
  const held = useRef<{ x: number; y: number } | null>(null);
  const skipClick = useRef(false);

  const begin = (hold: boolean) => {
    onNote(null);
    setPhase("starting");
    setVoice({ hold, stop: false });
  };
  const close = (note?: string) => {
    held.current = null;
    setVoice(null);
    onNote(note ?? null);
    // Back to the button, unless focus has gone somewhere of its own accord.
    if (!document.activeElement || document.activeElement === document.body)
      button.current?.focus();
  };
  const letGo = () => setTimeout(() => (skipClick.current = false), 400);
  const recording = voice !== null && phase !== "review";
  const label = recording ? "Stop recording" : "Record a voice message";

  return {
    discard: () => setVoice(null),
    button:
      enabled && "MediaRecorder" in globalThis ? (
        <Tooltip label={label}>
          <button
            ref={button}
            type="button"
            aria-label={label}
            disabled={voice !== null && phase === "review"}
            onPointerDown={(e) => {
              if (e.pointerType !== "touch" || voice) return;
              e.currentTarget.setPointerCapture?.(e.pointerId);
              held.current = { x: e.clientX, y: e.clientY };
              skipClick.current = true;
              begin(true);
            }}
            onPointerMove={(e) => {
              const from = held.current;
              if (!from) return;
              if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLIDE_TO_CANCEL_PX)
                close("Recording discarded.");
            }}
            onPointerUp={() => {
              if (!held.current) return;
              held.current = null;
              setVoice((now) => now && { ...now, stop: true });
              letGo();
            }}
            onPointerCancel={() => {
              if (!held.current) return;
              close("Recording discarded.");
              letGo();
            }}
            onClick={() => {
              if (skipClick.current) return;
              if (!voice) begin(false);
              // A recorder that never came asked to stop again is let go of.
              else if (voice.stop) close();
              else setVoice({ ...voice, stop: true });
            }}
            onContextMenu={(e) => e.preventDefault()}
            className={`flex size-8 touch-none select-none items-center justify-center rounded-lg transition-colors [-webkit-touch-callout:none] disabled:opacity-40 ${
              recording
                ? "bg-alert/15 text-alert"
                : "text-ink-faint hover:bg-ink/[0.07] hover:text-ink"
            }`}
          >
            <Icon name="mic" size={17} />
          </button>
        </Tooltip>
      ) : null,
    recorder: voice && (
      <ErrorBoundary
        fallback={
          <p role="alert" className="border-b border-edge px-4 py-2.5 text-xs text-ink-dim">
            Voice recording could not load. Reload the app to try again.
          </p>
        }
      >
        <Suspense
          fallback={
            <p role="status" className="border-b border-edge px-4 py-2.5 text-xs text-ink-dim">
              Starting your microphone…
            </p>
          }
        >
          <VoiceRecorder
            hold={voice.hold}
            stop={voice.stop}
            onPhase={setPhase}
            onSend={onSend}
            onClose={close}
          />
        </Suspense>
      </ErrorBoundary>
    ),
  };
}

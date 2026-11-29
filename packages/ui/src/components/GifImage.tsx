import { useEffect, useRef, useState } from "react";
import { type GifChoice, type ID, type MessageGif } from "@ownbase/protocol";
import { gifAttribution, gifDisplaySize } from "@ownbase/protocol/gifProviders";
import { gifSearchFor } from "@ownbase/client-core/gifs";
import { useClient, useWorkspace } from "../context.js";

const lessMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Where a GIF's picture comes from on this device. GIPHY's and KLIPY's load
 * from their own servers, as their terms require, unless the workspace has
 * chosen to route them through its server (K21b). A Tenor-compatible
 * service's come through the workspace's server unless the workspace has
 * them load straight from the service; one the service will not hand to
 * the app that way comes through the server after all.
 */
export function useGifSource(url: string, provider: GifChoice["provider"], messageId?: ID) {
  const client = useClient();
  // The workspace's choice is for its Tenor-compatible service; with GIFs off or
  // another provider in use, an earlier service's GIFs come through the server.
  const loading = useWorkspace((s) =>
    provider === "tenor" && s.gifs?.provider === "tenor" ? s.gifs.loading : "proxy",
  );
  const routed = useWorkspace((s) => s.gifs?.searches === "server");
  const device = provider !== "tenor" && !routed;
  const wanted = `${loading} ${messageId ?? ""} ${url}`;
  const [shown, setShown] = useState<{ wanted: string; src: string | null; failed: boolean }>();

  useEffect(() => {
    if (device) return;
    const controller = new AbortController();
    const { signal } = controller;
    let made: string | null = null;
    const search = gifSearchFor(client);
    const throughServer = () =>
      messageId ? search.messageGif(messageId, signal) : search.media(url, signal);
    const straight = () =>
      fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal }).then((response) =>
        response.ok ? response.blob() : Promise.reject(new Error("refused")),
      );
    (loading === "direct"
      ? straight().catch((err: unknown) => (signal.aborted ? Promise.reject(err) : throughServer()))
      : throughServer()
    )
      .then((blob) => {
        made = URL.createObjectURL(blob);
        setShown({ wanted, src: made, failed: false });
      })
      .catch(() => {
        if (!signal.aborted) setShown({ wanted, src: null, failed: true });
      });
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
    // `wanted` names everything the picture depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- url, messageId and loading are all in wanted
  }, [client, device, wanted]);

  if (device) return { src: url, error: false };
  return shown?.wanted === wanted
    ? { src: shown.src, error: shown.failed }
    : { src: null, error: false };
}

/** The first frame alone, for someone who asked for less motion. */
function StillFrame({ src, label }: { src: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      const target = canvas.current;
      if (!target) return;
      target.width = image.naturalWidth;
      target.height = image.naturalHeight;
      // An animated picture draws its first frame.
      target.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.src = src;
  }, [src]);
  return <canvas ref={canvas} role="img" aria-label={label} className="size-full object-cover" />;
}

/**
 * A GIF in a message: drawn at its own shape in the room kept for it, with
 * the attribution its provider's terms ask for under it. For someone who
 * asked for less motion it shows its first frame still, with a button to
 * play it.
 */
export function GifImage({
  gif,
  messageId,
}: {
  gif: MessageGif | (GifChoice & { source?: string });
  messageId?: ID;
}) {
  const [still] = useState(lessMotion);
  const [playing, setPlaying] = useState(!still);
  const { src, error } = useGifSource(gif.url, gif.provider, messageId);
  const size = gifDisplaySize(gif);
  const label = gif.title ? `GIF: ${gif.title}` : "GIF";
  return (
    <figure className="mt-1 w-fit max-w-full">
      <div
        className="relative max-w-full overflow-hidden rounded-lg bg-ink/[0.04]"
        style={{ width: size.width, aspectRatio: `${size.width} / ${size.height}` }}
      >
        {error ? (
          <p className="flex size-full items-center justify-center p-2 text-center text-xs text-ink-faint">
            This GIF could not be loaded.
          </p>
        ) : src && playing ? (
          <img
            src={src}
            alt={label}
            referrerPolicy="no-referrer"
            className="size-full object-cover"
          />
        ) : src ? (
          <StillFrame src={src} label={label} />
        ) : null}
        {still && src && !error && (
          <button
            type="button"
            onClick={() => setPlaying((now) => !now)}
            aria-label={playing ? `Stop ${label}` : `Play ${label}`}
            aria-pressed={playing}
            className="absolute bottom-1.5 left-1.5 flex size-8 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/75"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="currentColor">
              {playing ? (
                <path d="M3 2h3v10H3zM8 2h3v10H8z" />
              ) : (
                <path d="M4 2.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L4.9 1.7a.6.6 0 0 0-.9.5" />
              )}
            </svg>
          </button>
        )}
      </div>
      {"source" in gif && gif.source && (
        <figcaption className="mt-0.5 text-[11px] text-ink-faint">
          {gifAttribution(gif as MessageGif)}
        </figcaption>
      )}
    </figure>
  );
}

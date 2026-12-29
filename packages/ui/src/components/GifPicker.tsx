import { useEffect, useRef, useState } from "react";
import { GIF_QUERY_MAX, type GifChoice, type GifResult } from "@ownbase/protocol";
import { gifSearchFor } from "@ownbase/client-core/gifs";
import { useClient, useWorkspace } from "../context.js";
import { isImeKey } from "../lib/textInput.js";
import { useListbox } from "../lib/useListbox.js";
import { useGifSource } from "./GifImage.js";

/** Two to a row, as Slack's and Discord's pickers show them. */
const COLUMNS = 2;
/** How long typing rests before a search goes out, so each word is one search, not each letter. */
const SEARCH_AFTER_MS = 300;

/** What a person sends: the GIF without the picker's smaller copy. */
export function choiceOf(gif: GifResult): GifChoice {
  return {
    provider: gif.provider,
    id: gif.id,
    title: gif.title,
    url: gif.url,
    width: gif.width,
    height: gif.height,
  };
}

/** A result's picture, fetched once its place is within the results box's height (288 px) of view. */
function Preview({ gif }: { gif: GifResult }) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !place.current) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
      // scrollMargin is what reaches past the picker's own scrolling box, as for pictures in messages.
      { rootMargin: "288px 0px", scrollMargin: "288px 0px" },
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [near]);
  return (
    <div ref={place} className="size-full">
      {near && <Picture gif={gif} />}
    </div>
  );
}

function Picture({ gif }: { gif: GifResult }) {
  const { src } = useGifSource(gif.preview.url, gif.provider);
  return src ? (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      className="size-full object-cover"
    />
  ) : null;
}

/**
 * The emoji picker's GIFs tab (K21): what the provider says is popular until
 * something is typed, then results for it. Focus stays in the search box; the
 * arrows move the choice and Enter sends it, so opening the tab, typing and
 * Enter sends the first result. The provider is named as its terms ask: in
 * the box's placeholder and under the results.
 */
export function GifPicker({
  onSend,
  autoFocus,
}: {
  onSend: (gif: GifChoice) => void;
  autoFocus?: boolean;
}) {
  const client = useClient();
  const source = useWorkspace((s) => s.gifs?.source ?? "");
  const [words, setWords] = useState("");
  const [asked, setAsked] = useState("");
  const [gifs, setGifs] = useState<GifResult[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [inGrid, setInGrid] = useState(false);
  const list = useListbox(gifs.length);
  const scroller = useRef<HTMLDivElement>(null);
  const more = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setAsked(words.trim()), words.trim() ? SEARCH_AFTER_MS : 0);
    return () => clearTimeout(timer);
  }, [words]);

  useEffect(() => {
    const controller = new AbortController();
    more.current?.abort();
    setBusy(true);
    setProblem(null);
    void gifSearchFor(client)
      .find(asked, undefined, controller.signal)
      .then((answer) => {
        if (controller.signal.aborted) return;
        setBusy(false);
        list.choose(0);
        if (scroller.current) scroller.current.scrollTop = 0;
        if ("problem" in answer) {
          setGifs([]);
          setNext(null);
          setProblem(answer.problem);
        } else {
          setGifs(answer.gifs);
          setNext(answer.next);
        }
      })
      .catch(() => {});
    return () => controller.abort();
    // The list's chooser is the same function every time.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new search starts over
  }, [client, asked]);

  function loadMore() {
    if (!next || more.current) return;
    const controller = new AbortController();
    more.current = controller;
    void gifSearchFor(client)
      .find(asked, next, controller.signal)
      .then((answer) => {
        if (controller.signal.aborted || "problem" in answer) return;
        setGifs((shown) => {
          const seen = new Set(shown.map((g) => g.id));
          return [...shown, ...answer.gifs.filter((g) => !seen.has(g.id))];
        });
        setNext(answer.next);
      })
      .catch(() => {})
      .finally(() => {
        if (more.current === controller) more.current = null;
      });
  }

  function send(gif: GifResult | undefined) {
    if (gif) onSend(choiceOf(gif));
  }

  const status = busy
    ? "Loading GIFs…"
    : problem
      ? problem
      : gifs.length === 0
        ? asked
          ? "No GIFs matched. Try other words."
          : "No GIFs to show yet. Search for one."
        : null;

  return (
    <div className="gif-picker flex w-full flex-col">
      <div className="px-3 pt-2.5">
        <input
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the tab was chosen to search, so it starts in its search box
          autoFocus={autoFocus}
          {...list.comboboxProps}
          aria-label="Search GIFs"
          placeholder={source ? `Search ${source}` : "Search GIFs"}
          maxLength={GIF_QUERY_MAX}
          value={words}
          onChange={(e) => {
            setWords(e.target.value);
            setInGrid(false);
          }}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent)) return;
            const active = Math.max(list.active, 0);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setInGrid(true);
              list.moveTo(active + (e.key === "ArrowDown" ? COLUMNS : -COLUMNS));
            } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (inGrid || !words)) {
              e.preventDefault();
              setInGrid(true);
              list.moveTo(active + (e.key === "ArrowRight" ? 1 : -1));
            } else if (e.key === "Enter") {
              // Typed faster than the search: Enter waits for it rather than sending what was there.
              if (busy || words.trim() !== asked) return e.preventDefault();
              e.preventDefault();
              send(gifs[active]);
            }
          }}
          className="w-full rounded-lg border border-edge bg-ground px-2.5 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-copper"
        />
      </div>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 200) loadMore();
        }}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region takes a Tab stop so it can be scrolled from the keyboard
        tabIndex={0}
        role="group"
        aria-label="GIF results"
        className="emoji-scroll mt-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-copper/50"
      >
        {status ? (
          <p role="status" className="px-3 py-3 text-sm text-ink-faint">
            {status}
          </p>
        ) : (
          <div
            {...list.listProps}
            aria-label="GIFs"
            className="grid gap-1.5 px-2"
            style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}
          >
            {gifs.map((gif, i) => (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- an option (role from optionProps) of the search box's listbox, which keeps focus and takes the keys (aria-activedescendant)
              <div
                key={gif.id}
                {...list.optionProps(i)}
                aria-label={gif.title || "GIF"}
                onClick={() => send(gif)}
                className="h-[110px] cursor-pointer overflow-hidden rounded-lg bg-ink/[0.05] aria-selected:ring-2 aria-selected:ring-copper"
              >
                <Preview gif={gif} />
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-edge/60 px-3 text-[12px] text-ink-faint">
        <span>Enter sends the highlighted GIF</span>
        {source && <span className="font-semibold">Powered by {source}</span>}
      </div>
    </div>
  );
}

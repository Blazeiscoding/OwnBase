import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { onPrepareReload } from "./clientUpdate.js";

/**
 * The words in the composer and the saved draft they belong to. The box
 * starts again from the saved draft whenever the conversation or `scope`
 * changes, takes on a draft that loads late or changes in another window,
 * and saves what is typed: shortly after, on leaving the conversation, and
 * before the page is hidden or closed.
 */
export function useDraftSync(draftKey: string, scope: unknown) {
  const client = useClient();
  const platform = usePlatform();
  const savedDraft = useWorkspace((s) => s.drafts[draftKey] ?? "");
  const [text, setText] = useState(savedDraft);
  /** True once the user has edited this conversation's draft in this session. */
  const edited = useRef(false);
  /** The saved draft as this composer last wrote or took it; typing since is unsaved. */
  const synced = useRef(savedDraft);
  /** What was typed, and the saved draft it was typed over, as of the last render. */
  const typed = useRef({ text, savedDraft });
  typed.current = { text, savedDraft };
  /** The save that typing put off, until it is done or no longer wanted. */
  const save = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Switching conversations swaps in that conversation's draft.
  useEffect(() => {
    edited.current = false;
    synced.current = client.state.drafts[draftKey] ?? "";
    setText(synced.current);
  }, [client, draftKey, scope]);

  // Drafts load from disk asynchronously, so they can arrive after this mounts,
  // and another window can change or clear this conversation's draft. Either
  // is taken on unless there is typing here not saved yet, never over it: that
  // typing is saved in turn, and the later edit is the draft.
  useEffect(() => {
    const untouched = !edited.current || typed.current.text === synced.current;
    synced.current = savedDraft;
    if (untouched) setText(savedDraft);
  }, [savedDraft]);

  // Persist as the user types. Guarded by `edited` so a freshly mounted empty
  // composer can't blank out a draft that hasn't loaded yet.
  useEffect(() => {
    if (!edited.current || text === savedDraft) return;
    save.current = setTimeout(() => client.setDraft(draftKey, text), 250);
    return () => clearTimeout(save.current);
  }, [client, draftKey, text, savedDraft]);

  // That debounce is cancelled by every keystroke, including the last one
  // before the composer unmounts or the conversation changes. This effect only
  // re-runs when the conversation does, so its cleanup still closes over the
  // conversation being left, while the refs hold what was typed into it.
  useLayoutEffect(() => {
    return () => {
      if (edited.current && typed.current.text !== typed.current.savedDraft) {
        client.setDraft(draftKey, typed.current.text);
      }
    };
  }, [client, draftKey]);

  // Nor may it hold back the last keystrokes from a page being hidden or
  // closed, which writes its unsent work at once (F01). Capturing, so this
  // runs before that write does.
  useEffect(() => {
    const handOver = () => {
      if (edited.current && typed.current.text !== typed.current.savedDraft) {
        client.setDraft(draftKey, typed.current.text);
      }
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") handOver();
    };
    window.addEventListener("pagehide", handOver, true);
    document.addEventListener("visibilitychange", onHide, true);
    const stopPreparing = platform.onPrepareClose?.("capture", handOver);
    const stopReloading = onPrepareReload("capture", handOver);
    return () => {
      window.removeEventListener("pagehide", handOver, true);
      document.removeEventListener("visibilitychange", onHide, true);
      stopPreparing?.();
      stopReloading();
    };
  }, [client, draftKey, platform]);

  return {
    text,
    /** Puts words in the box without counting them as typed, as a restored request does. */
    setText,
    /** What the box held at the last render, for a send that settles later. */
    typed,
    /** Takes what the person typed: unsaved until the next save. */
    edit(next: string) {
      setText(next);
      edited.current = true;
    },
    /** Empties the box and the draft under `key`, as after a send is taken. */
    clear(key: string) {
      // Due before the box is next drawn, it would bring the words back.
      clearTimeout(save.current);
      setText("");
      edited.current = false;
      client.setDraft(key, "");
    },
  };
}

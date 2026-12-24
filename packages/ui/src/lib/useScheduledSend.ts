import { useEffect, useMemo, useRef, useState } from "react";
import {
  MESSAGE_TEXT_MAX,
  type ID,
  type RepeatRule,
  type ScheduleMessageBody,
} from "@ownbase/protocol";
import { ScheduledSends, type ScheduleAnswer } from "@ownbase/client-core";
import { useClient, usePlatform } from "../context.js";
import { patched } from "./patched.js";
import { formatScheduleTime } from "./schedule.js";

/** Send later's picker and what it last said, all cleared when the conversation changes. */
interface LaterStatus {
  /** The time picker is open. */
  open: boolean;
  /** A request is on its way, or being checked. */
  busy: boolean;
  /** What was scheduled, until the next typing. */
  note: string | null;
  error: string | null;
}
const IDLE: LaterStatus = { open: false, busy: false, note: null, error: null };

/** What goes when the time comes. */
interface LaterMessage {
  text: string;
  files: File[];
  alsoToChannel: boolean;
}

/**
 * Send later for one composer: the request, and a request from before whose
 * answer was lost (kept on the device and checked before the box takes
 * anything new). `scope` names whose request for which composer it is; the
 * box waits while it is null or its saved request is still loading.
 */
export function useScheduledSend({
  channelId,
  threadRootId,
  draftKey,
  scope,
  setText,
  onScheduled,
}: {
  channelId: ID;
  threadRootId?: ID;
  draftKey: string;
  scope: string | null;
  /** Puts a request's words back in the box, when its draft is empty. */
  setText: (text: string) => void;
  /** The request was taken: what was sent with it leaves the box. */
  onScheduled: (request: ScheduleMessageBody) => void;
}) {
  const client = useClient();
  const platform = usePlatform();
  const schedules = useMemo(() => new ScheduledSends(client, platform), [client, platform]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [pending, setPending] = useState<ScheduleMessageBody | null>(null);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [status, setStatus] = useState(IDLE);
  const lock = useRef(false);
  const context = useRef<object>({});
  const upload = useRef<AbortController | null>(null);
  const ready = scope !== null && loadedKey === scope;
  /** A request from before is unsure, or still loading: the box takes nothing new. */
  const blocksSend = !ready || pending !== null;
  const patch = (change: Partial<LaterStatus>) => setStatus((now) => patched(now, change));

  // A new conversation starts with nothing said, and an answer for the one
  // left is dropped when it comes.
  useEffect(() => {
    setStatus(IDLE);
    lock.current = false;
    context.current = {};
    return () => {
      context.current = {};
      upload.current?.abort();
    };
  }, [client, draftKey, scope]);

  useEffect(() => {
    let active = true;
    setPending(null);
    setLoadedKey(null);
    if (!scope) return;
    void schedules.saved({ channelId, threadRootId }).then((saved) => {
      if (!active) return;
      if ("failed" in saved) {
        setStatus((now) => patched(now, { error: saved.failed }));
        return;
      }
      setPending(saved.request);
      setLoadedKey(scope);
      if (saved.request && !client.state.drafts[draftKey]) {
        setText(saved.request.text);
        client.setDraft(draftKey, saved.request.text);
      }
    });
    return () => {
      active = false;
    };
  }, [client, schedules, scope, channelId, threadRootId, draftKey, restoreAttempt, setText]);

  async function schedule(at: Date, repeat: RepeatRule | undefined, message: LaterMessage) {
    if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) {
      patch({ error: "Choose a date and time in the future." });
      return;
    }
    if (
      lock.current ||
      blocksSend ||
      (!message.text.trim() && message.files.length === 0) ||
      message.text.length > MESSAGE_TEXT_MAX
    )
      return;
    lock.current = true;
    patch({ busy: true, open: false, error: null });
    const asked = context.current;
    const controller = new AbortController();
    upload.current = controller;
    // Keep the draft if the user leaves while the request is in flight.
    client.setDraft(draftKey, message.text);
    const answer = await schedules.schedule(
      { channelId, threadRootId },
      {
        text: message.text,
        files: message.files,
        sendAt: at.getTime(),
        alsoToChannel: message.alsoToChannel,
        ...(repeat ? { repeat } : {}),
      },
      controller.signal,
    );
    if (context.current !== asked) return;
    upload.current = null;
    scheduled(answer);
  }

  async function recover(dismiss = false) {
    if (lock.current || !scope) return;
    const asked = context.current;
    lock.current = true;
    patch({ busy: true, error: null });
    const place = { channelId, threadRootId };
    if (dismiss) {
      const forgotten = await schedules.forget(place);
      if (context.current !== asked) return;
      lock.current = false;
      if (forgotten) {
        setPending(null);
        setLoadedKey(scope);
        patch({ busy: false });
      } else
        patch({
          busy: false,
          error:
            "Could not check if the message was scheduled. Your message is still saved here. Try again when you're back online.",
        });
      return;
    }
    if (!pending) {
      lock.current = false;
      patch({ busy: false });
      return;
    }
    const answer = await schedules.check(place, pending);
    if (context.current === asked) scheduled(answer);
  }

  /** Shows what scheduling came to, in the composer it was asked from. */
  function scheduled(answer: ScheduleAnswer) {
    lock.current = false;
    if (!answer.ok) {
      setPending(answer.saved);
      patch({ busy: false, error: answer.reason });
      return;
    }
    const { scheduled, request } = answer;
    setPending(null);
    onScheduled(request);
    patch({
      busy: false,
      error: null,
      note:
        scheduled.status === "sent"
          ? "This message was already sent."
          : scheduled.repeat
            ? `Scheduled to repeat, starting ${formatScheduleTime(scheduled.sendAt)}. Change or stop it in Scheduled.`
            : `Scheduled for ${formatScheduleTime(scheduled.sendAt)}. Change or remove it in Scheduled.`,
    });
  }

  return {
    schedules,
    ...status,
    /** The saved request has loaded. */
    ready,
    /** A request from before whose answer was lost, waiting to be checked. */
    pending,
    blocksSend,
    /** A request is being made or checked: the box takes nothing meanwhile. */
    locked: () => lock.current,
    toggle: () => setStatus((now) => ({ ...now, open: !now.open })),
    close: () => patch({ open: false }),
    /** The next message starts afresh. */
    clearNote: () => patch({ note: null }),
    schedule,
    recover,
    /** Reads the saved request again, after reading it failed. */
    retry: () => setRestoreAttempt((attempt) => attempt + 1),
  };
}

export type ScheduledSend = ReturnType<typeof useScheduledSend>;

import { useEffect, useState } from "react";
import { pageLink, type AiSummary, type ID } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
// Its own entry, so AI is fetched with this view, not the first download.
import { aiFor, aiProblem } from "@ownbase/client-core/ai";
import { useClient, useWorkspace } from "../context.js";
import { usePanelFocus } from "../lib/usePanelFocus.js";
import { formatTime, formatWhen } from "../lib/format.js";
import { buttonClass } from "./Button.js";
import { Icon } from "./Icon.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { useShareableServer } from "./ShareableServer.js";
import { useCopy } from "../lib/useCopy.js";

/** What to summarise: a thread, the messages after a read mark, or with neither the recent ones. */
export interface SummaryAsk {
  channelId: ID;
  threadRootId?: ID;
  afterSeq?: number;
}

/** Who and what a summary covers, as its first line says. */
export function coverage(summary: AiSummary, now = Date.now()): string {
  const messages = summary.messages === 1 ? "1 message" : `${summary.messages} messages`;
  const people = summary.people === 1 ? "1 person" : `${summary.people} people`;
  const day = 24 * 60 * 60 * 1000;
  const since = now - summary.since < day ? formatTime(summary.since) : formatWhen(summary.since);
  return `${messages} from ${people} since ${since}${summary.cut ? ", the newest of more" : ""}`;
}

/**
 * The summary's words with each `[n]` it names a message by as a link to that
 * message, opened in place. A number it was not given is left out.
 */
export function linkedText(summary: AiSummary, serverUrl: string): string {
  const sources = new Map(summary.sources.map((source) => [source.n, source]));
  return summary.text
    .replace(/ ?\[(\d{1,4})\]/g, (_whole, n: string) => {
      const source = sources.get(Number(n));
      if (!source) return "";
      const url = pageLink(serverUrl, {
        kind: "message",
        channelId: source.channelId,
        messageId: source.messageId,
      });
      return ` <${url}|[${n}]>`;
    })
    .trim();
}

type State =
  | { kind: "asking" }
  | { kind: "done"; summary: AiSummary }
  | { kind: "failed"; problem: string };

/**
 * A summary for this person alone (K30): asked for once it is shown, with
 * what it covers, its words, Copy, and links back to the messages it names.
 */
export function SummaryView({ ask }: { ask: SummaryAsk }) {
  const client = useClient();
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const selfId = useWorkspace((s) => s.self?.id);
  const { serverUrl } = useShareableServer();
  const [state, setState] = useState<State>({ kind: "asking" });
  const [attempt, setAttempt] = useState(0);
  const { copy, label, copied } = useCopy();
  const { channelId, threadRootId, afterSeq } = ask;

  useEffect(() => {
    const stop = new AbortController();
    setState({ kind: "asking" });
    void aiFor(client)
      .summarise({ channelId, threadRootId, afterSeq }, stop.signal)
      .then((answer) => {
        if (stop.signal.aborted) return;
        setState(
          answer instanceof ApiError
            ? {
                kind: "failed",
                problem: aiProblem(answer, "The summary could not be made just now. Try again."),
              }
            : { kind: "done", summary: answer },
        );
      });
    return () => stop.abort();
  }, [client, channelId, threadRootId, afterSeq, attempt]);

  if (state.kind === "asking")
    return (
      <p role="status" className="text-sm text-ink-faint">
        <span className="text-shimmer" data-text="Summarising…">
          Summarising…
        </span>
      </p>
    );
  if (state.kind === "failed")
    return (
      <div className="space-y-3 text-sm">
        <p role="alert" className="text-alert">
          {state.problem}
        </p>
        <button className={buttonClass("secondary")} onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  const { summary } = state;
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-ink-faint">{coverage(summary)}</p>
      <div className="bidi-text text-[15px] leading-relaxed text-ink">
        <Mrkdwn
          text={linkedText(summary, serverUrl)}
          users={users}
          channels={channels}
          selfId={selfId}
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={buttonClass("secondary", copied && !copied.ok ? "text-alert" : undefined)}
          onClick={() => void copy(summary.text.replace(/ ?\[\d{1,4}\]/g, ""))}
        >
          {label("Copy", "Copied", "Copy failed")}
        </button>
        <p className="text-[12px] text-ink-faint">
          Written by the workspace&apos;s AI for you alone. It can get things wrong.
        </p>
      </div>
    </div>
  );
}

/** The side panel a conversation's summary opens in. */
export function SummaryPanel(props: { ask: SummaryAsk; onClose: () => void }) {
  const { panel, heading } = usePanelFocus({ takeFocus: true });
  const where = useWorkspace((s) => s.channels[props.ask.channelId]);
  const title =
    props.ask.afterSeq === undefined ? "Summary of recent messages" : "Summary of unread messages";
  return (
    <aside
      ref={panel}
      aria-label="Summary"
      className="flex w-[380px] max-w-full shrink-0 flex-col border-l border-edge"
    >
      <header className="flex h-12 shrink-0 items-center gap-1 pl-4 pr-2 shadow-[0_1px_0_var(--color-edge)]">
        <h2
          ref={heading}
          tabIndex={-1}
          className="flex min-w-0 flex-1 items-baseline gap-2 text-[15px] font-semibold outline-none"
        >
          {title}
          {where?.name && (
            <span className="truncate text-[13px] font-normal text-ink-faint">#{where.name}</span>
          )}
        </h2>
        <button
          onClick={props.onClose}
          aria-label="Close summary"
          className="flex size-8 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <SummaryView ask={props.ask} />
      </div>
    </aside>
  );
}

/** A thread's summary, above its replies in the thread's own panel. */
export function ThreadSummary(props: { channelId: ID; rootId: ID; onClose: () => void }) {
  return (
    <section aria-label="Thread summary" className="border-b border-edge bg-ink/[0.025] px-5 py-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold text-ink-dim">Summary</h3>
        <button
          onClick={props.onClose}
          aria-label="Close summary"
          className="flex size-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <SummaryView ask={{ channelId: props.channelId, threadRootId: props.rootId }} />
    </section>
  );
}

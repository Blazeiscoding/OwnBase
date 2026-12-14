import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FileMeta, ID, ReplyReference } from "@ownbase/protocol";
import {
  draftKey,
  readableText,
  threadReplies,
  threadRootMessage,
  type PollDraft,
} from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { PendingStatus } from "./PendingStatus.js";
import { Composer } from "./Composer.js";
import { usePanelFocus } from "../lib/usePanelFocus.js";
import { useRovingMessages } from "../lib/useRovingMessages.js";
import { MessageItem } from "./MessageItem.js";
import { DeletedEditNote, placeDeletedEdits, useDeletedEdits } from "./DeletedEdit.js";
import { ReplyQuote } from "./ReplyQuote.js";
import { PendingPoll } from "./Polls.js";
import { Lightbox, PendingAttachments } from "./Attachments.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import { ListStatus } from "./ListStatus.js";
import type { ReadingPosition } from "../lib/route.js";
import { rememberThreadPosition, rememberedThreadPosition } from "../lib/threadPosition.js";
import { conversationName } from "../lib/format.js";
import { writeClipboard } from "../lib/useCopy.js";
import { useToast } from "./Toast.js";
import { failureText } from "../lib/failure.js";
import { Menu } from "./Menu.js";
import { usePendingNonces, usePendingSend } from "../lib/pendingSends.js";

const ThreadSummary = lazy(() =>
  import("./Summary.js").then((module) => ({ default: module.ThreadSummary })),
);

interface Props {
  channelId: ID;
  rootId: ID;
  targetId?: ID;
  readActive?: boolean;
  onClose: () => void;
  onChannelClick: (id: ID) => void;
  onOpenProfile: (userId: ID) => void;
}

export function ThreadPanel({
  channelId,
  rootId,
  targetId,
  readActive = true,
  onClose,
  onChannelClick,
  onOpenProfile,
}: Props) {
  const client = useClient();
  const toast = useToast();
  // The reply box takes focus itself; the panel only hands it back on closing.
  const { panel } = usePanelFocus({ takeFocus: false });
  const page = useWorkspace((s) => s.threadPages[rootId]);
  const root = useWorkspace((s) => threadRootMessage(s, rootId));
  const replies = useWorkspace((s) => threadReplies(s, rootId));
  const deletedEdits = placeDeletedEdits(useDeletedEdits(channelId, replies ?? []), replies ?? []);
  const follows = useWorkspace((s) => s.threadFollows[rootId]?.following ?? false);
  const muted = useWorkspace((s) => s.threadFollows[rootId]?.muted === true);
  const summaries = useWorkspace((s) => s.ai?.summaries === true);
  /** Which thread a summary was asked for (K30), and when, so asking again asks again. */
  const [summary, setSummary] = useState<{ rootId: ID; asked: number } | null>(null);
  // By nonce, so an upload's progress redraws its own row and not the thread (O20).
  const pending = usePendingNonces(channelId, rootId);
  // A reply being written when the message it answers was deleted: kept, as
  // the reply box keeps its draft, until copied elsewhere or deleted.
  const unsent = useWorkspace((s) => s.drafts[draftKey(channelId, rootId)]);
  // Where the thread is: a phone shows it over the conversation it came from.
  const where = useWorkspace((s) => {
    const channel = s.channels[channelId];
    if (!channel) return "";
    return conversationName(channel, s.users, s.self?.id);
  });
  const [lightbox, setLightbox] = useState<{
    file: FileMeta;
    gallery?: FileMeta[];
    from?: { userId: ID; at: number };
  } | null>(null);
  const openImage = useCallback(
    (file: FileMeta, gallery?: FileMeta[]) => {
      // Who shared it: the root or the reply that holds it.
      const state = client.state;
      const holder = [
        threadRootMessage(state, rootId),
        ...(threadReplies(state, rootId) ?? []),
      ].find((m) => m?.files?.some((f) => f.id === file.id));
      setLightbox({
        file,
        gallery,
        ...(holder ? { from: { userId: holder.userId, at: holder.createdAt } } : {}),
      });
    },
    [client, rootId],
  );
  const scroller = useRef<HTMLDivElement>(null);
  // The root and its replies are one Tab stop, as the channel's messages are.
  const roving = useRovingMessages(scroller);
  const follow = useRef(!targetId);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const targetPositioned = useRef(false);
  /** Where this thread was left, waiting for its reply to render to go back there. */
  const restoring = useRef<ReadingPosition | null>(null);
  const readContext = useRef<string | null>(null);
  const contextKey = `${channelId}:${rootId}:${targetId ?? ""}`;

  const pageLoaded = page?.loaded;
  const pageLoading = page?.loading;
  const pageHasMoreNewer = page?.hasMoreNewer;
  const readVisibleReplies = useCallback(() => {
    if (
      readContext.current !== contextKey ||
      !readActive ||
      !pageLoaded ||
      pageLoading ||
      pageHasMoreNewer ||
      !follow.current ||
      !document.hasFocus() ||
      document.visibilityState !== "visible"
    )
      return;
    // Replies are read in their thread. The channel's own cursor stays where
    // its timeline left it, so a thread cannot acknowledge channel messages.
    client.markThreadRead(rootId);
  }, [contextKey, readActive, pageLoaded, pageLoading, pageHasMoreNewer, client, rootId]);

  useEffect(() => {
    readVisibleReplies();
    window.addEventListener("focus", readVisibleReplies);
    document.addEventListener("visibilitychange", readVisibleReplies);
    return () => {
      window.removeEventListener("focus", readVisibleReplies);
      document.removeEventListener("visibilitychange", readVisibleReplies);
    };
  }, [channelId, replies, readVisibleReplies]);

  function load(direction: "latest" | "older" | "newer") {
    const container = scroller.current;
    if (direction === "latest") {
      follow.current = true;
      anchor.current = null;
    } else if (container) {
      const visible = [...container.querySelectorAll<HTMLElement>("[data-reply]")].find(
        (el) => el.getBoundingClientRect().bottom > container.getBoundingClientRect().top,
      );
      if (visible)
        anchor.current = { id: visible.dataset.reply!, top: visible.getBoundingClientRect().top };
      follow.current = false;
    }
    void client.loadThread(rootId, channelId, direction);
  }

  /**
   * Notes where this thread is being read, so opening it again goes back
   * there (IMP-02): the reply at the top of the panel, or nothing at the
   * newest reply. Not while the panel is still finding its place.
   */
  function notePosition(container: HTMLElement) {
    if (restoring.current || !page?.loaded || page.loading) return;
    const top = container.getBoundingClientRect().top;
    const reply =
      follow.current && !page.hasMoreNewer
        ? undefined
        : [...container.querySelectorAll<HTMLElement>("[data-reply]")].find(
            (el) => el.getBoundingClientRect().bottom > top,
          );
    rememberThreadPosition(
      client.baseUrl,
      rootId,
      reply
        ? { messageId: reply.dataset.reply!, offset: reply.getBoundingClientRect().top - top }
        : null,
    );
  }

  useEffect(() => {
    // At the reply asked for; else back where it was left, its replies below
    // unread until they are scrolled to; else at its newest.
    const position = targetId ? null : rememberedThreadPosition(client.baseUrl, rootId);
    restoring.current = position;
    follow.current = !targetId && !position;
    client.focusThread(rootId);
    readContext.current = contextKey;
    targetPositioned.current = false;
    anchor.current = null;
    void client.loadThread(rootId, channelId, "latest", targetId ?? position?.messageId);
    return () => client.focusThread(null);
  }, [client, rootId, channelId, targetId, contextKey]);

  useLayoutEffect(() => {
    const container = scroller.current;
    if (!container) return;
    if (targetId && !targetPositioned.current && page?.loaded && !page.loading) {
      const target = [...container.querySelectorAll<HTMLElement>("[data-reply]")].find(
        (el) => el.dataset.reply === targetId,
      );
      if (target) {
        container.scrollTop +=
          target.getBoundingClientRect().top -
          container.getBoundingClientRect().top -
          container.clientHeight / 2 +
          target.clientHeight / 2;
        targetPositioned.current = true;
        follow.current = false;
        return;
      }
    }
    if (restoring.current && page?.loaded && !page.loading) {
      const saved = restoring.current;
      restoring.current = null;
      const reply = [...container.querySelectorAll<HTMLElement>("[data-reply]")].find(
        (el) => el.dataset.reply === saved.messageId,
      );
      if (reply) {
        container.scrollTop +=
          reply.getBoundingClientRect().top - container.getBoundingClientRect().top - saved.offset;
        return;
      }
      // Deleted since: the newest replies, as the thread opens otherwise.
      follow.current = true;
    }
    if (anchor.current && !page?.loading) {
      const saved = anchor.current;
      const element = [...container.querySelectorAll<HTMLElement>("[data-reply]")].find(
        (el) => el.dataset.reply === saved.id,
      );
      if (element) container.scrollTop += element.getBoundingClientRect().top - saved.top;
      anchor.current = null;
    } else if (follow.current) container.scrollTop = container.scrollHeight;
  }, [replies, page?.loaded, page?.loading, pending.length, targetId]);

  return (
    <aside
      ref={panel}
      aria-label="Thread"
      className="flex w-[380px] max-w-full shrink-0 flex-col border-l border-edge"
    >
      <header className="flex h-12 shrink-0 items-center gap-1 pl-4 pr-2 shadow-[0_1px_0_var(--color-edge)]">
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2 text-[15px] font-semibold">
          Thread{" "}
          {where && (
            <span className="truncate text-[13px] font-normal text-ink-faint">{where}</span>
          )}
        </h2>
        {root && (
          <Tooltip
            label={
              follows
                ? "Stop following. New replies will no longer show in Threads."
                : "Follow to see new replies in Threads"
            }
            side="bottom"
          >
            <button
              onClick={() =>
                void client.setThreadFollow(rootId, !follows).then((error) => {
                  if (error)
                    toast({
                      message: failureText(
                        follows ? "Could not stop following." : "Could not follow this thread.",
                        error,
                      ),
                    });
                })
              }
              aria-pressed={follows}
              className={`mr-1 flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors ${
                follows
                  ? "border-transparent bg-ink/[0.07] text-ink-dim hover:text-ink"
                  : "border-edge text-ink-faint hover:bg-ink/[0.05] hover:text-ink"
              }`}
            >
              <Icon name={follows ? "bell" : "plus"} size={12} />
              {follows ? "Following" : "Follow"}
            </button>
          </Tooltip>
        )}
        {root && (
          <Tooltip
            label={
              muted
                ? "Muted. Replies notify you only if they mention you."
                : "Mute so replies notify you only if they mention you, even after you reply"
            }
            side="bottom"
          >
            <button
              onClick={() =>
                void client.setThreadMute(rootId, !muted).then((error) => {
                  if (error)
                    toast({
                      message: failureText(
                        muted ? "Could not unmute this thread." : "Could not mute this thread.",
                        error,
                      ),
                    });
                })
              }
              aria-label="Mute thread"
              aria-pressed={muted}
              className={`mr-1 flex size-7 items-center justify-center rounded-full transition-colors ${
                muted
                  ? "bg-ink/[0.07] text-ink"
                  : "text-ink-faint hover:bg-ink/[0.05] hover:text-ink"
              }`}
            >
              <Icon name="bellOff" size={14} />
            </button>
          </Tooltip>
        )}
        {root && summaries && (
          <Menu
            label="Thread options"
            tooltip="More"
            items={[
              {
                id: "summarise",
                label: "Summarise thread",
                icon: "sparkles",
                onSelect: () => setSummary({ rootId, asked: Date.now() }),
              },
            ]}
            triggerClassName="touch-target flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink aria-expanded:text-ink"
            triggerContent={<Icon name="dots" size={16} strokeWidth={2} />}
            triggerLabel="Thread options"
          />
        )}
        <button
          onClick={onClose}
          aria-label="Close thread"
          className="touch-target flex size-8 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      {summary?.rootId === rootId && summaries && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto">
          <Suspense
            fallback={
              <p role="status" className="border-b border-edge px-5 py-3 text-sm text-ink-faint">
                Summarising…
              </p>
            }
          >
            <ThreadSummary
              key={summary.asked}
              channelId={channelId}
              rootId={rootId}
              onClose={() => setSummary(null)}
            />
          </Suspense>
        </div>
      )}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- focus and keys bubble up from the replies, for arrow keys between them */}
      <div
        ref={scroller}
        onFocus={roving.onFocus}
        onKeyDown={roving.onKeyDown}
        onScroll={() => {
          const el = scroller.current;
          if (el) {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            notePosition(el);
          }
          readVisibleReplies();
        }}
        className="min-h-0 flex-1 overflow-y-auto py-2"
        aria-busy={page?.loading}
      >
        {root && (
          <MessageItem
            message={root}
            compact={false}
            inThread
            onChannelClick={onChannelClick}
            onOpenImage={openImage}
            onOpenProfile={onOpenProfile}
          />
        )}
        {(replies?.length ?? 0) > 0 && (
          <div className="my-2 flex items-center gap-2 px-5">
            <span className="text-[11px] font-medium text-ink-faint">
              {replies!.length}
              {root && root.replyCount > replies!.length ? ` of ${root.replyCount}` : ""}{" "}
              {root?.replyCount === 1 ? "reply" : "replies"}
            </span>
            <div className="h-px flex-1 bg-edge" />
          </div>
        )}
        <ListStatus
          className="px-5"
          loading={page?.loading}
          placeholder={!page?.loaded}
          loadingLabel="Loading replies…"
          error={page?.error}
          onRetry={() => load("latest")}
          empty={
            page?.loaded && !page.error
              ? !root
                ? "The original message was deleted."
                : !replies?.length
                  ? "No replies yet. Start the conversation."
                  : null
              : null
          }
        />
        {page?.hasMoreOlder && (
          <button
            className="mx-auto my-2 block rounded-full border border-edge px-3 py-1 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink disabled:opacity-50"
            disabled={page.loading}
            onClick={() => load("older")}
          >
            Load older replies
          </button>
        )}
        {(replies ?? []).map((msg, i) => {
          const prev = replies![i - 1];
          const compact =
            !!prev &&
            prev.userId === msg.userId &&
            msg.createdAt - prev.createdAt < 300_000 &&
            !msg.replyTo;
          return (
            <div key={msg.id} data-reply={msg.id}>
              {deletedEdits[i]!.map((gone) => (
                <DeletedEditNote key={gone.id} channelId={channelId} messageId={gone.id} />
              ))}
              <MessageItem
                message={msg}
                highlighted={msg.id === targetId}
                compact={compact}
                inThread
                onChannelClick={onChannelClick}
                onOpenImage={openImage}
                onOpenProfile={onOpenProfile}
              />
            </div>
          );
        })}
        {deletedEdits[replies?.length ?? 0]!.map((gone) => (
          <DeletedEditNote key={gone.id} channelId={channelId} messageId={gone.id} />
        ))}
        {page?.hasMoreNewer && (
          <div className="flex justify-center gap-4 py-2 text-sm font-medium text-ink-dim">
            <button disabled={page.loading} onClick={() => load("newer")}>
              Load newer replies
            </button>
            <button disabled={page.loading} onClick={() => load("latest")}>
              Jump to latest
            </button>
          </div>
        )}
        {pending.map((nonce) => (
          <PendingReply key={nonce} nonce={nonce} />
        ))}
      </div>
      {root ? (
        // eslint-disable-next-line jsx-a11y/no-autofocus -- opening a thread starts in its reply box
        <Composer channelId={channelId} threadRootId={rootId} placeholder="Reply…" autoFocus />
      ) : (
        page?.loaded &&
        unsent?.trim() && (
          <UnsentReply
            text={readableText(client.state, unsent)}
            onDelete={() => client.setDraft(draftKey(channelId, rootId), "")}
          />
        )
      )}
      {lightbox && (
        <Lightbox
          file={lightbox.file}
          gallery={lightbox.gallery}
          from={lightbox.from}
          onClose={() => setLightbox(null)}
        />
      )}
    </aside>
  );
}

/**
 * The reply being written when the thread's first message was deleted. It
 * has nothing left to answer, so its words show in full, to copy elsewhere or
 * delete; it stays in Drafts until then.
 */
function UnsentReply(props: { text: string; onDelete: () => void }) {
  const toast = useToast();
  return (
    <div role="group" aria-label="Your unsent reply" className="border-t border-edge px-5 py-3">
      <p className="text-[13px] text-ink-faint">Your reply was not sent.</p>
      <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-line break-words text-[15px] text-ink-dim">
        {props.text}
      </p>
      <div className="mt-2 flex gap-1">
        <button
          type="button"
          onClick={() =>
            void writeClipboard(props.text).then((ok) =>
              toast(
                ok
                  ? { message: "Reply copied.", kind: "success" }
                  : { message: "Could not copy the reply.", kind: "error" },
              ),
            )
          }
          className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          Copy text
        </button>
        <button
          type="button"
          onClick={props.onDelete}
          className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-alert"
        >
          Delete draft
        </button>
      </div>
    </div>
  );
}

/** A reply still sending, read by itself so its upload's progress redraws only it. */
function PendingReply({ nonce }: { nonce: string }) {
  const p = usePendingSend(nonce);
  if (!p) return null;
  return (
    <div className="px-5 py-1 text-[15px] opacity-60">
      {p.replyTo && <PendingQuote quote={p.replyTo} />}
      {p.poll ? <PendingThreadPoll text={p.text} poll={p.poll} /> : p.text}
      <PendingAttachments attachments={p.attachments} progress={p.uploadProgress} />
      <PendingStatus pending={p} />
    </div>
  );
}

/** A poll still sending in a thread, its names from the replica. */
function PendingThreadPoll({ text, poll }: { text: string; poll: PollDraft }) {
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  return <PendingPoll text={text} poll={poll} users={users} channels={channels} />;
}

/** What a reply still sending answers, named from the replica. */
function PendingQuote({ quote }: { quote: ReplyReference }) {
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  return <ReplyQuote quote={quote} users={users} channels={channels} bare />;
}

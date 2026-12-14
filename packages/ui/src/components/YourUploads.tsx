import { useEffect, useState } from "react";
import type { ID, MyStorageUsage, SharedFile } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { settingMark } from "../lib/accountSections.js";
import { failureText } from "../lib/failure.js";
import { conversationName, formatBytes, formatCount, formatDay } from "../lib/format.js";
import { buttonClass } from "./Button.js";
import { useConfirm } from "./Confirm.js";

/** What a file count reads as: "1 file", "3 files". */
const files = (n: number) => `${formatCount(n)} ${n === 1 ? "file" : "files"}`;

/** The workspace running out of room, said without its numbers. */
const ROOM_LINES = {
  low: "This workspace is almost out of room for files. Deleting files you no longer need helps.",
  full: "This workspace is out of room for files. Nobody can upload until some are deleted or the host raises the limit.",
} as const;

/**
 * Account settings, Your uploads (F13): how many files this person uploaded
 * and how much room they take, their five largest with a way to open or
 * delete each, and a line when the workspace is running out of room. The
 * whole workspace's numbers are its owner's and admins', in Workspace settings.
 */
export function YourUploads({
  onOpenMessage,
}: {
  /** Goes to a file's message, closing settings. */
  onOpenMessage?: (channelId: ID, messageId: ID) => void;
}) {
  const client = useClient();
  const confirm = useConfirm();
  const channels = useWorkspace((s) => s.channels);
  const users = useWorkspace((s) => s.users);
  const selfId = useWorkspace((s) => s.self?.id);
  const [usage, setUsage] = useState<MyStorageUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ID | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void client.account.myStorageUsage(controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      if (answer instanceof ApiError)
        setError(failureText("Your uploads could not be loaded.", answer, "Try again."));
      else setUsage(answer);
    });
    return () => controller.abort();
  }, [client, attempt]);

  async function remove(shared: SharedFile) {
    if (deleting) return;
    const go = await confirm({
      title: "Delete the message with this file?",
      body: `${shared.file.name} goes with the message you sent it in, along with that message's words and any other files. Everyone in the conversation stops seeing it.`,
      confirmLabel: "Delete message",
      destructive: true,
    });
    if (!go) return;
    setDeleting(shared.messageId);
    setError(null);
    const refused = await client.deleteMessage(shared.messageId);
    setDeleting(null);
    if (refused)
      setError(failureText(`${shared.file.name} was not deleted.`, refused, "Try again."));
    else setAttempt((n) => n + 1);
  }

  const where = (shared: SharedFile) => {
    const channel = channels[shared.channelId];
    return channel ? conversationName(channel, users, selfId) : "a conversation";
  };

  return (
    <section {...settingMark("storage")} aria-label="Your uploads">
      {!usage && !error && <p className="text-sm text-ink-faint">Loading your uploads…</p>}
      {usage &&
        (usage.fileCount === 0 ? (
          <p className="text-sm">You have not uploaded any files yet.</p>
        ) : (
          <p className="text-sm">
            You've uploaded {files(usage.fileCount)}, {formatBytes(usage.usedBytes)} in all.
          </p>
        ))}
      {usage?.workspaceRoom === "low" || usage?.workspaceRoom === "full" ? (
        <p role="status" className="mt-2 text-sm text-alert">
          {ROOM_LINES[usage.workspaceRoom]}
        </p>
      ) : null}
      {usage && usage.largest.length > 0 && (
        <>
          <h3 id="your-largest-files" className="mt-6 text-sm font-semibold">
            Your largest files
          </h3>
          <p className="mt-1 text-[13px] text-ink-dim">
            A file goes when you delete the message you sent it in.
          </p>
          <ul aria-labelledby="your-largest-files" className="mt-3 divide-y divide-edge">
            {usage.largest.map((shared) => (
              <li
                key={shared.file.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm font-medium" title={shared.file.name}>
                    {shared.file.name}
                  </p>
                  <p className="text-[12px] text-ink-dim">
                    {formatBytes(shared.file.size)} · {formatDay(shared.sharedAt)} · {where(shared)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {onOpenMessage && (
                    <button
                      type="button"
                      className={buttonClass("secondary")}
                      aria-label={`Open ${shared.file.name}`}
                      onClick={() => onOpenMessage(shared.channelId, shared.messageId)}
                    >
                      Open
                    </button>
                  )}
                  <button
                    type="button"
                    className={buttonClass("secondary")}
                    aria-label={`Delete ${shared.file.name}`}
                    aria-disabled={deleting !== null || undefined}
                    onClick={() => void remove(shared)}
                  >
                    {deleting === shared.messageId ? "Deleting…" : "Delete"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <div className="mt-3">
          <p role="alert" className="text-sm text-alert">
            {error}
          </p>
          <button
            type="button"
            className={buttonClass("secondary", "mt-2")}
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </div>
      )}
    </section>
  );
}

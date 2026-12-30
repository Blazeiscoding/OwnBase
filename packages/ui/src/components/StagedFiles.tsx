import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { useMaxFileBytes, withinLimit } from "../lib/fileLimit.js";
import { formatBytes } from "../lib/format.js";
import { iconFor } from "./Attachments.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Icon } from "./Icon.js";

// Uploading a file while its message is written, and describing a picture: wanted once one is attached.
const StagedFileParts = lazy(() =>
  import("./StagedFileParts.js").then((module) => ({ default: module.StagedFileParts })),
);

/**
 * Files attached in a conversation and not sent yet, per workspace and
 * conversation, so switching away and back finds them where they were. Kept
 * in memory only: a File cannot be saved with the draft, and a reload drops them.
 */
const stagedFiles = new WeakMap<object, Map<string, File[]>>();
function stagedIn(client: object): Map<string, File[]> {
  let staged = stagedFiles.get(client);
  if (!staged) stagedFiles.set(client, (staged = new Map()));
  return staged;
}
/**
 * The conversation each file was attached in. A box changing conversations
 * draws the last one's files once more, when its own place is already the next.
 */
const attachedIn = new WeakMap<File, ID>();

/**
 * The files attached in one composer and what it says about them. They change
 * with the conversation, as `useDraftSync`'s words do.
 */
export function useStagedFiles(draftKey: string, scope: unknown, guest: boolean, channelId: ID) {
  const client = useClient();
  const [files, setFiles] = useState(() => stagedIn(client).get(draftKey) ?? []);
  const [note, setNote] = useState<string | null>(null);
  const maxFileBytes = useMaxFileBytes(client, !guest);
  /** What is attached now, for keeping it when the conversation changes. */
  const filesNow = useRef(files);
  filesNow.current = files;

  // Switching conversations swaps in the files attached there, keeping this
  // one's for coming back.
  useEffect(() => {
    const staged = stagedIn(client);
    // None before and none now is no change, and not drawn again.
    setFiles((now) => staged.get(draftKey) ?? (now.length > 0 ? [] : now));
    setNote(null);
    return () => {
      if (filesNow.current.length > 0) staged.set(draftKey, filesNow.current);
      else staged.delete(draftKey);
    };
  }, [client, draftKey, scope]);

  /** Attaches files, up to ten; `said` goes beside any word about the limit. */
  function add(chosen: FileList | File[], said?: string) {
    const incoming = [...chosen];
    if (incoming.length === 0) return;
    if (guest) return setNote("Guests cannot attach files. Create an account to share them.");
    // One over the workspace's limit would only fail once uploaded.
    const { ok, over } = withinLimit(incoming, maxFileBytes);
    const notes = [said];
    if (over.length > 0 && maxFileBytes !== null) {
      const names = over.map((f) => f.name).join(", ");
      notes.push(
        `${names} ${over.length === 1 ? "is" : "are"} over this workspace's ${formatBytes(maxFileBytes)} limit per file and ${over.length === 1 ? "was" : "were"} not attached.`,
      );
    }
    if (files.length + ok.length > 10)
      notes.push("A message can have up to 10 files. The extra files were not attached.");
    setNote(notes.filter(Boolean).join(" ") || null);
    for (const file of ok) attachedIn.set(file, channelId);
    if (ok.length > 0) setFiles((now) => [...now, ...ok].slice(0, 10));
  }

  return {
    files,
    /** What was said about the files, or about a voice message. */
    note,
    setNote,
    add,
    remove: (file: File) => {
      client.earlyUploads?.drop(file);
      setFiles((now) => now.filter((f) => f !== file));
    },
    /** Swaps a picture for the same one described, which is uploaded in its place. */
    replace: (file: File, next: File) => {
      client.earlyUploads?.drop(file);
      attachedIn.set(next, channelId);
      setFiles((now) => now.map((f) => (f === file ? next : f)));
    },
    clear: () => setFiles([]),
  };
}

/** The files a paste holds, if any. */
export function pastedFiles(data: DataTransfer): File[] {
  // Some browsers offer a pasted image only as an item, not among the files.
  return data.files.length > 0
    ? [...data.files]
    : [...data.items]
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
}

/** The files waiting to be sent, above the words. */
export function StagedFiles({ staged }: { staged: ReturnType<typeof useStagedFiles> }) {
  if (staged.files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2 border-b border-edge p-2.5">
      {staged.files.map((f, i) => (
        <StagedFile
          key={`${f.name}-${i}`}
          file={f}
          onRemove={() => staged.remove(f)}
          onReplace={(described) => staged.replace(f, described)}
        />
      ))}
    </ul>
  );
}

/**
 * A file waiting to be sent: a picture shows itself, so the right one is
 * attached before it goes, and anything else shows its kind.
 */
function StagedFile({
  file,
  onRemove,
  onReplace,
}: {
  file: File;
  onRemove: () => void;
  /** Swaps in the same picture carrying a description. */
  onReplace: (described: File) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => {
      setUrl(null);
      URL.revokeObjectURL(next);
    };
  }, [file]);
  return (
    <li className="flex items-center gap-2 rounded-lg border border-edge bg-ground p-1 pr-1 text-sm">
      {url ? (
        <img
          src={url}
          alt=""
          // A picture that will not decode shows its kind instead.
          onError={() => setUrl(null)}
          className="size-9 shrink-0 rounded-md object-cover"
        />
      ) : (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-ink/[0.06] text-ink-faint">
          <Icon name={iconFor(file.type, file.name)} size={16} />
        </span>
      )}
      <span className="min-w-0 leading-tight">
        <span className="block max-w-[160px] truncate">{file.name}</span>
        <span className="block font-mono text-[11px] text-ink-faint">{formatBytes(file.size)}</span>
      </span>
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <StagedFileParts file={file} channelId={attachedIn.get(file)!} onReplace={onReplace} />
        </Suspense>
      </ErrorBoundary>
      <button
        onClick={onRemove}
        aria-label={`Remove ${file.name}`}
        className="touch-target flex size-6 shrink-0 items-center justify-center self-start rounded text-ink-faint transition-colors hover:text-alert"
      >
        <Icon name="close" size={14} />
      </button>
    </li>
  );
}

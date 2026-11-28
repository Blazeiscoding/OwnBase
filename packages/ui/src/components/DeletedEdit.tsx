import { useEffect, useRef, useState } from "react";
import type { ID, Message } from "@ownbase/protocol";
import { editDraftKey } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { readEditDraft } from "../lib/drafts.js";
import { preloadable } from "../lib/preloadable.js";

type Note = (typeof import("./DeletedEditNote.js"))["DeletedEditNote"];
/**
 * The note itself is out of the first download, since it is drawn only once
 * someone deletes a message being edited here. It is fetched as the workspace
 * opens, or when first wanted, and drawn directly from then on.
 */
const deletedEditNote = preloadable<Note>(() =>
  import("./DeletedEditNote.js").then((module) => module.DeletedEditNote),
);
export const loadDeletedEditNote = deletedEditNote.load;

/** A message deleted by someone else while it had an unsaved edit here. */
export interface DeletedEdit {
  id: ID;
  createdAt: number;
}

/**
 * Messages in this list deleted while they had an unsaved edit. The row and its
 * editor go with the message, so the edit is kept here, to show where the
 * message was until it is copied or discarded.
 */
export function useDeletedEdits(channelId: ID, rows: readonly Message[]): DeletedEdit[] {
  const client = useClient();
  const latest = useRef(rows);
  latest.current = rows;
  const [gone, setGone] = useState<DeletedEdit[]>([]);
  useEffect(
    () =>
      client.on("messageDeleted", (id) => {
        const row = latest.current.find((message) => message.id === id);
        if (!row) return;
        const edit = readEditDraft(client.state.drafts[editDraftKey(channelId, id)]);
        if (!edit?.text.trim()) return;
        setGone((list) =>
          list.some((entry) => entry.id === id)
            ? list
            : [...list, { id, createdAt: row.createdAt }],
        );
      }),
    [client, channelId],
  );
  return gone;
}

/**
 * The deleted edits that go just before each row, by when their message was
 * sent; the last slot holds those after every row.
 */
export function placeDeletedEdits(
  gone: readonly DeletedEdit[],
  rows: readonly Message[],
): DeletedEdit[][] {
  const slots: DeletedEdit[][] = rows.map(() => []);
  slots.push([]);
  for (const entry of gone) {
    const at = rows.findIndex((row) => row.createdAt > entry.createdAt);
    slots[at === -1 ? rows.length : at]!.push(entry);
  }
  return slots;
}

/** Where a message being edited here was, once someone else deleted it. */
export function DeletedEditNote(props: { channelId: ID; messageId: ID }) {
  const Note = deletedEditNote.loaded();
  const [, arrived] = useState(0);
  useEffect(() => {
    if (Note) return;
    let alive = true;
    loadDeletedEditNote().then(
      () => alive && arrived((version) => version + 1),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [Note]);
  return Note && <Note {...props} />;
}

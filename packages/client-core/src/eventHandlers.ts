import type { EphemeralEvent, ID, WorkspaceEvent } from "@ownbase/protocol";
import { unhandled } from "./messageCache.js";
import type { WorkspaceState } from "./workspaceState.js";

/**
 * How the client takes what the server tells it, one handler per kind of
 * event, each beside the code that owns what it changes, as the server's
 * own event registry is split by feature. The client merges every module's
 * handlers into one table, and the table's type asks for every kind, so a
 * new event without a handler does not compile.
 */

type EphemeralType = EphemeralEvent["type"];

/** An ephemeral event of one kind. */
export type EphemeralOf<T extends EphemeralType> = Extract<EphemeralEvent, { type: T }>;

/**
 * Handlers for some kinds of ephemeral event: each is given the event and
 * the state as it was when the event came. A handler may return a patch,
 * which is applied to the state for it.
 */
export type EphemeralHandlers<T extends EphemeralType> = {
  [K in T]: (event: EphemeralOf<K>, s: WorkspaceState) => Partial<WorkspaceState> | void;
};

/** A handler for every kind of ephemeral event. */
export type AllEphemeralHandlers = EphemeralHandlers<EphemeralType>;

type DurableType = WorkspaceEvent["type"];

/** A durable event of one kind. */
export type DurableOf<T extends DurableType> = Extract<WorkspaceEvent, { type: T }>;

/**
 * What else a durable event's handler is given, besides the event, the
 * state as it was when the event came, the patch it adds to and the event's
 * seq. The patch is applied once the handler is done, with the message
 * cache's own changes; the server's word on writes of this device's is told
 * after that.
 */
export interface DurableStep {
  /** Already in the snapshot this connection began with, which says how things are now. */
  inSnapshot: boolean;
  /** Marks a channel's content as changed by this event (for Activity and quotes). */
  changed(channelId: ID): void;
  /** Runs `tell` once the patch is applied. */
  heard(tell: () => void): void;
}

/**
 * Handlers for some kinds of durable event. The state, patch and seq are
 * passed on their own rather than in `DurableStep`, which keeps the
 * handlers small in the entry bundle.
 */
export type DurableHandlers<T extends DurableType> = {
  [K in T]: (
    event: DurableOf<K>,
    s: WorkspaceState,
    patch: Partial<WorkspaceState>,
    seq: number,
    step: DurableStep,
  ) => void;
};

/** A handler for every kind of durable event. */
export type AllDurableHandlers = DurableHandlers<DurableType>;

/** An ephemeral event's handler, as the client calls it: with whichever kind came. */
export type EphemeralHandler = (
  event: EphemeralEvent,
  s: WorkspaceState,
) => Partial<WorkspaceState> | void;

/** A durable event's handler, as the client calls it. */
export type DurableHandler = (
  event: WorkspaceEvent,
  s: WorkspaceState,
  patch: Partial<WorkspaceState>,
  seq: number,
  step: DurableStep,
) => void;

/**
 * Handlers by their event's kind, to look up with `handlerFor`. A map, since
 * the kind is whatever the frame says: one called "toString" must not find
 * what every object has.
 */
export function handlerTable<H>(handlers: object): ReadonlyMap<string, H> {
  return new Map(Object.entries(handlers) as [string, H][]);
}

/** The handler for this event. A kind this client does not know throws, as `unhandled` does. */
export function handlerFor<H>(table: ReadonlyMap<string, H>, event: { type: string }): H {
  const handle = table.get(event.type);
  // A check CodeQL knows, too: it asks for one before a name from outside picks what is called.
  if (typeof handle !== "function") return unhandled(event as never);
  return handle;
}

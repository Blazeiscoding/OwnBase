import {
  endpoints,
  EXPERIMENTAL_FEATURES,
  type ExperimentalFeature,
  type ExperimentalSettings,
} from "@ownbase/protocol";
import type { DatabaseSync } from "node:sqlite";
import type { ServerContext } from "../core/context.js";

/**
 * How long the database waits for the disk. FULL, as SQLite starts, makes
 * every commit wait until the write-ahead log is on the disk. NORMAL waits only
 * at a checkpoint, when the log is copied into the database: a commit costs far
 * less, and the file is never damaged, but a power cut or a crash of the
 * computer itself can lose the commits since the last checkpoint. A crash of
 * the server alone loses nothing, and closing the database checkpoints it.
 * What is lost may have reached people's apps, so each start with this on
 * gives the event log a new id (`eventLogId`), and they start over from it.
 */
export function applyFasterWrites(db: DatabaseSync, on: boolean): void {
  db.exec(`PRAGMA synchronous = ${on ? "NORMAL" : "FULL"}`);
}

/**
 * Workspace settings → Experimental: features still being tried out, each off
 * until the owner turns it on, each change recorded. Faster database writes
 * is applied to the open database at once, and at every start after.
 */
export function registerExperimental(ctx: ServerContext) {
  const { db, store, settings, route, lifecycle } = ctx;

  applyFasterWrites(db, settings.get("experimental").fasterWrites);

  route(endpoints.experimentalSettings, async ({ reply }) => {
    reply.header("cache-control", "no-store");
    return { settings: settings.get("experimental") };
  });

  route(endpoints.setExperimentalSettings, async ({ user: me, body }) => {
    if (lifecycle.closing) throw new Error("The workspace is stopping.");
    const before = settings.get("experimental");
    const after: ExperimentalSettings = { ...before };
    for (const feature of EXPERIMENTAL_FEATURES) {
      const on = body[feature];
      if (on !== undefined) after[feature] = on;
    }
    // The audit log keeps each feature that changed, with what it is now.
    const changed = Object.fromEntries(
      EXPERIMENTAL_FEATURES.filter((feature) => after[feature] !== before[feature]).map(
        (feature): [ExperimentalFeature, boolean] => [feature, after[feature]],
      ),
    );
    if (Object.keys(changed).length === 0) return { settings: before };
    store.transaction(() => {
      settings.set("experimental", after);
      store.audit.record({
        actorId: me.id,
        action: "workspace.experimental_changed",
        targetType: "workspace",
        targetId: null,
        details: changed,
      });
    });
    // Outside the transaction: SQLite takes no change to it inside one.
    if (after.fasterWrites !== before.fasterWrites) applyFasterWrites(db, after.fasterWrites);
    return { settings: after };
  });
}

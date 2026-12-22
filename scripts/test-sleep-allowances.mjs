// The sleeps tests had when ownbase/no-real-sleep came in (2026-12-22), by
// file: how many each may keep and why it waits. A file not listed may have
// none, and a listed file may not add one. Lower a count when you take a
// sleep out; remove the entry at zero. scripts/lint-rules.mjs reads this.
//
// Most wait to show that something does NOT happen, which no condition can
// wait for. The fix there is fake timers or an event that says the work is
// done. The rest run real timers in the code under test.
const NOTHING_HAPPENS = "waits to show that nothing more happens (no send, no event, no change)";

/** @type {Record<string, { count: number, why: string }>} */
export default {
  "apps/desktop/test/settings.test.ts": {
    count: 1,
    why: "a slow fake keychain, each answer faster than the one before",
  },
  "apps/desktop/test/tunnel.test.ts": {
    count: 2,
    why: "a real tunnel process: one exit before a listener, one that never comes",
  },
  "packages/client-core/test/callNotes.test.ts": {
    count: 3,
    why: `real recorder intervals; ${NOTHING_HAPPENS}`,
  },
  "packages/client-core/test/linkPreviews.test.ts": {
    count: 1,
    why: "a fake page that answers late",
  },
  "packages/client-core/test/outbox.test.ts": {
    count: 1,
    why: "a fake request that is slower on the wire",
  },
  "packages/client-core/test/preferences.test.ts": { count: 3, why: NOTHING_HAPPENS },
  "packages/client-core/test/profiles.test.ts": { count: 2, why: NOTHING_HAPPENS },
  "packages/client-core/test/recovery.test.ts": {
    count: 5,
    why: `the real reconnect backoff (3.5 s); ${NOTHING_HAPPENS}`,
  },
  "packages/client-core/test/unread.test.ts": { count: 2, why: NOTHING_HAPPENS },
  "packages/client-core/test/workspace.test.ts": { count: 3, why: NOTHING_HAPPENS },
  "packages/server/test/callNotes.test.ts": {
    count: 1,
    why: "a real expiry of a few milliseconds",
  },
  "packages/server/test/deliveryPump.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/server/test/forward.test.ts": {
    count: 1,
    why: "two messages a few milliseconds apart, by their timestamps",
  },
  "packages/server/test/integrations.test.ts": { count: 2, why: NOTHING_HAPPENS },
  "packages/server/test/invites.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/server/test/keywords.test.ts": {
    count: 1,
    why: "messages a few milliseconds apart, by their timestamps",
  },
  "packages/server/test/missedMail.test.ts": {
    count: 1,
    why: "past the real mail delay, set short for the test",
  },
  "packages/server/test/profiles.test.ts": { count: 2, why: NOTHING_HAPPENS },
  "packages/server/test/redact.test.ts": {
    count: 1,
    why: "the log stream's write, which has no event to wait for",
  },
  "packages/server/test/reminders.test.ts": {
    count: 1,
    why: "past a real reminder timer after a restart",
  },
  "packages/server/test/retentionRefresh.test.ts": {
    count: 1,
    why: "the real retention timer, set short for the test",
  },
  "packages/server/test/ringing.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/server/test/scheduledBackups.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/server/test/scheduledQueue.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/server/test/server.test.ts": {
    count: 3,
    why: NOTHING_HAPPENS,
  },
  "packages/server/test/shutdown.test.ts": {
    count: 2,
    why: "long enough for work left running after a stop to finish",
  },
  "packages/server/test/statusExpiry.test.ts": {
    count: 1,
    why: "a real gap between two runs of the server",
  },
  "packages/server/test/workspaceSettings.test.ts": { count: 1, why: NOTHING_HAPPENS },
  "packages/ui/test/activitySearch.dom.test.tsx": {
    count: 1,
    why: "past the search box's real typing pause",
  },
  "packages/ui/test/draftPersistence.dom.test.tsx": {
    count: 2,
    why: "past the real pause before a draft is written",
  },
  "packages/ui/test/draftsAcrossWindows.dom.test.tsx": {
    count: 4,
    why: "past the real pause before a draft is written, in two windows",
  },
  "packages/ui/test/draftsInIndexedDB.dom.test.tsx": {
    count: 2,
    why: "past the real pause before a draft is written",
  },
  "packages/ui/test/memberNotice.dom.test.tsx": { count: 1, why: NOTHING_HAPPENS },
  "packages/ui/test/pinsPanel.dom.test.tsx": { count: 1, why: NOTHING_HAPPENS },
  "packages/ui/test/readingPositionRestore.dom.test.tsx": { count: 1, why: NOTHING_HAPPENS },
  "packages/ui/test/serverNotice.dom.test.tsx": { count: 3, why: NOTHING_HAPPENS },
  "packages/ui/test/sidebarSections.dom.test.tsx": { count: 1, why: NOTHING_HAPPENS },
  "tests/e2e/desktop.spec.ts": {
    count: 2,
    why: `the page reports where it is a moment after; ${NOTHING_HAPPENS}`,
  },
  "tests/e2e/web/drafts.spec.ts": { count: 1, why: NOTHING_HAPPENS },
  "tests/e2e/web/layout.spec.ts": { count: 1, why: "a long press" },
  "tests/e2e/web/navigation.spec.ts": { count: 1, why: "a tooltip's hover delay" },
};

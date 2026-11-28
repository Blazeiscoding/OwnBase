import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadySnapshot, ServerToClient, User } from "@ownbase/protocol";
import { DEFAULT_WORKSPACE_PERMISSIONS } from "@ownbase/protocol";
import { WorkspaceClient } from "../src/index.js";
import { network } from "./network.js";

const net = network({ offline: true });

/**
 * A time out ends by itself (K24), and the server says nothing when it does,
 * so the client puts it away at its end by the server's clock.
 */
const self: User = {
  id: "U1",
  handle: "sam",
  displayName: "Sam",
  role: "member",
  canInvite: false,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

const ready = (over: Partial<ReadySnapshot>): ReadySnapshot => ({
  type: "ready",
  seq: 0,
  self,
  users: [self],
  channels: [],
  memberships: [],
  channelLastSeq: {},
  presence: {},
  savedMessageIds: [],
  mentionCounts: {},
  threadFollows: [],
  huddles: {},
  huddleRings: [],
  serverTime: Date.now(),
  reminders: [],
  channelRemovals: [],
  reactionsSeenAt: 0,
  unseenReactions: 0,
  pollChoices: {},
  sidebarSections: [],
  notifyDefault: "mentions",
  notifySchedule: null,
  friends: [],
  blocked: [],
  keywords: [],
  replayFrom: null,
  accessPolicy: "account_required",
  linkPreviews: true,
  customEmoji: [],
  emojiAddingAdminsOnly: false,
  workspacePermissions: DEFAULT_WORKSPACE_PERMISSIONS,
  userGroups: [],
  workspaceName: "W",
  workspaceId: "W1",
  iconVersion: null,
  ...over,
});

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.useRealTimers();
});

function client() {
  const c = new WorkspaceClient("http://127.0.0.1:9", "token");
  clients.push(c);
  c.connect();
  return { client: c, receive: (message: ServerToClient) => net.deliver(message) };
}

describe("a time out", () => {
  it("is put away at its end, by the server's clock", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { client: c, receive } = client();
    // The server's clock runs a minute ahead of this device's.
    receive(ready({ serverTime: 1_060_000, timeout: { until: 1_060_000 + 3_600_000 } }));
    expect(c.state.timeout).toEqual({ until: 4_660_000 });
    vi.advanceTimersByTime(3_600_000 - 1);
    expect(c.state.timeout).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(c.state.timeout).toBeNull();
  });

  it("follows the server when an admin gives one or ends it early", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { client: c, receive } = client();
    receive(ready({}));
    expect(c.state.timeout).toBeNull();
    receive({
      type: "ephemeral",
      event: { type: "timeout", timeout: { until: 2_000_000, reason: "Too many links" } },
    });
    expect(c.state.timeout).toEqual({ until: 2_000_000, reason: "Too many links" });
    receive({ type: "ephemeral", event: { type: "timeout", timeout: null } });
    expect(c.state.timeout).toBeNull();
    // The ended one's timer is gone with it, and a later one keeps its own.
    receive({ type: "ephemeral", event: { type: "timeout", timeout: { until: 3_000_000 } } });
    vi.advanceTimersByTime(1_000_000);
    expect(c.state.timeout).toEqual({ until: 3_000_000 });
    vi.advanceTimersByTime(1_000_000);
    expect(c.state.timeout).toBeNull();
  });
});

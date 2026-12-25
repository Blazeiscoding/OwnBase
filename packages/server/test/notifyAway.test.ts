import { expect, it } from "vitest";
import { groupMentionToken } from "@ownbase/protocol";
import { openDb } from "../src/db.js";
import { awayDecisions } from "../src/notifyAway.js";
import { Store } from "../src/store.js";

/**
 * Web push and the missed-message mail read what the notify rule weighs for
 * everyone in one go (server/DB-6). The rule itself is tested in the
 * protocol package; this checks that each person's decision is made from
 * their own settings, not a neighbour's in the same read.
 */
it("decides for each person from their own settings when read together", () => {
  const store = new Store(openDb(":memory:"));
  const person = (handle: string) =>
    store.people.create({
      handle,
      displayName: handle,
      passwordHash: "",
      salt: "",
      role: "member",
    });
  const sender = person("sender");
  const blocker = person("blocker");
  const threadMuter = person("muter");
  const grouped = person("grouped");
  const keyworder = person("keyworder");
  const sleeper = person("sleeper");
  const followsDefault = person("default");
  const quiet = person("quiet");
  const follower = person("follower");
  const gone = person("gone");
  const outsider = person("out");
  const members = [
    blocker,
    threadMuter,
    grouped,
    keyworder,
    sleeper,
    followsDefault,
    quiet,
    follower,
    gone,
  ];
  const channel = store.channels.create({
    type: "public",
    name: "launch",
    creatorId: sender.id,
    memberIds: [sender.id, ...members.map((m) => m.id)],
  });
  const now = Date.now();
  const rootId = store.messages.create({
    channelId: channel.id,
    userId: sender.id,
    text: "Plans",
    threadRootId: null,
    nonce: null,
  });
  store.people.setBlocked(blocker.id, sender.id, true);
  store.threads.setMute(threadMuter.id, rootId, true);
  // Replying in a thread follows it, at the default level of mentions.
  store.threads.autoFollow(rootId, follower.id, 1);
  const group = store.groups.create(
    {
      handle: "crew",
      name: "Crew",
      description: "",
      memberIds: [grouped.id],
      color: null,
      channelIds: [],
    },
    sender.id,
  );
  store.people.setKeywords(keyworder.id, ["deploy"]);
  store.channels.setPrefs(channel.id, sleeper.id, { notifyLevel: "all" });
  store.people.update(sleeper.id, { dndUntil: now + 60_000 });
  store.channels.setNotifyDefault(followsDefault.id, "all");
  store.people.update(gone.id, { deactivated: true });

  const reply = store.messages.get(
    store.messages.create({
      channelId: channel.id,
      userId: sender.id,
      text: `${groupMentionToken(group)} we deploy at noon`,
      threadRootId: rootId,
      nonce: null,
    }),
  )!;
  const ids = [...members, outsider].map((m) => m.id);
  const decisions = awayDecisions(store, ids, reply, channel, now);

  expect(Object.fromEntries(decisions)).toEqual({
    [blocker.id]: { notify: false, reason: "blocked" },
    [threadMuter.id]: { notify: false, reason: "thread-muted" },
    [grouped.id]: { notify: true, reason: "mention" },
    [keyworder.id]: { notify: true, reason: "keyword", keyword: "deploy" },
    [sleeper.id]: { notify: false, reason: "dnd" },
    [followsDefault.id]: { notify: true, reason: "all" },
    [quiet.id]: { notify: false, reason: "level" },
    [follower.id]: { notify: true, reason: "thread" },
    [outsider.id]: { notify: false, reason: "not-a-member" },
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { ID } from "@ownbase/protocol";
import { openDb } from "../src/db.js";
import { eventChannel, eventMessageId, writeEffects } from "../src/events/registry.js";
import { Store } from "../src/store.js";

/**
 * The badge a connected person sees is the last mention count they were told,
 * so every change that alters a count has to tell them. Here everyone is
 * connected and `badge` keeps the last count each was told.
 */
let db: DatabaseSync;
let store: Store;
let people: ID[];
let badges: Map<ID, Record<ID, number>>;
/** Everyone recounted, in order, since a test last emptied it. */
let recounted: ID[];

const badge = (userId: ID) => badges.get(userId) ?? {};
/** A change as a route makes one: committed whole, and what it tells sent after. */
const change = <T>(work: () => T): T => store.outbox.hold(() => store.transaction(work));
/** Past four people the counts come over later turns, one person a turn at least. */
const settle = async () => {
  for (let i = 0; i < people.length; i++) await new Promise((done) => setImmediate(done));
};

/** Sends as `posting` does: a sender who left a public channel joins it again. */
function post(
  channelId: ID,
  userId: ID,
  text: string,
  extra: {
    threadRootId?: ID | null;
    broadcast?: boolean;
    replyToId?: ID | null;
    createdAt?: number;
  } = {},
): ID {
  return change(() => {
    store.channels.addMember(channelId, userId);
    const id = store.messages.create({
      channelId,
      userId,
      text,
      threadRootId: extra.threadRootId ?? null,
      nonce: null,
      broadcast: extra.broadcast ?? false,
      replyToId: extra.replyToId ?? null,
      replyPing: true,
      imported: { createdAt: extra.createdAt ?? Date.now(), editedAt: null },
    });
    const event = { type: "message.created", message: store.messages.get(id)! } as const;
    const { seq } = store.appendEvent(event, eventChannel(event), eventMessageId(event));
    writeEffects(event, seq, store);
    return id;
  });
}

const makeGroup = (memberIds: ID[]) =>
  store.groups.create(
    { handle: "crew", name: "Crew", description: "", memberIds, color: null, channelIds: [] },
    people[0]!,
  ).id;
const room = (type: "public" | "private" | "dm", name: string, memberIds: ID[]) =>
  store.channels.create({ type, name, creatorId: memberIds[0]!, memberIds }).id;

beforeEach(() => {
  db = openDb(":memory:");
  store = new Store(db);
  people = Array.from(
    { length: 6 },
    (_, i) =>
      store.people.create({
        handle: `p${i}`,
        displayName: `P ${i}`,
        passwordHash: "",
        salt: "",
        role: i === 0 ? "owner" : "member",
      }).id,
  );
  badges = new Map();
  recounted = [];
  store.outbox.connect(
    {
      isOnline: () => true,
      anyoneOnline: () => true,
      tellPerson: (userId, event) => {
        if (event.type !== "mentions") return;
        recounted.push(userId);
        badges.set(userId, event.counts);
      },
      tellAdmins: () => {},
      updateChannelAccess: () => {},
    },
    (err) => {
      throw err;
    },
  );
});

afterEach(() => {
  store.outbox.close();
  db.close();
});

describe("someone's mention badge", () => {
  let channel: ID;
  let author: ID;
  let reader: ID;
  beforeEach(() => {
    [author, reader] = people as [ID, ID];
    channel = room("public", "general", people);
  });

  it("goes when they leave the channel, or are taken out of it", () => {
    post(channel, author, `<@${reader}>`);
    expect(badge(reader)).toEqual({ [channel]: 1 });
    change(() => store.channels.removeMember(channel, reader));
    expect(badge(reader)).toEqual({});
  });

  it("counts what named them in a thread they follow while they were away, once they are back", () => {
    const root = post(channel, author, "root");
    post(channel, reader, "following", { threadRootId: root });
    change(() => store.channels.removeMember(channel, reader));
    post(channel, author, `<@${reader}>`, { threadRootId: root });
    expect(badge(reader)).toEqual({});
    change(() => store.channels.inviteMember(channel, reader));
    expect(badge(reader)).toEqual({ [channel]: 1 });
  });

  it("goes when they reply past the mention in its thread", () => {
    const root = post(channel, author, "root");
    post(channel, author, `<@${reader}>`, { threadRootId: root });
    expect(badge(reader)).toEqual({ [channel]: 1 });
    recounted = [];
    post(channel, reader, "answer", { threadRootId: root });
    expect(badge(reader)).toEqual({});
    // The next reply passes no mention, so it costs no count.
    post(channel, reader, "and another", { threadRootId: root });
    expect(recounted).toEqual([reader]);
  });

  it("goes when they follow the thread the mention is in, which starts them caught up", () => {
    const root = post(channel, author, "root");
    post(channel, author, `<@${reader}>`, { threadRootId: root });
    expect(badge(reader)).toEqual({ [channel]: 1 });
    change(() => store.threads.setFollow(reader, root, true));
    expect(badge(reader)).toEqual({});
  });

  it("goes when an edit takes out a group they have left since", () => {
    const group = makeGroup([reader]);
    const message = post(channel, author, `<!subteam^${group}|@crew> hi`);
    expect(badge(reader)).toEqual({ [channel]: 1 });
    store.groups.update(group, { memberIds: [] });
    change(() => store.messages.edit(message, "never mind"));
    expect(badge(reader)).toEqual({});
  });

  it("is counted after the change when it puts many people back at once", async () => {
    const root = post(channel, author, "root");
    for (const id of people) post(channel, id, "following", { threadRootId: root });
    for (const id of people) change(() => store.channels.removeMember(channel, id));
    recounted = [];
    change(() => people.forEach((id) => store.channels.inviteMember(channel, id)));
    expect(recounted).toEqual([]);
    await settle();
    expect(recounted).toEqual(people);

    // Nobody has a thread in a new channel, so making one counts nobody.
    recounted = [];
    change(() => room("public", "launch", people));
    await settle();
    expect(recounted).toEqual([]);
  });
});

/**
 * How many unread mentions someone has in each conversation, worked out from
 * the plain rows and from whom each message named as it was written. Shares no
 * SQL with the server's count, so the two cannot be wrong together.
 */
function countByHand(userId: ID, named: Map<ID, Set<ID | "room">>): Record<ID, number> {
  type Row = Record<string, string | number | null>;
  const rows = (sql: string, ...params: ID[]) => db.prepare(sql).all(...params) as Row[];
  const blocked = new Set(
    rows("SELECT blocked_id FROM user_blocks WHERE user_id = ?", userId).map((r) => r.blocked_id),
  );
  const follows = new Map(
    rows("SELECT * FROM thread_follows WHERE user_id = ?", userId).map((r) => [r.root_id, r]),
  );
  const counts: Record<ID, number> = {};
  for (const member of rows("SELECT * FROM channel_members WHERE user_id = ?", userId)) {
    const channelId = String(member.channel_id);
    const channelRead = Number(member.last_read_seq);
    const messages = rows("SELECT * FROM messages WHERE channel_id = ?", channelId);
    const standing = new Set(messages.filter((m) => m.deleted_at === null).map((m) => m.id));
    const unread = messages.filter((m) => {
      const who = named.get(String(m.id))!;
      if (!standing.has(m.id) || m.user_id === userId || blocked.has(m.user_id!)) return false;
      if (!who.has(userId) && !who.has("room")) return false;
      const seq = Number(m.seq);
      if (m.thread_root_id === null) return seq > channelRead;
      if (!standing.has(m.thread_root_id!)) return false;
      const follow = follows.get(m.thread_root_id);
      if (seq <= Number(follow ? follow.last_read_seq : member.replies_read_seq)) return false;
      // Seen in the channel, unless its thread was marked unread since.
      const held = follow?.unread_hold != null && channelRead <= Number(follow.unread_hold);
      return !(m.broadcast === 1 && seq <= channelRead && !held);
    });
    if (unread.length > 0) counts[channelId] = unread.length;
  }
  return counts;
}

describe("everyone's badges through a random history", () => {
  it("say what a count by hand says after every step", async () => {
    let rng = 11;
    // The high bits: an LCG's low bits repeat too soon to reach every choice.
    const random = (n: number) => {
      rng = (rng * 1103515245 + 12345) % 2 ** 31;
      return Math.floor((rng / 2 ** 31) * n);
    };
    const pickOne = <T>(values: readonly T[]) => values[random(values.length)]!;

    const open = room("public", "open", people);
    const closed = room("private", "closed", people);
    const direct = room("dm", "", [people[1]!, people[2]!]);
    const crew = makeGroup([people[2]!, people[3]!]);
    const named = new Map<ID, Set<ID | "room">>();
    let live: { id: ID; channelId: ID; userId: ID; root: ID | null; pinged: ID | null }[] = [];
    let clock = 1_000;

    const words = () =>
      pickOne([
        "plain words",
        `<@${pickOne(people)}> hi`,
        `<@${pickOne(people)}> and <@${pickOne(people)}>`,
        "<!channel> all",
        `<!subteam^${crew}|@crew> look`,
      ]);
    const whom = (channelId: ID, text: string, pinged: ID | null) => {
      const who = new Set<ID | "room">(people.filter((id) => text.includes(`<@${id}>`)));
      if (text.includes("<!channel>") && channelId !== direct) who.add("room");
      if (text.includes("<!subteam^"))
        for (const id of store.groups.get(crew)!.memberIds)
          if (store.channels.isMember(channelId, id)) who.add(id);
      if (pinged) who.add(pinged);
      return who;
    };
    const seqOf = (id: ID) => store.messages.get(id)!.seq;

    const actions: Record<string, (me: ID) => boolean | void> = {
      send(me) {
        const channelId = pickOne([open, closed, direct]);
        if (channelId !== open && !store.channels.isMember(channelId, me)) return false;
        const here = live.filter((m) => m.channelId === channelId);
        const roots = here.filter((m) => !m.root).slice(-5);
        const root = roots.length > 0 && random(3) > 0 ? pickOne(roots).id : null;
        const answerable = here.filter((m) => m.root === root);
        const target = answerable.length > 0 && random(4) === 0 ? pickOne(answerable) : null;
        const pinged = target && target.userId !== me ? target.userId : null;
        const text = words();
        // A send joins first, so a group names its sender too.
        if (!store.channels.isMember(channelId, me))
          change(() => store.channels.addMember(channelId, me));
        const id = post(channelId, me, text, {
          threadRootId: root,
          broadcast: root !== null && random(3) === 0,
          replyToId: target?.id ?? null,
          createdAt: clock++,
        });
        named.set(id, whom(channelId, text, pinged));
        live.push({ id, channelId, userId: me, root, pinged });
      },
      readChannel(me) {
        const m = pickOne(live);
        change(() => store.channels.markRead(m.channelId, me, seqOf(m.id)));
      },
      readThread(me) {
        const m = pickOne(live);
        change(() => store.threads.markRead(me, m.root ?? m.id, seqOf(m.id)));
      },
      unreadChannel(me) {
        const m = pickOne(live);
        change(() => store.channels.markUnread(m.channelId, me, seqOf(m.id)));
      },
      unreadThread(me) {
        const m = pickOne(live);
        change(() => store.threads.markUnread(me, m.root ?? m.id, seqOf(m.id)));
      },
      follow(me) {
        const m = pickOne(live);
        change(() => store.threads.setFollow(me, m.root ?? m.id, random(3) > 0));
      },
      mute(me) {
        const m = pickOne(live);
        change(() => store.threads.setMute(me, m.root ?? m.id, random(2) === 0));
      },
      block(me) {
        const other = pickOne(people.filter((id) => id !== me));
        change(() => store.people.setBlocked(me, other, random(3) === 0));
      },
      leave: (me) => change(() => store.channels.removeMember(pickOne([open, closed]), me)),
      comeBack: (me) => change(() => store.channels.inviteMember(pickOne([open, closed]), me)),
      group: () =>
        void store.groups.update(crew, { memberIds: people.filter(() => random(2) === 0) }),
      edit() {
        const m = pickOne(live.slice(-12));
        const text = words();
        // Whoever a reply notified stays named, until what it answers is gone.
        const answered = store.messages.get(m.id)!.replyTo;
        change(() => store.messages.edit(m.id, text));
        named.set(m.id, whom(m.channelId, text, answered ? m.pinged : null));
      },
      delete() {
        const doomed = pickOne(live);
        const gone = live.filter((m) => m.root === doomed.id || m === doomed);
        change(() => gone.forEach((m) => store.messages.delete(m.id)));
        live = live.filter((m) => !gone.includes(m));
      },
      retention() {
        if (live.length < 40) return false;
        change(() => store.messages.purgeBefore(clock - 200, { roots: 3 }));
        live = live.filter((m) => store.messages.get(m.id));
      },
    };
    // Sends come up more often, so there is always something to read, edit and remove.
    const kinds = [...Object.keys(actions), "send", "send", "send", "send", "readChannel", "edit"];
    const happened: Record<string, number> = {};
    const stale: string[] = [];
    for (let step = 0; step < 1_200; step++) {
      const kind = live.length < 5 ? "send" : pickOne(kinds);
      if (actions[kind]!(pickOne(people)) === false) continue;
      happened[kind] = (happened[kind] ?? 0) + 1;
      await settle();
      people.forEach((id, i) => {
        const shown = Object.entries(badge(id)).sort();
        const counted = Object.entries(countByHand(id, named)).sort();
        if (JSON.stringify(shown) !== JSON.stringify(counted))
          stale.push(`step ${step}, after ${kind}: p${i}`);
      });
    }
    expect(stale).toEqual([]);
    for (const kind of Object.keys(actions)) expect(happened[kind], kind).toBeGreaterThan(10);
  }, 30_000);
});

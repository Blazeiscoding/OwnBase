import {
  ERROR_CODES,
  SHARE_CODE_TTL_MS,
  WORKSPACE_ICON_MAX_BYTES,
  type ErrorCode,
  decodeShareCode,
  encodeShareCode,
  endpoints,
  type Channel,
  type ID,
  type Message,
} from "@ownbase/protocol";
import type { FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { PassThrough } from "node:stream";
import { hashToken } from "../auth.js";
import { requireChannelAccess, type ServerContext } from "../core/context.js";
import { checkedPicture, type WorkspaceIcon } from "../core/workspaceIcon.js";
import type { Files } from "../files/feature.js";
import { eventChannel } from "../events/registry.js";
import { HttpError } from "../httpError.js";
import type { Posting } from "../messages/posting.js";
import { createApply } from "./apply.js";
import { PeerError, peerCalls, peerUrlRefusal, type PeerTarget } from "./peer.js";
import { personWireOf, wireEventsFor } from "./relay.js";
import { proofOf, verifySignature } from "./signing.js";
import type { LinkRow } from "./store.js";
import {
  BATCH_MAX,
  acceptAnswer,
  acceptRequest,
  eventsAnswer,
  eventsBody,
  verifyAnswer,
  verifyRequest,
  type AcceptAnswer,
  type FileWire,
  type MessageWire,
  type PersonWire,
  type WireEvent,
} from "./wire.js";

/**
 * Shared channels (K32): one channel kept by two OwnBase servers. Pairing
 * by share code, the changes each side sends the other, and stopping.
 *
 * Each server keeps its own copy of the channel, with its own members and
 * rules. What this workspace's people do there is queued, in the same
 * transaction as the change, and sent in order; what the other workspace's
 * people do arrives the same way and is applied as if done here.
 */

/** Files copied in from other servers at once; the rest wait their turn. */
const COPIES_IN = 4;
/** Files one link may have this server send at once. */
const COPIES_OUT_PER_LINK = 4;

/** At most `limit` at once; the rest wait, first come first served. */
class Turns {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly limit: number) {}

  /** Waits for a turn, and gives back what ends it. */
  async take(): Promise<() => void> {
    if (this.running >= this.limit) await new Promise<void>((go) => this.waiting.push(go));
    else this.running++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiting.shift();
      // The turn passes straight on, so `running` stays as it is.
      if (next) next();
      else this.running--;
    };
  }
}

/** How soon a failed delivery is tried again, doubling up to the longest. */
const RETRY_FIRST_MS = 5_000;
const RETRY_LONGEST_MS = 10 * 60_000;
/** How often links waiting to try again are looked at. */
const RETRY_SWEEP_MS = 15_000;

export function registerSharing(
  ctx: ServerContext,
  deps: {
    posting: Posting;
    updateMessage(existing: Message, text: string): Message;
    removeMessage(existing: Message): void;
    files: Pick<Files, "keepStream" | "openBlob" | "maxFileSize">;
  },
) {
  const { store, settings, route, mutate, onRecorded, onPublished, network, lifecycle, log } = ctx;
  const allowPrivate = ctx.opts.allowPrivateHooks === true;
  const calls = peerCalls({ allowPrivate, signal: lifecycle.signal });

  const workspaceId = () => settings.get("workspaceId");
  const workspaceName = () => settings.get("workspaceName");

  const target = (link: LinkRow): PeerTarget => ({ url: link.peer_url!, secret: link.secret });

  /** Files being copied in from other servers, all links together. */
  const copiesIn = new Turns(COPIES_IN);
  /** Files being sent to the other server, by link. */
  const copiesOut = new Map<ID, number>();
  const linkPath = (link: LinkRow, rest: string) =>
    `/api/federation/v1/links/${encodeURIComponent(link.peer_link_id!)}/${rest}`;

  /** This server's address, which the other one reaches it on, or why sharing cannot start. */
  const ownUrl = (): string => {
    const url = network.publicUrl();
    if (!url)
      throw new HttpError(
        409,
        "no_public_url",
        "Sharing a channel needs this server's public address, so the other workspace can reach it. Start it with --public-url, or open it to the internet first.",
      );
    const refused = peerUrlRefusal(url, allowPrivate);
    if (refused) throw new HttpError(409, "no_public_url", refused);
    return url.replace(/\/+$/, "");
  };

  /** Whether `userId` is one of this workspace's own people. */
  const ours = (userId: ID): boolean => {
    const user = store.people.get(userId);
    return !!user && !user.remote;
  };

  const linkView = (link: LinkRow) => store.sharing.view(store.sharing.get(link.id) ?? link);

  // ---------- what is sent ----------

  /** Links with changes queued in the transaction under way, to send once it commits. */
  const touched = new Set<ID>();

  onRecorded((envelope) => {
    const { event } = envelope;
    const links: LinkRow[] = [];
    if (event.type === "user.updated") {
      if (event.user.remote) return;
      for (const link of store.sharing.active())
        if (store.channels.isMember(link.channel_id!, event.user.id)) links.push(link);
      for (const link of links)
        enqueue(link, [{ type: "person", person: personWireOf(event.user) }]);
      return;
    }
    const channelId = eventChannel(event);
    if (!channelId) return;
    const link = store.sharing.activeForChannel(channelId);
    if (!link) return;
    enqueue(link, wireEventsFor(store, link, envelope));
  });

  const enqueue = (link: LinkRow, events: WireEvent[]): void => {
    for (const event of events) store.sharing.enqueue(link.id, JSON.stringify(event));
    if (events.length > 0) touched.add(link.id);
  };

  onPublished(() => {
    for (const id of touched) kick(id);
    touched.clear();
  });

  const delivering = new Set<ID>();

  /** Sends what is waiting for a link, soon, unless it is being sent already. */
  const kick = (linkId: ID): void => {
    if (lifecycle.closing || delivering.has(linkId)) return;
    setImmediate(() => void deliver(linkId));
  };

  const errorWords = (err: unknown): string =>
    err instanceof PeerError ? err.message : err instanceof Error ? err.message : String(err);

  /** Sends a link's waiting changes in order, in batches, until none wait or a try fails. */
  const deliver = async (linkId: ID): Promise<void> => {
    if (lifecycle.closing || delivering.has(linkId)) return;
    delivering.add(linkId);
    try {
      for (;;) {
        const link = store.sharing.get(linkId);
        if (!link || link.state !== "active" || lifecycle.closing) return;
        const batch = store.sharing.pending(linkId, BATCH_MAX);
        if (batch.length === 0) return;
        const from = batch[0]!.n;
        const last = batch[batch.length - 1]!.n;
        let receivedUpto: number;
        try {
          const answer = await calls.post(target(link), linkPath(link, "events"), {
            from,
            events: batch.map((row) => JSON.parse(row.body) as WireEvent),
            workspaceName: workspaceName(),
          });
          receivedUpto = eventsAnswer.parse(answer).receivedUpto;
        } catch (err) {
          if (err instanceof PeerError && err.code === "link_ended") {
            endHere(link, "peer");
            return;
          }
          const delay = Math.min(
            RETRY_LONGEST_MS,
            RETRY_FIRST_MS * 2 ** Math.min(link.attempts, 10),
          );
          store.sharing.failed(linkId, errorWords(err), Date.now() + delay);
          return;
        }
        if (receivedUpto >= from - 1) {
          store.sharing.confirmed(linkId, Math.min(receivedUpto, last));
          continue;
        }
        // The other server has less than it confirmed before, as after it was restored from a backup.
        store.sharing.rewind(linkId, receivedUpto);
        const again = store.sharing.pending(linkId, 1)[0];
        if (!again || again.n !== receivedUpto + 1) {
          store.sharing.failed(
            linkId,
            "The other server is missing earlier changes that are no longer here to send. Stop sharing and share the channel again.",
            Date.now() + RETRY_LONGEST_MS,
          );
          return;
        }
      }
    } finally {
      delivering.delete(linkId);
    }
  };

  /** Tries every link that has changes waiting and whose wait is over. */
  const sweep = (): void => {
    const now = Date.now();
    for (const link of store.sharing.active())
      if ((link.next_attempt_at ?? 0) <= now && store.sharing.waiting(link.id) > 0) kick(link.id);
  };
  lifecycle.onStart(() => {
    sweep();
    lifecycle.every(RETRY_SWEEP_MS, sweep);
  });
  lifecycle.onDrain(async () => {
    while (delivering.size > 0) await new Promise((resolve) => setTimeout(resolve, 20));
  });

  // ---------- what arrives ----------

  /**
   * Copies a message's files from the other server, each within this
   * server's own size limit and storage. One that does not fit, or does not
   * come, is left out, and the message says so.
   */
  const fetchFiles = async (link: LinkRow, message: MessageWire, authorId: ID): Promise<ID[]> => {
    const ids: ID[] = [];
    for (const file of message.files) {
      if (file.size > deps.files.maxFileSize) continue;
      const release = await copiesIn.take();
      try {
        const kept = await copyIn(link, file, authorId);
        if (kept) ids.push(kept);
      } catch (err) {
        log.warn({ err, linkId: link.id }, "could not copy a file from a shared channel");
      } finally {
        release();
      }
    }
    return ids;
  };

  /**
   * One file from the other server, written to disk as it comes, never held
   * whole: the bytes go straight from the answer into the blob, cut off past
   * the size the message gave. Either side stopping stops both, and the blob
   * is removed.
   */
  const copyIn = async (link: LinkRow, file: FileWire, authorId: ID): Promise<ID | null> => {
    const bytes = new PassThrough();
    const kept = deps.files.keepStream({
      channelId: link.channel_id!,
      userId: authorId,
      name: file.name,
      mime: file.mime,
      ...(file.voice ? { voice: file.voice } : {}),
      size: file.size,
      body: bytes,
    });
    const got = calls.download(
      target(link),
      linkPath(link, `files/${encodeURIComponent(file.id)}`),
      file.size,
      bytes,
    );
    // A refusal, or a call that fails before any bytes, never touches the stream.
    got.catch((err: unknown) => bytes.destroy(err instanceof Error ? err : undefined));
    const [copied, fetched] = await Promise.allSettled([kept, got]);
    if (copied.status === "rejected") throw copied.reason;
    const meta = copied.value;
    // Not kept here (no room, or larger than this server takes): the call was cut off for it.
    if (!meta) return null;
    if (fetched.status === "rejected") {
      // Whole on disk, yet the call failed after: keep nothing a failure brought.
      store.transaction(() => {
        store.files.delete([meta.id]);
        store.files.queueDeletions([meta.id]);
      });
      throw fetched.reason;
    }
    return meta.id;
  };

  /** Brings someone's picture over when it is not the one this copy has. */
  const personCopied = (link: LinkRow, person: PersonWire, userId: ID): void => {
    const here = store.people.get(userId);
    if (!here || (here.avatarVersion ?? null) === (person.avatarVersion ?? null)) return;
    ctx.background.run("shared channel picture", async () => {
      let picture: WorkspaceIcon | null = null;
      if (person.avatarVersion) {
        const got = await calls.get(
          target(link),
          linkPath(link, `people/${encodeURIComponent(person.id)}/avatar`),
          WORKSPACE_ICON_MAX_BYTES,
        );
        picture = checkedPicture(got.bytes, got.type, "profile picture");
      }
      mutate((emit) => {
        if (!store.people.get(userId)?.remote) return;
        emit({ type: "user.updated", user: store.people.setAvatar(userId, picture) });
      });
    });
  };

  const apply = createApply({
    store,
    mutate,
    posting: deps.posting,
    updateMessage: deps.updateMessage,
    removeMessage: deps.removeMessage,
    log,
    fetchFiles,
    personCopied,
  });

  /** Each link's changes are applied one batch at a time. */
  const applying = new Map<ID, Promise<unknown>>();

  /** A link the other server names, checked against the signature its request carries. */
  const signedLink = (
    req: FastifyRequest,
    id: ID,
    body: Buffer,
    states: readonly LinkRow["state"][],
  ): LinkRow => {
    ctx.ration("federation", `link:${id}`);
    const link = store.sharing.get(id);
    if (!link || !link.secret) throw new HttpError(404, "link_not_found");
    if (!verifySignature(link.secret, req.method, req.url, body, req.headers))
      throw new HttpError(401, "bad_signature", "That request was not signed for this link.");
    if (link.state === "ended" && !states.includes("ended"))
      throw new HttpError(410, "link_ended", "This channel is no longer shared.");
    if (!states.includes(link.state)) throw new HttpError(409, "link_not_ready");
    return link;
  };

  const readJson = (body: Buffer): unknown => {
    try {
      return JSON.parse(body.toString("utf8")) as unknown;
    } catch {
      throw new HttpError(400, "invalid_request", "The body is not JSON.");
    }
  };

  /** Takes the other workspace's new name, wherever this side shows it. */
  const renamePeer = (link: LinkRow, name: string): void => {
    if (name === link.peer_name) return;
    mutate((emit) => {
      store.sharing.setPeerName(link.id, name);
      if (link.channel_id) {
        store.sharing.markChannel(link.channel_id, name, link.state === "ended");
        emit({ type: "channel.updated", channel: store.channels.get(link.channel_id)! });
      }
      for (const id of store.sharing.renamePeer(link.peer_workspace_id!, name))
        emit({ type: "user.updated", user: store.people.get(id)! });
    });
  };

  /** Stops a link on this side, keeping everything the channel has. */
  /**
   * Stops a link on this side, keeping everything the channel has. `by` is
   * the admin here who stopped it, or "peer" when the other server did.
   */
  const endHere = (link: LinkRow, by: ID | "peer"): void => {
    mutate((emit) => {
      if (!store.sharing.end(link.id)) return;
      if (link.channel_id && link.state === "active") {
        store.sharing.markChannel(link.channel_id, link.peer_name, true);
        const channel = store.channels.get(link.channel_id)!;
        emit({ type: "channel.updated", channel });
        store.audit.record({
          actorId: by === "peer" ? null : by,
          action: "channel.share_stopped",
          targetType: "channel",
          targetId: channel.id,
          details: {
            name: channel.name,
            workspace: link.peer_name,
            ...(by === "peer" ? { by: "peer" } : {}),
          },
        });
      }
    });
  };

  route(endpoints.federationVerify, async ({ req, params, body }) => {
    const link = signedLink(req, params.id, body, ["joining"]);
    const { challenge } = verifyRequest.parse(readJson(body));
    return { proof: proofOf(link.secret!, challenge) };
  });

  route(endpoints.federationEvents, async ({ req, params, body }) => {
    const link = signedLink(req, params.id, body, ["active"]);
    const batch = eventsBody.parse(readJson(body));
    const previous = applying.get(link.id) ?? Promise.resolve();
    const run = previous.then(async () => {
      if (batch.workspaceName) renamePeer(store.sharing.get(link.id)!, batch.workspaceName);
      let upto = store.sharing.get(link.id)!.received_upto;
      for (const [i, event] of batch.events.entries()) {
        const n = batch.from + i;
        if (n <= upto) continue;
        if (n > upto + 1) break;
        const now = store.sharing.get(link.id);
        if (!now || now.state !== "active") break;
        await apply(now, event);
        store.sharing.received(link.id, n);
        upto = n;
      }
      return upto;
    });
    const settled = run.catch(() => {});
    applying.set(link.id, settled);
    void settled.then(() => {
      if (applying.get(link.id) === settled) applying.delete(link.id);
    });
    return { receivedUpto: await run };
  });

  /**
   * A file of this workspace's, on a message in the link's channel, streamed
   * from disk rather than read into memory. A few at a time per link, which
   * an OwnBase server on the other side never goes past, since it copies one
   * file at a time; past that, a link is told to wait.
   */
  route(endpoints.federationFile, async ({ req, reply, params }) => {
    const link = signedLink(req, params.id, Buffer.alloc(0), ["active"]);
    const file = store.files.get(params.fileId);
    // A picture's preview (O22) is not sent: the copy there is shown whole.
    if (!file || file.previewOf || file.channelId !== link.channel_id || !ours(file.userId))
      throw new HttpError(404, "file_not_found");
    const sending = copiesOut.get(link.id) ?? 0;
    if (sending >= COPIES_OUT_PER_LINK)
      throw new HttpError(429, "too_many_requests", "Too many files at once.", 5);
    copiesOut.set(link.id, sending + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const now = (copiesOut.get(link.id) ?? 1) - 1;
      if (now > 0) copiesOut.set(link.id, now);
      else copiesOut.delete(link.id);
    };
    const blob = await deps.files.openBlob(file.id).catch(() => null);
    if (!blob) {
      release();
      throw new HttpError(404, "file_not_found");
    }
    // Finished, failed or cut off by the other side: the stream closes its file either way.
    reply.raw.once("close", release);
    // Gone while the file was opened, so no close is still to come.
    if (reply.raw.destroyed) {
      release();
      blob.stream.destroy();
      return reply;
    }
    return reply
      .header("content-type", file.mime)
      .header("content-length", String(blob.size))
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "no-store")
      .send(blob.stream);
  });

  /** The picture of one of this workspace's people in the link's channel. */
  route(endpoints.federationAvatar, async ({ req, reply, params }) => {
    const link = signedLink(req, params.id, Buffer.alloc(0), ["active"]);
    const picture =
      ours(params.userId) && store.channels.isMember(link.channel_id!, params.userId)
        ? store.people.avatar(params.userId)
        : null;
    if (!picture) throw new HttpError(404, "no_avatar");
    return reply
      .header("content-type", picture.type)
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "no-store")
      .send(Buffer.from(picture.bytes));
  });

  route(endpoints.federationEnd, async ({ req, params, body }) => {
    const link = signedLink(req, params.id, body, ["active", "joining", "ended"]);
    endHere(link, "peer");
    return { ok: true };
  });

  route(endpoints.federationAccept, async ({ req, body }) => {
    ctx.ration("publicByAddress", network.callerAddress(req));
    const asked = acceptRequest.parse(readJson(body));
    const unknownCode = () =>
      new HttpError(
        404,
        "code_not_found",
        "That share code is not known here, or it was already used. Ask for a new one.",
      );
    const offered = store.sharing.get(asked.linkId);
    if (!offered || offered.state !== "invited" || !offered.channel_id) throw unknownCode();
    if ((offered.code_expires_at ?? 0) <= Date.now())
      throw new HttpError(410, "code_expired", "That share code has expired. Ask for a new one.");
    const refused = peerUrlRefusal(asked.peerUrl, allowPrivate);
    if (refused) throw new HttpError(400, "bad_peer_url", refused);
    ownUrl();
    if (asked.workspaceId === workspaceId())
      throw new HttpError(
        400,
        "same_workspace",
        "A channel cannot be shared with its own workspace.",
      );
    const link = store.sharing.claim(asked.linkId, hashToken(asked.token));
    if (!link) throw unknownCode();

    const peerUrl = asked.peerUrl.replace(/\/+$/, "");
    try {
      const challenge = randomBytes(24).toString("hex");
      const answer = verifyAnswer.parse(
        await calls.post(
          { url: peerUrl, secret: asked.secret },
          `/api/federation/v1/links/${encodeURIComponent(asked.peerLinkId)}/verify`,
          { challenge },
        ),
      );
      if (answer.proof !== proofOf(asked.secret, challenge)) throw new Error("wrong proof");
    } catch (err) {
      store.sharing.unclaim(link.id);
      log.warn({ err, peerUrl }, "a server using a share code did not answer at its address");
      throw new HttpError(
        502,
        "verify_failed",
        "This server could not reach yours at the address yours gave, so the channel was not shared.",
      );
    }

    const channel = store.channels.get(link.channel_id!);
    if (!channel || channel.archived) {
      store.sharing.end(link.id);
      throw unknownCode();
    }
    const people = mutate((emit) => {
      store.sharing.activate(link.id, {
        channelId: channel.id,
        peerUrl,
        peerName: asked.workspaceName,
        peerWorkspaceId: asked.workspaceId,
        peerLinkId: asked.peerLinkId,
        secret: asked.secret,
      });
      store.sharing.markChannel(channel.id, asked.workspaceName, false);
      emit({ type: "channel.updated", channel: store.channels.get(channel.id)! });
      return store.channels
        .memberIds(channel.id)
        .map((id) => store.people.get(id))
        .filter((user) => !!user && !user.remote)
        .slice(0, 5000);
    });
    const answer: AcceptAnswer = {
      workspaceId: workspaceId(),
      workspaceName: workspaceName(),
      channel: { name: channel.name, topic: channel.topic, description: channel.description },
      people: people.map((user) => personWireOf(user!)),
      memberIds: people.map((user) => user!.id),
    };
    return answer;
  });

  // ---------- owners and admins ----------

  route(endpoints.listSharedChannels, async () => ({
    links: store.sharing.list().map((link) => store.sharing.view(link)),
  }));

  route(endpoints.shareChannel, async ({ user: me, body }) => {
    const url = ownUrl();
    const channel = requireChannelAccess(store, body.channelId, me);
    if (channel.type !== "public" && channel.type !== "private")
      throw new HttpError(
        400,
        "not_shareable",
        "Only channels can be shared, not direct messages.",
      );
    if (channel.archived) throw new HttpError(400, "channel_archived");
    const live = store.sharing.liveForChannel(channel.id);
    if (live && live.state !== "invited")
      throw new HttpError(
        409,
        "already_shared",
        "This channel is already shared with another workspace.",
      );
    const token = randomBytes(24).toString("base64url");
    const link = store.transaction(() => {
      const offered = store.sharing.offer(
        channel.id,
        me.id,
        hashToken(token),
        Date.now() + SHARE_CODE_TTL_MS,
      );
      store.audit.record({
        actorId: me.id,
        action: "channel.share_code_made",
        targetType: "channel",
        targetId: channel.id,
        details: { name: channel.name },
      });
      return offered;
    });
    return {
      link: store.sharing.view(link),
      code: encodeShareCode({ url, linkId: link.id, token }),
    };
  });

  route(endpoints.acceptSharedChannel, async ({ user: me, body }) => {
    const code = decodeShareCode(body.code);
    if (!code) throw new HttpError(400, "bad_code", "That is not a share code.");
    const url = ownUrl();
    const refused = peerUrlRefusal(code.url, allowPrivate);
    if (refused) throw new HttpError(400, "bad_peer_url", refused);
    if (code.url === url)
      throw new HttpError(
        400,
        "same_workspace",
        "A channel cannot be shared with its own workspace.",
      );
    if (store.channels.byName(body.name)) throw new HttpError(409, "name_taken");

    const secret = randomBytes(32).toString("hex");
    const joining = store.sharing.startJoining({ peerUrl: code.url, secret, createdBy: me.id });
    let answer: AcceptAnswer;
    try {
      answer = acceptAnswer.parse(
        await calls.post(
          { url: code.url, secret: null },
          "/api/federation/v1/accept",
          {
            linkId: code.linkId,
            token: code.token,
            peerUrl: url,
            peerLinkId: joining.id,
            secret,
            workspaceId: workspaceId(),
            workspaceName: workspaceName(),
          },
          25_000,
        ),
      );
    } catch (err) {
      store.sharing.dropJoining(joining.id);
      // The other server's refusal, in its words, under its code when it is one of ours.
      const code = (known: string): ErrorCode =>
        (ERROR_CODES as readonly string[]).includes(known) ? (known as ErrorCode) : "peer_refused";
      if (err instanceof PeerError && err.status !== null && err.status < 500)
        throw new HttpError(400, code(err.code), err.message);
      throw new HttpError(
        502,
        err instanceof PeerError && err.status !== null ? code(err.code) : "peer_failed",
        err instanceof PeerError ? err.message : "The other workspace did not answer as expected.",
      );
    }

    const peer = answer.workspaceId;
    let channel: Channel;
    try {
      channel = mutate((emit) => {
        if (store.channels.byName(body.name)) throw new HttpError(409, "name_taken");
        const made = store.channels.create({
          type: body.type,
          name: body.name,
          topic: answer.channel.topic,
          description: answer.channel.description,
          creatorId: me.id,
          memberIds: [me.id],
        });
        store.sharing.activate(joining.id, {
          channelId: made.id,
          peerUrl: code.url,
          peerName: answer.workspaceName,
          peerWorkspaceId: peer,
          peerLinkId: code.linkId,
          secret,
        });
        store.sharing.markChannel(made.id, answer.workspaceName, false);
        const shared = store.channels.get(made.id)!;
        emit({ type: "channel.created", channel: shared });
        emit({ type: "member.joined", channelId: made.id, userId: me.id });
        store.audit.record({
          actorId: me.id,
          action: "channel.share_joined",
          targetType: "channel",
          targetId: made.id,
          details: { name: made.name, workspace: answer.workspaceName },
        });
        const local = new Map<string, ID>();
        const link = store.sharing.get(joining.id)!;
        for (const person of answer.people) {
          const { user, created } = store.sharing.upsertPerson(peer, answer.workspaceName, person);
          emit({ type: created ? "user.joined" : "user.updated", user });
          local.set(person.id, user.id);
          personCopied(link, person, user.id);
        }
        for (const memberId of answer.memberIds) {
          const userId = local.get(memberId);
          if (userId && store.channels.addMember(made.id, userId))
            emit({ type: "member.joined", channelId: made.id, userId });
        }
        return shared;
      });
    } catch (err) {
      // Shared there but not made here: tell the other side it ended.
      const row = store.sharing.get(joining.id);
      store.sharing.dropJoining(joining.id);
      if (row)
        void calls
          .post(
            { url: code.url, secret },
            `/api/federation/v1/links/${encodeURIComponent(code.linkId)}/end`,
            {},
          )
          .catch(() => {});
      throw err;
    }
    return { link: linkView(store.sharing.get(joining.id)!), channel };
  });

  route(endpoints.stopSharedChannel, async ({ user: me, params }) => {
    const link = store.sharing.get(params.id);
    if (!link) throw new HttpError(404, "link_not_found");
    if (link.state === "ended") return { link: store.sharing.view(link) };
    endHere(link, me.id);
    if (link.state === "active") {
      await calls.post(target(link), linkPath(link, "end"), {}, 8_000).catch((err: unknown) => {
        // It learns at its next delivery, which this side refuses as ended.
        log.warn(
          { err, linkId: link.id },
          "could not tell the other server a channel stopped being shared",
        );
      });
    }
    return { link: linkView(link) };
  });

  return {
    /** Sends what is waiting for every link now, for tests. */
    flush: async (): Promise<void> => {
      for (const link of store.sharing.active()) {
        // One already under way may have read the link before a change to it.
        while (delivering.has(link.id)) await new Promise((resolve) => setTimeout(resolve, 10));
        await deliver(link.id);
      }
    },
  };
}

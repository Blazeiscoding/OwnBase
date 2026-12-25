import {
  endpoints,
  holdersInWords,
  mayPostInChannel,
  type Message,
  type User,
} from "@ownbase/protocol";
import {
  requireChannelAccess,
  requireVisibleMessage,
  type ServerContext,
} from "../core/context.js";
import { HttpError } from "../httpError.js";
import type { Store } from "../store.js";

/**
 * Pins are the channel's, so changing them is taking part, not reading: an
 * archived channel keeps the pins it had, someone timed out changes none
 * (K24), and where only some people post in the timeline (K23, K33), only
 * they change its pins.
 */
function requirePinChange(store: Store, me: User, message: Message): void {
  const channel = store.channels.get(message.channelId)!;
  if (channel.archived) throw new HttpError(400, "channel_archived");
  if (store.people.timeout(me.id))
    throw new HttpError(
      403,
      "timed_out",
      "You're timed out, so you can't change pins until it ends. You can still read.",
    );
  const member = store.channels.isMember(channel.id, me.id);
  if (
    mayPostInChannel(
      store.people.get(me.id) ?? undefined,
      channel,
      member,
      store.groups.idsOf(me.id),
    )
  )
    return;
  const who = holdersInWords(
    ["channel managers", "admins"],
    store.groups.handlesOf(channel.postGroups ?? []),
  );
  throw new HttpError(403, "posting_restricted", `Only ${who} change pins here.`);
}

/** Pins, which a channel shares, and saved messages, which are each account's own. */
export function registerSaved(ctx: ServerContext) {
  const { store, route, mutate } = ctx;

  route(endpoints.pinMessage, async ({ user: me, params }) => {
    const message = requireVisibleMessage(store, params.id, me);
    requirePinChange(store, me, message);
    mutate((emit) => {
      if (store.saved.pin(message.channelId, message.id, me.id)) {
        emit({
          type: "pin.added",
          channelId: message.channelId,
          messageId: message.id,
          userId: me.id,
        });
      }
    });
    return { ok: true };
  });

  route(endpoints.unpinMessage, async ({ user: me, params }) => {
    const message = requireVisibleMessage(store, params.id, me);
    requirePinChange(store, me, message);
    mutate((emit) => {
      if (store.saved.unpin(message.id)) {
        emit({ type: "pin.removed", channelId: message.channelId, messageId: message.id });
      }
    });
    return { ok: true };
  });

  route(endpoints.listPins, async ({ user: me, query, params }) => {
    requireChannelAccess(store, params.id, me);
    return store.saved.listPins(params.id, query.limit, query.cursor);
  });

  route(endpoints.saveMessage, async ({ user: me, params }) => {
    const message = requireVisibleMessage(store, params.id, me);
    store.saved.save(me.id, message.id);
    return { ok: true };
  });

  route(endpoints.unsaveMessage, async ({ user: me, params }) => {
    store.saved.unsave(me.id, params.id);
    return { ok: true };
  });

  route(endpoints.listSaved, async ({ user: me, query }) => {
    return store.saved.listSaved(me.id, query.limit, query.cursor);
  });

  return {
    snapshot: (user: User) => ({ savedMessageIds: store.saved.savedIds(user.id) }),
  };
}

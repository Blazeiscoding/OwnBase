import { useCallback, useRef } from "react";
import { isPageId, type ID } from "@ownbase/protocol";
import { useClient, usePlatform } from "../context.js";
import { writeWorkspaceStorage, type WorkspaceClient } from "@ownbase/client-core";
import type { Platform } from "../platform.js";
import type { LinkTarget } from "./navigation.js";
import { currentRoute } from "./route.js";
import { useAccountKey, useAccountRead } from "./accountStorage.js";

const channelIdOf = (value: unknown): ID | null => (isPageId(value) ? value : null);

/**
 * The same conversation by the workspace's address, known before the workspace
 * says which account this is. Only a hint of what to fetch first.
 */
const lastOpenedKey = (url: string) => `last-opened:${url}`;

export async function forgetLastOpened(platform: Platform, url: string): Promise<void> {
  await platform.storage.set(lastOpenedKey(url), null).catch(() => {});
}

/**
 * Starts fetching the conversation the workspace will open on while it is
 * still connecting: where a link or the page's address points, or the one
 * last open here. A link to one message opens a window around it instead.
 */
export async function readAheadLastOpened(
  platform: Platform,
  client: WorkspaceClient,
  target: LinkTarget | null,
): Promise<void> {
  if (target?.messageId) return client.history.readAheadMessage(target.channelId, target.messageId);
  const route = target ? null : currentRoute(client.baseUrl);
  if (route?.threadRootId) client.history.readAheadThread(route.channelId, route.threadRootId);
  const channelId =
    target?.channelId ??
    route?.channelId ??
    channelIdOf(await platform.storage.get(lastOpenedKey(client.baseUrl)).catch(() => null));
  if (channelId) client.history.readAhead(channelId);
}

/**
 * The conversation this account last had open in this workspace, on this
 * device. `remembered` is undefined while it is being read, and null when
 * there is none or it could not be read, since #general is a fine answer.
 */
export function useLastConversation() {
  const platform = usePlatform();
  const { baseUrl } = useClient();
  const key = useAccountKey("last-conversation");
  const remembered = useAccountRead(key, channelIdOf, null);
  const written = useRef<string | null>(null);

  const remember = useCallback(
    (channelId: ID) => {
      if (!key || written.current === `${key.key}\n${channelId}`) return;
      written.current = `${key.key}\n${channelId}`;
      // Losing this costs one click on the next start; nothing to report.
      writeWorkspaceStorage(platform, key, channelId).catch(() => {
        written.current = null;
      });
      platform.storage.set(lastOpenedKey(baseUrl), channelId).catch(() => {});
    },
    [platform, key, baseUrl],
  );

  return { remembered, remember };
}

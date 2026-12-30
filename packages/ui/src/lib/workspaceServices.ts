import { useEffect, useLayoutEffect, useRef } from "react";
import type { ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import type { Platform } from "../platform.js";
import { useHuddleEndedNotice } from "./huddleEnded.js";
import { useIdleReport } from "./idle.js";
import { useNavigation } from "./navigation.js";
import { previewAccount, previewFor, useNotificationPreviews } from "./notificationPreview.js";
import { startNotifications, type NotificationOptions } from "./notifications.js";
import { useFocusedView } from "./focusedView.js";
import { preloadAll } from "./preloadable.js";
import { useReportCall } from "./reportCall.js";
import { useRememberWorkspaceIcon } from "./workspaceIcon.js";
import type { HuddleView } from "./huddleView.js";

/**
 * How long the parts left out of the first download wait once a workspace
 * opens. Asked for at once, their 40 or so files went ahead of the first
 * messages: a browser opens six connections to a server without HTTP/2. A
 * part wanted sooner is fetched then.
 */
const PRELOAD_AFTER_MS = 1_000;

/** What an open workspace keeps running that draws nothing. */
export function useWorkspaceServices(platform: Platform, inHuddle: boolean): void {
  const client = useClient();
  // So the saved workspaces show this one's icon while its server is off.
  useRememberWorkspaceIcon(platform);
  // Every device of an account idle makes it away (E9).
  useIdleReport(client);
  // An update never restarts the app during a call.
  useReportCall(inHuddle);
  useHuddleEndedNotice();
  useEffect(() => {
    const timer = setTimeout(preloadAll, PRELOAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
}

/**
 * Tells the navigation what covers the conversation, so it knows what is on
 * screen, and brings the chat back over the call for a conversation opened
 * while the call covers it: that one is there to be read.
 */
export function useCover(
  channelId: ID | null,
  panel: boolean,
  call: boolean,
  setHuddleView: (view: HuddleView) => void,
): void {
  const nav = useNavigation();
  useLayoutEffect(() => {
    nav.setCover({ panel, call });
  }, [nav, panel, call]);
  const lastChannel = useRef(channelId);
  useEffect(() => {
    if (lastChannel.current === channelId) return;
    lastChannel.current = channelId;
    if (nav.state.cover.call) setHuddleView("chat");
  }, [channelId, nav, setHuddleView]);
}

/**
 * Notifications for this window: the browser's push subscription, the
 * conversation in view for other windows of this account, and the sounds and
 * banners for messages arriving. Returns how much a notification may say and
 * for which account, as a pair, which an incoming call uses too.
 */
export function useNotificationServices(
  platform: Platform,
  selfId: ID | undefined,
  view: Parameters<typeof useFocusedView>[1],
  announcer: { hear: NotificationOptions["hear"]; forget: () => void },
) {
  const client = useClient();
  const nav = useNavigation();
  const { hear, forget } = announcer;
  // Read when a message arrives, so a change of choice applies to the next
  // notification without starting the notifications again.
  const previews = useNotificationPreviews();
  const account = selfId ? previewAccount(client.baseUrl, selfId) : null;
  const preview = previewFor(previews, account);
  const current = useRef({ preview, account });
  current.current = { preview, account };
  // A browser that turned on notifications while closed tells this session
  // the server's way to reach it, and how much it may say. Loaded only in a
  // browser: the desktop app notifies on its own.
  useEffect(() => {
    if (platform.kind === "desktop" || !account || !previews.loaded) return;
    void import("./webPush.js")
      .then(({ keepPushCurrent }) =>
        keepPushCurrent({
          platform,
          account,
          preview,
          send: (body) => client.account.keepPushSubscription(body),
        }),
      )
      .catch(() => {});
  }, [platform, account, preview, previews.loaded, client]);
  // Other windows of this account, in this browser, stay quiet about what
  // this one shows while it has focus.
  useFocusedView(account, view);
  // What the last conversation received is not news in the next one.
  useEffect(() => forget(), [view.channelId, forget]);
  // Started as the screen commits, not after: a message arriving between a
  // conversation appearing and a passive effect running would otherwise be
  // missed.
  useLayoutEffect(
    () =>
      startNotifications({
        client,
        navigation: nav,
        platform,
        preview: () => current.current.preview,
        account: () => current.current.account,
        hear,
      }),
    [client, nav, platform, hear],
  );
  return [preview, account] as const;
}

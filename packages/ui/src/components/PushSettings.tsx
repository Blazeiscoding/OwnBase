import { useState } from "react";
import { ApiError } from "@ownbase/client-core";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { failureText } from "../lib/failure.js";
import { previewAccount, previewFor, useNotificationPreviews } from "../lib/notificationPreview.js";
import {
  browserPushEnvironment,
  browserSubscription,
  pushBlock,
  PUSH_BLOCK_TEXT,
  PUSH_DISMISSED_TEXT,
  pushTurnedOn,
  setPushTurnedOn,
  subscribeBrowser,
  subscribeFailureText,
  subscriptionBody,
  type PushBlock,
} from "../lib/webPush.js";
import { useLoad } from "../lib/useLoad.js";

/**
 * Account settings, Notifications: "Notify me when OwnBase is closed", for
 * this account in this browser (G09). It asks for permission, subscribes the
 * browser and hands the subscription to the server, or says why it cannot.
 */
export function PushSettings() {
  const client = useClient();
  const platform = usePlatform();
  const selfId = useWorkspace((s) => s.self?.id ?? null);
  const previews = useNotificationPreviews();
  const account = selfId ? previewAccount(client.baseUrl, selfId) : null;
  const preview = previewFor(previews, account);
  const [block, setBlock] = useState<PushBlock>(() => pushBlock(browserPushEnvironment()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unavailable = block === "insecure" || block === "home-screen" || block === "unsupported";
  const { value: on, set: setOn } = useLoad(async () => {
    if (!account || unavailable) return false;
    const chosen = await pushTurnedOn(platform, account);
    const subscription = chosen
      ? await browserSubscription(navigator.serviceWorker).catch(() => null)
      : null;
    return chosen && subscription !== null && Notification.permission === "granted";
  }, [account, unavailable, platform]);

  async function turnOn() {
    if (!account) return;
    if (Notification.permission === "default") await Notification.requestPermission();
    const now = pushBlock(browserPushEnvironment());
    setBlock(now);
    if (now !== null) return;
    if (Notification.permission !== "granted") {
      setError(PUSH_DISMISSED_TEXT);
      return;
    }
    const key = await client.account.pushKey();
    if (key instanceof ApiError) {
      setError(failureText("Could not turn this on.", key));
      return;
    }
    let body;
    try {
      body = subscriptionBody(await subscribeBrowser(navigator.serviceWorker, key), preview);
    } catch (error) {
      setError(subscribeFailureText(error));
      return;
    }
    if (!body) {
      setError(subscribeFailureText(null));
      return;
    }
    const failed = await client.account.keepPushSubscription(body);
    if (failed) {
      setError(failureText("Could not turn this on.", failed));
      return;
    }
    await setPushTurnedOn(platform, account, true);
    setOn(true);
  }

  async function turnOff() {
    if (!account) return;
    await setPushTurnedOn(platform, account, false);
    setOn(false);
    const failed = await client.account.stopPushes();
    // The browser forgets its subscription too, so nothing more can arrive.
    await (
      await browserSubscription(navigator.serviceWorker).catch(() => null)
    )
      ?.unsubscribe()
      .catch(() => false);
    if (failed) setError(failureText("Could not turn this off on the server.", failed));
  }

  async function toggle(wanted: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await (wanted ? turnOn() : turnOff());
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const checked = on === true;
  return (
    <section
      aria-labelledby="account-closed-notifications-title"
      className="mt-6 border-t border-edge pt-5"
    >
      <h3 id="account-closed-notifications-title" className="font-semibold">
        When OwnBase is closed
      </h3>
      <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-sm has-[:disabled]:cursor-default has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-copper">
        <input
          type="checkbox"
          // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props -- a checkbox's checked state is its aria-checked; oxlint does not know that
          role="switch"
          className="sr-only"
          checked={checked}
          disabled={on === undefined || busy || unavailable || !account}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span
          aria-hidden="true"
          className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors ${
            checked ? "border-copper bg-copper" : "border-edge bg-deep/40"
          }`}
        >
          <span
            className={`absolute left-0.5 top-0.5 size-3.5 rounded-full transition-transform ${
              checked ? "translate-x-4 bg-ground" : "bg-ink-faint"
            }`}
          />
        </span>
        <span>Notify me when OwnBase is closed</span>
      </label>
      <p className="mt-1 text-sm text-ink-dim">
        {block !== null
          ? PUSH_BLOCK_TEXT[block]
          : "For this workspace in this browser, with every tab closed. Notifications show what you chose below."}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}

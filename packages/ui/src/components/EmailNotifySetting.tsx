import { useEffect, useState } from "react";
import { ApiError, selfMay } from "@ownbase/client-core";
import type { EmailAddressInfo } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { settingMark } from "../lib/accountSections.js";
import { useSaved } from "../lib/savedNote.js";
import { failureText } from "../lib/failure.js";

/**
 * Whether this account is mailed about direct messages and mentions it has
 * not read a while after they came (item 37). Only where the workspace sends
 * email, and not for a guest, who has no address. Without a confirmed address
 * it says to add one first.
 */
export function EmailNotifySetting() {
  const client = useClient();
  const self = useWorkspace((s) => s.self);
  const on = useWorkspace((s) => s.notifyEmail);
  const saved = useSaved();
  /** Undefined until asked; null where the workspace sends no email. */
  const [status, setStatus] = useState<EmailAddressInfo | null | undefined>(undefined);
  const [failed, setFailed] = useState<string | null>(null);
  const owned = !!self && selfMay({ self }, "twoStep");

  useEffect(() => {
    if (!owned) return;
    let alive = true;
    void client.account.emailAddress().then((answer) => {
      if (alive && !(answer instanceof ApiError)) setStatus(answer);
    });
    return () => {
      alive = false;
    };
  }, [client, owned]);

  if (!owned || !status) return null;
  const confirmed = status.email !== null && status.verifiedAt !== null;

  return (
    <section
      {...settingMark("email-notifications")}
      aria-labelledby="account-email-notify-title"
      className="mt-6 border-t border-edge pt-5"
    >
      <h3 id="account-email-notify-title" className="font-semibold">
        By email
      </h3>
      {confirmed ? (
        <>
          <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 accent-[var(--color-copper)]"
              checked={on}
              onChange={(event) => {
                setFailed(null);
                void client.preferences.setNotifyEmail(event.target.checked).then((error) => {
                  if (!error) saved();
                  else setFailed(failureText("Your choice was not saved.", error, "Try again."));
                });
              }}
            />
            <span>
              Email me about what I miss
              <span className="block text-xs text-ink-faint">
                Direct messages and mentions still unread 15 minutes after they came, sent to{" "}
                {status.email}. At most one email an hour, saying how many and where, never what
                they say.
              </span>
            </span>
          </label>
          {failed && (
            <p role="alert" className="mt-2 text-sm text-alert">
              {failed}
            </p>
          )}
        </>
      ) : (
        <p className="mt-1 text-sm text-ink-dim">
          To be emailed about direct messages and mentions you miss, add an email address under
          Security and open the link it is sent.
        </p>
      )}
    </section>
  );
}

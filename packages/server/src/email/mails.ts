import type { Mail } from "./mailer.js";

/**
 * The mail this server sends (G10). Each says which workspace, what to do,
 * the link, and who to ask if it was not you. Plain text first, with a small
 * HTML part for mail apps that show only that: no pictures, nothing loaded
 * from elsewhere, nothing that reports being opened.
 */

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** A link in the mail: the address, and the words the HTML part shows for it. */
interface MailLink {
  url: string;
  text: string;
}

/**
 * Paragraphs, with `{link}` where the link goes on a line of its own. The
 * text part shows the address itself, to copy where a link cannot be opened;
 * the HTML part says what the link does.
 */
function compose(to: string, subject: string, paragraphs: string[], link: MailLink | null): Mail {
  const text = paragraphs.map((p) => (p === "{link}" ? link!.url : p)).join("\n\n") + "\n";
  const body = paragraphs
    .map((p) =>
      p === "{link}"
        ? `<p><a href="${escape(link!.url)}">${escape(link!.text)}</a></p>`
        : `<p>${escape(p)}</p>`,
    )
    .join("\n");
  const html = `<!doctype html>
<html><body style="font-family: system-ui, sans-serif; font-size: 15px; line-height: 1.5; color: #1f1f1f; max-width: 560px;">
${body}
</body></html>
`;
  return { to, subject, text, html };
}

/** "Maya Chen (@maya)": the name people know the account by, and its username. */
export const accountName = (displayName: string, handle: string) => `${displayName} (@${handle})`;

/**
 * What someone missed while away: how many messages and where, never what
 * they say, so the words stay in the workspace.
 */
export function missedMail(input: {
  to: string;
  workspace: string;
  /** Each conversation, as "#design" or "a direct message from Asha", with how many. */
  places: { label: string; count: number }[];
  link: string;
}): Mail {
  const total = input.places.reduce((sum, place) => sum + place.count, 0);
  const messages = total === 1 ? "1 message" : `${total} messages`;
  const where = input.places.map((place) =>
    place.count === 1 ? `- ${place.label}` : `- ${place.label}: ${place.count}`,
  );
  return compose(
    input.to,
    `${messages} for you in ${input.workspace}`,
    [
      `While you were away, ${messages} that mention you, were sent to you directly or reply in threads you follow came in ${input.workspace}, and you have not read them yet:`,
      ...where,
      "{link}",
      `This email does not include what they say. To stop these emails, turn off "Email me about what I miss" in Preferences, under Notifications, in ${input.workspace}.`,
    ],
    { url: input.link, text: `Open ${input.workspace}` },
  );
}

export function resetMail(input: {
  to: string;
  workspace: string;
  /** The account, as `accountName` writes it. */
  who: string;
  link: string;
}): Mail {
  return compose(
    input.to,
    `Set a new password for ${input.workspace}`,
    [
      `Someone asked to set a new password for your account ${input.who} in ${input.workspace}.`,
      "To choose one, open this link within 30 minutes. It works once:",
      "{link}",
      "Setting a new password signs your account out everywhere. If you use two-step sign-in, it still asks for your code.",
      `If this was not you, ignore this email and your password stays as it is. If it keeps happening, tell an admin of ${input.workspace}.`,
    ],
    { url: input.link, text: "Set a new password" },
  );
}

export function confirmMail(input: {
  to: string;
  workspace: string;
  /** The account, as `accountName` writes it. */
  who: string;
  link: string;
}): Mail {
  return compose(
    input.to,
    `Confirm your email address for ${input.workspace}`,
    [
      `${input.who} asked to use this address for their account in ${input.workspace}. Once you confirm it, this is where a link to set a new password is sent.`,
      "To confirm it, open this link within 24 hours. It works once:",
      "{link}",
      `If this was not you, ignore this email and the address is not added. If it keeps happening, tell an admin of ${input.workspace}.`,
    ],
    { url: input.link, text: "Confirm my email address" },
  );
}

/** For an address another account here already confirmed: said to the mailbox, not to whoever asked. */
export function addressTakenMail(input: { to: string; workspace: string }): Mail {
  return compose(
    input.to,
    `Your email address in ${input.workspace}`,
    [
      `Someone asked to use this address for an account in ${input.workspace}, but it already belongs to another account there. Nothing was changed.`,
      "If that was you, remove the address from your other account first, then add it again.",
      `If this was not you, ignore this email. If it keeps happening, tell an admin of ${input.workspace}.`,
    ],
    null,
  );
}

/** A short code that shows the person asking is the one who reads this mailbox (S3). */
export function codeMail(input: {
  to: string;
  workspace: string;
  /** The account, as `accountName` writes it. */
  who: string;
  code: string;
  /** What the code lets them do, to follow "to", such as "link your Okta account". */
  purpose: string;
  minutes: number;
}): Mail {
  return compose(
    input.to,
    `Your code for ${input.workspace}: ${input.code}`,
    [
      `Someone signed in as ${input.who} in ${input.workspace} asked for a code to ${input.purpose}.`,
      `Your code is ${input.code}. It works once, for ${input.minutes} minutes.`,
      `If this was not you, do not give the code to anyone, and tell the owner of ${input.workspace} at once: someone may be using your account.`,
    ],
    null,
  );
}

export function inviteMail(input: {
  to: string;
  workspace: string;
  inviter: string;
  link: string;
  /** When the invite stops working, as the sender's server tells it. */
  expiresAt: number;
}): Mail {
  const until = new Date(input.expiresAt).toUTCString().replace(/:\d\d GMT$/, " UTC");
  return compose(
    input.to,
    `${input.inviter} invited you to ${input.workspace}`,
    [
      `${input.inviter} invited you to join ${input.workspace}, a workspace for chat and calls on OwnBase.`,
      `To join, open this link in your browser and create an account. It works once, until ${until}.`,
      "{link}",
      `If you were not expecting this, ignore this email, or ask ${input.inviter} about it.`,
    ],
    { url: input.link, text: `Join ${input.workspace}` },
  );
}

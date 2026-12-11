import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from "react";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { ApiError } from "@ownbase/client-core";
import {
  ABOUT_MAX,
  DISPLAY_NAME_MAX,
  PHONE_MAX,
  PRONOUNS_MAX,
  STATUS_TEXT_MAX,
  TITLE_MAX,
  currentZoneName,
  isAdministrator,
  type ID,
} from "@ownbase/protocol";
import { IconProblem, prepareIcon } from "../lib/iconImage.js";
import { readerTimeZone, theirTime, useMinute, zoneLabel } from "../lib/localTime.js";
import { zoneChoices } from "../lib/zoneChoices.js";
import { useClient, useWorkspace } from "../context.js";
import { Avatar } from "./Avatar.js";
import { GroupDot } from "./GroupDot.js";
import { Modal } from "./Modal.js";
import { Icon } from "./Icon.js";
import { avatarColor } from "../lib/format.js";
import { Dialog } from "./Dialog.js";
import { inputClass, inputCls } from "./TextField.js";
import { FriendActions } from "./FriendsDialog.js";
import { buttonClass } from "./Button.js";
import { useConfirm } from "./Confirm.js";
import { useToast } from "./Toast.js";
import { failureText } from "../lib/failure.js";
import { settingMark } from "../lib/accountSections.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Mrkdwn } from "./Mrkdwn.js";
import {
  CLEAR_AFTER,
  STATUS_PRESETS,
  statusEnd,
  statusUntil,
  type ClearAfter,
} from "../lib/status.js";

const LABEL = "mb-1.5 block text-[13px] font-medium text-ink-dim";
const NO_USERS = {};
const NO_CHANNELS = {};

// Every emoji is more than a profile should bring with it; it comes when a status's emoji is chosen.
const ReactionPicker = lazy(() =>
  import("./ReactionPicker.js").then((module) => ({ default: module.ReactionPicker })),
);

/**
 * Someone's profile card, with a shortcut to open a DM with them; or your own,
 * with the way to change it, so it is not a dead end.
 */
export function ProfileDialog(props: {
  userId: ID;
  onClose: () => void;
  onOpenDm: (channelId: ID) => void;
  /** Opens Account settings at your profile. */
  onEditProfile?: () => void;
}) {
  const client = useClient();
  const user = useWorkspace((s) => s.users[props.userId]);
  const presence = useWorkspace((s) => s.presence[props.userId] ?? "offline");
  const self = useWorkspace((s) => s.self);
  const selfId = self?.id;
  const now = useMinute();
  const [opening, setOpening] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);
  const blockedThem = useWorkspace((s) => s.blocked.includes(props.userId));
  const [blockError, setBlockError] = useState<string | null>(null);
  // A deactivated account reads nothing new: its card says so, and offers
  // only the conversation already had with it, to read back (V2).
  const sharedDm = useWorkspace((s) =>
    Object.values(s.channels).find(
      (c) =>
        c.type === "dm" &&
        c.memberIds?.includes(props.userId) &&
        c.memberIds.includes(s.self?.id ?? ""),
    ),
  );
  const confirm = useConfirm();
  // A phone number is asked for by members only: a guest is never given one.
  const [phone, setPhone] = useState("");
  const asksPhone = !!self && self.role !== "guest" && !user?.isBot;
  useEffect(() => {
    setPhone("");
    if (!asksPhone) return;
    let live = true;
    void client.phoneOf(props.userId).then((answer) => {
      if (live && typeof answer === "string") setPhone(answer);
    });
    return () => {
      live = false;
    };
  }, [client, props.userId, asksPhone]);
  // The press on Message this card is waiting on. Once the card is closed, or
  // shows someone else, an earlier press has nothing left to finish: opening
  // its conversation then would pull the reader out of wherever they went (Q11).
  const press = useRef(0);
  useEffect(() => {
    setOpening(false);
    setDmError(null);
    setBlockError(null);
    return () => {
      press.current += 1;
    };
  }, [props.userId]);
  if (!user) return null;

  async function message(userId: ID, name: string) {
    if (opening) return;
    const mine = ++press.current;
    setOpening(true);
    setDmError(null);
    const channel = await client.openDm([userId]);
    if (press.current !== mine) return;
    setOpening(false);
    if (channel instanceof ApiError)
      setDmError(failureText(`Could not open a conversation with ${name}.`, channel, "Try again."));
    else props.onOpenDm(channel.id);
  }

  async function toggleBlock(userId: ID, name: string) {
    if (!blockedThem) {
      const go = await confirm({
        title: `Block ${name}?`,
        body: `You get no notifications from ${name}. Their messages stay hidden until you press Show, and your direct messages with them close. They are not told. You can unblock them here or in Account settings.`,
        confirmLabel: "Block",
        destructive: true,
      });
      if (!go) return;
    }
    setBlockError(null);
    const error = await client.setBlocked(userId, !blockedThem);
    if (error)
      setBlockError(failureText(`Could not ${blockedThem ? "unblock" : "block"} ${name}.`, error));
  }

  const gone = user.deactivated && user.id !== selfId;
  const online = !gone && presence === "online";
  const away = !gone && presence === "away";
  const presenceWords = gone
    ? "Account deactivated"
    : online
      ? "Active now"
      : away
        ? "Away"
        : "Offline";
  const local = theirTime(user, self, now);
  return (
    // Discord's profile card: a band of the person's colour, their picture
    // set into it, and who they are on a card of its own beneath.
    <Modal
      title="Profile"
      onClose={props.onClose}
      backdropClassName="flex animate-fade-in items-center justify-center dialog-backdrop p-4"
      // In a window shorter than the card, the card scrolls rather than losing its ends.
      className="max-h-full w-[340px] max-w-full animate-pop-in dialog-surface overflow-y-auto overscroll-contain rounded-2xl border border-[var(--card-edge)] outline-none"
    >
      <div
        className="relative h-[92px]"
        style={{
          background: `linear-gradient(135deg, ${avatarColor(user.id)}, ${avatarColor(user.id, 0.45)})`,
        }}
      >
        <button
          onClick={props.onClose}
          aria-label="Close"
          className="absolute right-2.5 top-2.5 flex size-8 items-center justify-center rounded-full bg-black/35 text-white transition-colors hover:bg-black/55"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="px-4 pb-4">
        <div className="-mt-11 mb-3 flex items-end justify-between">
          <span className="relative rounded-full bg-raised p-1.5">
            <Avatar user={user} size={80} />
            <span
              role="img"
              aria-label={presenceWords}
              className={`absolute bottom-2 right-2 size-5 rounded-full ring-4 ring-raised ${
                online ? "bg-online" : away ? "border-4 border-online bg-raised" : "bg-ink-faint"
              }`}
            />
          </span>
          {user.role !== "member" && (
            <span className="mb-1 rounded-full bg-ink/[0.07] px-2.5 py-0.5 text-[12px] font-medium capitalize text-ink-dim">
              {user.role}
            </span>
          )}
        </div>
        <div className="rounded-xl bg-deep/70 p-3.5">
          {/* Pronouns sit beside the name and give way first, so a long pair never hides it. */}
          <h2 className="flex min-w-0 items-baseline gap-1.5 text-xl font-semibold leading-tight">
            <span dir="auto" className="min-w-0 shrink-0 truncate">
              {user.displayName}
            </span>
            {user.pronouns && (
              <span dir="auto" className="min-w-0 truncate text-sm font-normal text-ink-dim">
                ({user.pronouns})
              </span>
            )}
          </h2>
          {user.title && (
            <p dir="auto" className="mt-0.5 line-clamp-2 break-words text-sm text-ink">
              {user.title}
            </p>
          )}
          <div className="text-sm text-ink-dim">@{user.handle}</div>
          {user.remote && (
            <p className="mt-1 text-[13px] text-ink-dim">
              From <bdi className="font-medium">{user.remote.workspace}</bdi>, which shares a
              channel with this workspace. You can talk with them there.
            </p>
          )}
          {/* Whether they are online is their own workspace's to know (K32). */}
          {!user.remote && (
            <div className="mt-2 flex items-center gap-1.5 text-[13px] text-ink-dim">
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${
                  online ? "bg-online" : away ? "border-2 border-online" : "bg-ink-faint"
                }`}
              />
              {presenceWords}
            </div>
          )}
          {local && (
            <div className="mt-1 flex items-center gap-1.5 text-[13px] text-ink-dim">
              <Icon name="clock" size={13} className="text-ink-faint" />
              {local.time} local time
              {local.differs && user.id !== selfId && (
                <span className="text-ink-faint">
                  · {user.timeZone && zoneLabel(user.timeZone)}
                </span>
              )}
            </div>
          )}
          {phone && (
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-ink-dim">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width={13}
                height={13}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0 text-ink-faint"
              >
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
              </svg>
              <span className="sr-only">Phone </span>
              {/\d/.test(phone) ? (
                <a
                  dir="ltr"
                  href={`tel:${phone.replace(/[^\d+]/g, "")}`}
                  className="min-w-0 truncate underline-offset-2 hover:text-ink hover:underline"
                >
                  {phone}
                </a>
              ) : (
                <span dir="auto" className="min-w-0 truncate">
                  {phone}
                </span>
              )}
            </div>
          )}
          {(user.statusEmoji || user.statusText) && (
            <p className="mt-3 border-t border-edge pt-3 text-sm">
              {user.statusEmoji && <span className="mr-1.5">{user.statusEmoji}</span>}
              {user.statusText}
              {/* A status that clears itself says when, in this reader's time. */}
              {user.statusExpiresAt && (
                <span className="text-ink-faint"> · {statusUntil(user.statusExpiresAt)}</span>
              )}
            </p>
          )}
          {user.about && (
            <section aria-label="About" className="mt-3 border-t border-edge pt-3">
              <h3 className="mb-1 text-[12px] font-semibold text-ink-dim">About</h3>
              {/* About holds no mentions, so it names nobody and no room. */}
              <div dir="auto" className="break-words text-sm">
                <Mrkdwn text={user.about} users={NO_USERS} channels={NO_CHANNELS} />
              </div>
            </section>
          )}
          <PersonGroups userId={user.id} />
          {user.id !== selfId && !user.isBot && !user.remote && !blockedThem && !gone && (
            <div className="mt-3 border-t border-edge pt-3">
              <FriendActions userId={user.id} />
            </div>
          )}
          {blockedThem && (
            <p className="mt-3 flex items-center gap-1.5 border-t border-edge pt-3 text-[13px] text-ink-dim">
              <Icon name="ban" size={13} className="text-ink-faint" />
              You blocked {user.displayName}. They are not told.
            </p>
          )}
        </div>
        {user.id !== selfId && dmError && (
          <p role="alert" className="mt-3 text-sm text-alert">
            {dmError}
          </p>
        )}
        {user.id === selfId && props.onEditProfile && (
          <button onClick={props.onEditProfile} className={buttonClass("primary", "mt-3 w-full")}>
            Edit profile and status
          </button>
        )}
        {gone && (
          <p className="mt-3 text-[13px] text-ink-dim">
            {user.displayName} cannot sign in or read new messages. An admin can reactivate the
            account.
          </p>
        )}
        {gone && sharedDm && (
          <button
            type="button"
            onClick={() => props.onOpenDm(sharedDm.id)}
            className={buttonClass("secondary", "mt-3 w-full")}
          >
            Open your messages
          </button>
        )}
        {user.id !== selfId && !gone && !user.remote && (
          <button
            // Not `disabled`, so focus stays on the button while it works and it can try again.
            aria-disabled={opening || undefined}
            onClick={() => void message(user.id, user.displayName)}
            className={buttonClass("primary", "mt-3 w-full aria-disabled:opacity-60")}
          >
            {opening ? "Opening…" : `Message ${user.displayName}`}
          </button>
        )}
        {user.id !== selfId && !user.isBot && (!gone || blockedThem) && (
          <button
            type="button"
            onClick={() => void toggleBlock(user.id, user.displayName)}
            className={`mt-2 w-full rounded-lg py-1.5 text-[13px] transition-colors hover:bg-ink/[0.04] ${
              blockedThem ? "text-ink-dim hover:text-ink" : "text-ink-faint hover:text-alert"
            }`}
          >
            {blockedThem ? `Unblock ${user.displayName}` : `Block ${user.displayName}`}
          </button>
        )}
        {blockError && (
          <p role="alert" className="mt-2 text-sm text-alert">
            {blockError}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** Edit your own name and status, in Account settings. */
/**
 * The groups someone is in (K33), each with its colour, so members can see
 * who holds what the groups hold. A guest is shown no groups.
 */
function PersonGroups({ userId }: { userId: ID }) {
  const groups = useWorkspace((s) => s.userGroups);
  const theirs = useMemo(
    () =>
      Object.values(groups)
        .filter((group) => group.memberIds.includes(userId))
        .sort((a, b) => a.handle.localeCompare(b.handle)),
    [groups, userId],
  );
  if (theirs.length === 0) return null;
  return (
    <section aria-label="Groups" className="mt-3 border-t border-edge pt-3">
      <h3 className="mb-1.5 text-[12px] font-semibold text-ink-dim">Groups</h3>
      <ul className="flex flex-wrap gap-1.5">
        {theirs.map((group) => (
          <li
            key={group.id}
            title={group.name}
            className="flex items-center gap-1.5 rounded-md bg-ink/[0.06] px-2 py-0.5 text-[13px] text-ink"
          >
            <GroupDot color={group.color} />@{group.handle}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProfileForm() {
  const client = useClient();
  const self = useWorkspace((s) => s.self);
  const [displayName, setDisplayName] = useState(self?.displayName ?? "");
  const [statusEmoji, setStatusEmoji] = useState(self?.statusEmoji ?? "");
  const [statusText, setStatusText] = useState(self?.statusText ?? "");
  const [pronouns, setPronouns] = useState(self?.pronouns ?? "");
  const [title, setTitle] = useState(self?.title ?? "");
  const [about, setAbout] = useState(self?.about ?? "");
  const isGuest = self?.role === "guest";
  // The phone number and whether the organisation sets titles come apart
  // from the user; until they arrive the phone number is not sent.
  const [extra, setExtra] = useState<{ phone: string; titleFromProvider: boolean } | null>(null);
  const [phone, setPhone] = useState("");
  useEffect(() => {
    let live = true;
    void client.myProfile().then((answer) => {
      if (!live || answer instanceof ApiError) return;
      setExtra(answer);
      setPhone(answer.phone);
    });
    return () => {
      live = false;
    };
  }, [client]);
  const titleLocked = !!extra?.titleFromProvider && !isAdministrator(self?.role ?? null);
  const [choosingEmoji, setChoosingEmoji] = useState(false);
  const emojiButton = useRef<HTMLButtonElement>(null);
  /** How long the status lasts; "kept" leaves the end it was set with. */
  const [clearAfter, setClearAfter] = useState<ClearAfter | "kept">(
    self?.statusExpiresAt ? "kept" : "never",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Saves are told in a notice, so the form never shifts to make room for one.
  const toast = useToast();
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [picture, setPicture] = useState<{ busy: boolean; problem: string | null }>({
    busy: false,
    problem: null,
  });
  const [zoneNote, setZoneNote] = useState<string | null>(null);
  const zones = useMemo(() => {
    let all: string[] = [];
    try {
      // Chromium lists some zones by names the IANA database has since
      // changed, India's as "Asia/Calcutta"; each is offered by its current one.
      all = [...new Set(Intl.supportedValuesOf("timeZone").map(currentZoneName))].sort();
    } catch {
      all = [];
    }
    const mine = self?.timeZone;
    return zoneChoices(mine && !all.includes(mine) ? [mine, ...all] : all);
  }, [self?.timeZone]);
  // Hundreds of zones: a few letters of a city or a zone's name narrow them.
  const [zoneFilter, setZoneFilter] = useState("");
  const wanted = zoneFilter.trim().toLowerCase();
  const matching = wanted ? zones.filter((choice) => choice.words.includes(wanted)) : zones;
  // The zone set now stays in the list, so the box never shows another.
  const shownZones =
    wanted && !matching.some((choice) => choice.zone === self?.timeZone)
      ? [...zones.filter((choice) => choice.zone === self?.timeZone), ...matching]
      : matching;
  const detected = readerTimeZone(undefined);
  // Both by current names: the server keeps them so, and so is `detected`.
  const onThisDevice = self?.timeZone === detected;

  async function choosePicture(file: File) {
    setPicture({ busy: true, problem: null });
    try {
      const error = await client.setAvatar(await prepareIcon(file, "a profile picture"));
      setPicture({
        busy: false,
        problem: error && failureText("Your picture was not changed.", error),
      });
    } catch (err) {
      setPicture({
        busy: false,
        problem:
          err instanceof IconProblem
            ? err.message
            : "Your picture was not changed. Check your connection and try again.",
      });
    }
  }

  async function removePicture() {
    setPicture({ busy: true, problem: null });
    const error = await client.removeAvatar();
    setPicture({
      busy: false,
      problem: error && failureText("Your picture was not removed.", error),
    });
  }

  async function chooseZone(zone: string) {
    setZoneNote(null);
    const error = await client.setTimeZone(zone);
    if (!error) toast({ message: "Time zone saved.", kind: "success" });
    else setZoneNote(failureText("Your time zone was not saved.", error, "Try again."));
  }

  async function save(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const hasStatus = !!(statusEmoji.trim() || statusText.trim());
    const statusExpiresAt = !hasStatus
      ? null
      : clearAfter === "kept"
        ? (self?.statusExpiresAt ?? null)
        : statusEnd(clearAfter);
    const failure = await client.updateProfile({
      displayName: displayName.trim() || self?.handle || "",
      statusEmoji: statusEmoji.trim(),
      statusText: statusText.trim(),
      statusExpiresAt,
      pronouns: pronouns.trim(),
      about: about.trim(),
      ...(titleLocked ? {} : { title: title.trim() }),
      ...(extra && !isGuest ? { phone: phone.trim() } : {}),
    });
    setBusy(false);
    if (failure) {
      // What was typed stays in the form, so saving again is one press.
      setError(
        failure.code === "invalid_request"
          ? `Your profile was not saved. Check each field fits: a display name and a title can be up to ${DISPLAY_NAME_MAX} characters, a status ${STATUS_TEXT_MAX}, pronouns ${PRONOUNS_MAX} and About ${ABOUT_MAX}.`
          : failure.code === "unauthorized"
            ? "You were signed out. Sign in again to change your profile."
            : failureText("Your profile was not saved.", failure, "Try again."),
      );
      return;
    }
    // Saved again, it keeps this end rather than starting the time over.
    setClearAfter(statusExpiresAt ? "kept" : "never");
    if (extra && !isGuest) setExtra({ ...extra, phone: phone.trim() });
    toast({ message: "Profile saved.", kind: "success" });
  }

  const dirty =
    !!self &&
    (displayName.trim() !== self.displayName ||
      statusEmoji.trim() !== (self.statusEmoji ?? "") ||
      statusText.trim() !== (self.statusText ?? "") ||
      pronouns.trim() !== (self.pronouns ?? "") ||
      (!titleLocked && title.trim() !== (self.title ?? "")) ||
      about.trim() !== (self.about ?? "") ||
      (!!extra && !isGuest && phone.trim() !== extra.phone));
  return (
    <form onSubmit={(e) => void save(e)} aria-label="Your profile" className="space-y-4">
      <UnsavedGuard dirty={dirty && !busy} what="profile changes" />
      <div className="flex items-center gap-3">
        <Avatar user={self ?? undefined} size={48} />
        <div {...settingMark("display-name")} className="min-w-0 flex-1">
          <label
            htmlFor={`${id}-display-name`}
            className="mb-1.5 block text-[13px] font-medium text-ink-dim"
          >
            Display name
          </label>
          <input
            id={`${id}-display-name`}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={DISPLAY_NAME_MAX}
            className={inputCls}
          />
        </div>
      </div>

      <div>
        <label htmlFor={`${id}-pronouns`} className={LABEL}>
          Pronouns
        </label>
        <input
          id={`${id}-pronouns`}
          dir="auto"
          value={pronouns}
          onChange={(e) => setPronouns(e.target.value)}
          maxLength={PRONOUNS_MAX}
          placeholder="For example, she/her"
          className={inputCls}
        />
      </div>

      <div>
        <label htmlFor={`${id}-title`} className={LABEL}>
          Title
        </label>
        <input
          id={`${id}-title`}
          dir="auto"
          // Read-only rather than disabled, so it can still be read and copied.
          readOnly={titleLocked}
          aria-describedby={titleLocked ? `${id}-title-note` : undefined}
          value={titleLocked ? (self?.title ?? "") : title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={TITLE_MAX}
          placeholder={titleLocked ? "Not set" : "What you do"}
          className={inputClass("regular", titleLocked ? "bg-ink/[0.04] text-ink-dim" : "")}
        />
        {titleLocked && (
          <p id={`${id}-title-note`} className="mt-1.5 text-[13px] text-ink-faint">
            Your organisation sets your title. Ask an admin to change it.
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${id}-about`} className={LABEL}>
          About
        </label>
        <textarea
          id={`${id}-about`}
          dir="auto"
          rows={3}
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          maxLength={ABOUT_MAX}
          aria-describedby={`${id}-about-note`}
          className={inputClass("regular", "resize-y")}
        />
        <p id={`${id}-about-note`} className="mt-1.5 text-[13px] text-ink-faint">
          Shown on your profile. *Bold*, _italics_ and links work. Mentions show as plain text.
        </p>
      </div>

      {!isGuest && extra && (
        <div>
          <label htmlFor={`${id}-phone`} className={LABEL}>
            Phone
          </label>
          <input
            id={`${id}-phone`}
            type="tel"
            dir="ltr"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={PHONE_MAX}
            aria-describedby={`${id}-phone-note`}
            className={inputCls}
          />
          <p id={`${id}-phone-note`} className="mt-1.5 text-[13px] text-ink-faint">
            Members of the workspace see it. Guests never do.
          </p>
        </div>
      )}

      <div>
        <span className="mb-1.5 block text-[13px] font-medium text-ink-dim">Profile picture</span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => picker.current?.click()}
            aria-disabled={picture.busy || undefined}
            className={buttonClass("secondary", "aria-disabled:opacity-60")}
          >
            {picture.busy ? "Saving…" : self?.avatarVersion ? "Change picture" : "Upload a picture"}
          </button>
          {self?.avatarVersion && (
            <button
              type="button"
              onClick={() => void removePicture()}
              aria-disabled={picture.busy || undefined}
              className={buttonClass("quiet", "aria-disabled:opacity-60")}
            >
              Remove
            </button>
          )}
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file && !picture.busy) void choosePicture(file);
            }}
          />
        </div>
        {picture.problem && (
          <p role="alert" className="mt-1.5 text-sm text-alert">
            {picture.problem}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor={`${id}-time-zone`}
          className="mb-1.5 block text-[13px] font-medium text-ink-dim"
        >
          Time zone
        </label>
        <input
          type="search"
          aria-label="Find a time zone"
          placeholder="Find a city or time zone"
          value={zoneFilter}
          onChange={(e) => setZoneFilter(e.target.value)}
          className={inputClass("regular", "mb-2")}
        />
        <select
          id={`${id}-time-zone`}
          value={self?.timeZone ?? ""}
          onChange={(e) => void chooseZone(e.target.value)}
          className={inputCls}
        >
          {!self?.timeZone && <option value="">Not set</option>}
          {shownZones.map((choice) => (
            <option key={choice.zone} value={choice.zone}>
              {choice.label}
            </option>
          ))}
        </select>
        {wanted && matching.length === 0 && (
          <p role="status" className="mt-1.5 text-[13px] text-ink-faint">
            No time zone matches "{zoneFilter.trim()}".
          </p>
        )}
        <p className="mt-1.5 text-[13px] text-ink-faint">
          Others see your local time on your profile.
          {!onThisDevice && (
            <>
              {" "}
              This device is in {zoneLabel(detected)}.{" "}
              <button
                type="button"
                onClick={() => void chooseZone(detected)}
                className="font-medium text-ink-dim underline hover:text-ink"
              >
                Use it
              </button>
            </>
          )}
        </p>
        <p role="status" className="mt-1 text-[13px] text-ink-dim empty:hidden">
          {zoneNote ?? ""}
        </p>
      </div>

      <fieldset {...settingMark("status")}>
        <legend className="mb-1.5 block text-[13px] font-medium text-ink-dim">Status</legend>
        <div className="flex gap-2">
          {/* One emoji, chosen from the picker rather than typed, so a status never holds several. */}
          <button
            ref={emojiButton}
            type="button"
            aria-label={
              statusEmoji ? `Change status emoji, ${statusEmoji}` : "Choose a status emoji"
            }
            aria-haspopup="dialog"
            aria-expanded={choosingEmoji}
            onClick={() => setChoosingEmoji(true)}
            // One emoji's width: the shared class is full width, which split the
            // row in half with the status text.
            className={`${inputCls.replace("w-full", "")} flex w-14 shrink-0 items-center justify-center text-ink-faint`}
          >
            {statusEmoji ? (
              <span className="font-emoji text-lg leading-5 text-ink">{statusEmoji}</span>
            ) : (
              <Icon name="smile" size={18} />
            )}
          </button>
          <input
            aria-label="Status text"
            value={statusText}
            onChange={(e) => setStatusText(e.target.value)}
            maxLength={STATUS_TEXT_MAX}
            placeholder="What's happening?"
            className={inputCls}
          />
        </div>
        {choosingEmoji && (
          <ErrorBoundary
            fallback={
              <Dialog title="Choose a status emoji" onClose={() => setChoosingEmoji(false)}>
                <p role="alert" className="text-sm text-ink-dim">
                  The emoji picker could not load. Reload the app to try again.
                </p>
              </Dialog>
            }
          >
            <Suspense fallback={null}>
              <ReactionPicker
                title="Choose a status emoji"
                anchor={emojiButton}
                align="start"
                onPick={setStatusEmoji}
                onClose={() => setChoosingEmoji(false)}
              />
            </Suspense>
          </ErrorBoundary>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {STATUS_PRESETS.map((p) => (
            <button
              key={p.text}
              type="button"
              onClick={() => {
                setStatusEmoji(p.emoji);
                setStatusText(p.text);
                setClearAfter(p.clearAfter);
              }}
              className="rounded-full border border-edge px-2.5 py-1 text-xs text-ink-dim transition-colors hover:border-ink-faint/50 hover:text-ink"
            >
              {p.emoji} {p.text}
            </button>
          ))}
          {(statusEmoji || statusText) && (
            <button
              type="button"
              onClick={() => {
                setStatusEmoji("");
                setStatusText("");
                setClearAfter("never");
              }}
              className="rounded-full border border-edge px-2.5 py-1 text-xs text-ink-faint transition-colors hover:border-alert hover:text-alert"
            >
              Clear
            </button>
          )}
        </div>
        {(statusEmoji.trim() || statusText.trim()) && (
          <label className="mt-3 flex items-center gap-2 text-[13px] text-ink-dim">
            Clear after
            <select
              value={clearAfter}
              onChange={(e) => setClearAfter(e.target.value as ClearAfter | "kept")}
              className="rounded-lg border border-edge bg-ground px-2 py-1 text-ink"
            >
              {clearAfter === "kept" && self?.statusExpiresAt && (
                <option value="kept">As set, {statusUntil(self.statusExpiresAt)}</option>
              )}
              {CLEAR_AFTER.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className={buttonClass("primary")}>
        {busy ? "Saving…" : "Save profile"}
      </button>
    </form>
  );
}

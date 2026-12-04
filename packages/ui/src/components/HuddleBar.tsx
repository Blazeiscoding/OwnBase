import { useEffect, useRef, useState } from "react";
import type { ID, User } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { channelTitle } from "../lib/format.js";
import { Avatar } from "./Avatar.js";
import { Icon } from "./Icon.js";
import { Popover } from "./Popover.js";
import { HuddleControls } from "./HuddleControls.js";
import { NotesBadge } from "./CallNotes.js";
import { HuddleAudio } from "./HuddleAudio.js";
import { Tooltip } from "./Tooltip.js";
import {
  aloneLine,
  bigCallLine,
  ringingLine,
  useRingNotice,
  type HuddleView,
} from "../lib/huddleView.js";
import { useToast } from "./Toast.js";
import type { HuddleState } from "@ownbase/client-core";
import { namesList } from "../lib/catchUp.js";
import { useCallPreferences } from "../lib/callPreferences.js";
import { useCallVolumes } from "../lib/callVolumes.js";
import { PersonVolume } from "./PersonVolume.js";
import { CallAnnouncer } from "./CallAnnouncer.js";
import { ReactionTicker } from "./CallReactions.js";
import { CallDock } from "./CallDock.js";
import { CallKeys } from "./CallKeys.js";

/** Someone in the call, as the bar and its roster need them. */
interface Person {
  key: string;
  /** Someone else in the call, whose volume is yours to set; absent for you. */
  peerId?: ID;
  user: User | undefined;
  /** "You" or a display name. */
  name: string;
  speaking: boolean;
  muted: boolean;
  /** Hears nobody, their microphone off with it (K16). */
  deafened?: boolean;
  /** Muted by you, for you alone. */
  mutedForYou?: boolean;
  connecting: boolean;
  /** Connecting has taken long enough to know something is wrong. */
  stuck: boolean;
  /** Was connected, dropped, and is being connected again. */
  reconnecting?: boolean;
  /** Sharing a screen with its sound, whose volume is yours to set as well. */
  screenSound?: boolean;
  /** Their hand is raised (K17). */
  hand?: boolean;
}

/** Their name, with a raised hand and what else is true of them, for a label. */
const labelOf = (p: Person, state: string | null) =>
  [p.name, p.hand && "hand raised", state].filter(Boolean).join(", ");

/** How many faces the bar shows before the rest are counted. */
const FACES = 4;

/** What is true of someone besides their name, for a label or the roster. */
function stateOf(p: Person): string | null {
  if (p.connecting)
    return p.stuck ? "can't connect" : p.reconnecting ? "reconnecting…" : "connecting…";
  // Before talking: it is why you cannot hear them.
  if (p.mutedForYou) return "muted for you";
  if (p.speaking) return "talking";
  if (p.deafened) return "deafened";
  if (p.muted) return "muted";
  return null;
}

/**
 * A face in the huddle bar. The ring is the answer to "who is talking?", which
 * in a call of more than three people is the only question anyone has.
 */
function HuddleFace({ person, size = 24 }: { person: Person; size?: number }) {
  const state = stateOf(person);
  return (
    <span
      title={labelOf(person, state)}
      className={`relative flex shrink-0 rounded-full ring-2 transition-colors ${
        person.speaking ? "ring-online" : "ring-transparent"
      } ${person.connecting ? "opacity-40" : ""}`}
    >
      <Avatar user={person.user} size={size} />
      {person.hand && (
        <span className="absolute -right-1 -top-1 animate-badge-in rounded-full bg-raised p-0.5 text-copper">
          <Icon name="hand" size={9} />
        </span>
      )}
      {person.mutedForYou ? (
        <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-raised p-0.5 text-alert">
          <Icon name="volumeOff" size={9} />
        </span>
      ) : (
        person.muted && (
          <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-raised p-0.5 text-ink-dim">
            <Icon name={person.deafened ? "headphonesOff" : "micOff"} size={9} />
          </span>
        )
      )}
    </span>
  );
}

/**
 * Everyone in the call, by name, with who is talking, muted or still
 * connecting, and how loud each of the others is to you. The faces in the bar
 * are too small to tell people apart by, so they open this.
 */
function HuddlePeople({ people }: { people: Person[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const extra = people.length - FACES;
  return (
    <>
      <Tooltip label="See everyone in the huddle">
        <button
          ref={anchor}
          type="button"
          aria-label={`Everyone in the huddle (${people.length})`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex h-10 shrink-0 items-center gap-1.5 rounded-full px-2 transition-colors hover:bg-ink/[0.05]"
        >
          {people.slice(0, FACES).map((p) => (
            <HuddleFace key={p.key} person={p} />
          ))}
          {extra > 0 && (
            <span className="tabular flex h-6 min-w-6 items-center justify-center rounded-full bg-ink/[0.08] px-1.5 text-[11px] font-semibold text-ink-dim">
              +{extra}
            </span>
          )}
        </button>
      </Tooltip>
      {open && (
        <Popover
          label="Everyone in the huddle"
          anchor={anchor}
          onClose={() => setOpen(false)}
          width={300}
        >
          <p className="px-4 pb-1 pt-3 text-xs font-semibold text-ink-faint">
            In the huddle · {people.length}
          </p>
          <ul aria-label="In the huddle" className="px-2 pb-2">
            {people.map((p) => {
              const state = stateOf(p);
              return (
                <li key={p.key} aria-label={labelOf(p, state)} className="rounded-lg px-2 py-1.5">
                  <div className="flex items-center gap-2.5">
                    <HuddleFace person={p} size={28} />
                    <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
                    {state && (
                      <span
                        className={`shrink-0 text-xs ${
                          p.stuck || p.mutedForYou
                            ? "text-alert"
                            : p.speaking
                              ? "text-online"
                              : "text-ink-faint"
                        }`}
                      >
                        {state[0]!.toUpperCase() + state.slice(1)}
                      </span>
                    )}
                  </div>
                  {p.peerId && (
                    <div className="pl-7">
                      <PersonVolume userId={p.peerId} name={p.name} />
                      {p.screenSound && <PersonVolume userId={p.peerId} name={p.name} screen />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Popover>
      )}
    </>
  );
}

/**
 * Tells everyone in a call that has grown past what it holds up with, in a
 * notice that goes by itself, as it gets that big: again only once it has
 * shrunk and grown again, since the line it says changes only then. Here
 * because the bar stays mounted for the whole huddle, behind the call as well.
 */
function BigCallNotice({ huddle }: { huddle: HuddleState }) {
  const toast = useToast();
  const cameras = huddle.peers.filter((p) => p.cameraStream).length + (huddle.cameraOn ? 1 : 0);
  // You and everyone else.
  const big = bigCallLine(huddle.peers.length + 1, cameras);
  useEffect(() => {
    if (big) toast({ message: big, kind: "info" });
  }, [big, toast]);
  return null;
}

/**
 * The bar shown in a huddle while the chat is on show: who is there, the
 * controls, and the way to the call. While the call shows instead, it has the
 * controls, and only the call's sound plays from here, in the same place, so
 * moving between the two never cuts it.
 */
export function HuddleBar({
  view = "chat",
  onViewChange,
  onShowCallLog,
  onOpenSettings,
}: {
  view?: HuddleView;
  onViewChange?: (view: HuddleView) => void;
  /** Opens the call log, for someone who cannot connect to know why. */
  onShowCallLog?: () => void;
  /** Opens Voice & video settings. */
  onOpenSettings: () => void;
}) {
  const huddle = useWorkspace((s) => s.huddle);
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const selfId = useWorkspace((s) => s.self?.id);
  const ring = useWorkspace((s) => (s.huddle ? s.rings[s.huddle.channelId] : undefined));
  const ringNotice = useWorkspace((s) => s.ringNotice);
  const speakerId = useCallPreferences().devices.speakerId;
  const { volumes } = useCallVolumes();
  const notice = useRingNotice(ringNotice, huddle?.channelId, huddle?.peers.length === 0);

  if (!huddle) return null;
  const channel = channels[huddle.channelId];
  const where = channel
    ? channel.name
      ? `#${channel.name}`
      : channelTitle(channel, users, selfId)
    : "huddle";

  const waiting = huddle.peers.filter((p) => !p.connected);
  // Someone who was here and dropped is being connected again, which is news;
  // anyone still arriving is only connecting.
  const connecting =
    waiting.length === 0
      ? ""
      : waiting.every((p) => p.reconnecting)
        ? " · Reconnecting…"
        : " · Connecting…";
  // Someone who has taken too long to connect: say so, and offer the reason.
  const stuck = huddle.peers.filter((p) => !p.connected && p.trouble);
  const hands = huddle.hands ?? [];
  const everyone: Person[] = [
    {
      key: "self",
      user: selfId ? users[selfId] : undefined,
      name: "You",
      speaking: huddle.speaking,
      muted: huddle.micMuted,
      deafened: !!huddle.deafened,
      connecting: false,
      stuck: false,
    },
    ...huddle.peers.map((p) => ({
      key: p.userId,
      peerId: p.userId,
      user: users[p.userId],
      name: users[p.userId]?.displayName ?? "Someone",
      speaking: p.connected && p.speaking,
      muted: p.connected && p.micMuted,
      deafened: p.connected && !!p.deafened,
      mutedForYou: volumes[p.userId]?.muted ?? false,
      connecting: !p.connected,
      stuck: !p.connected && !!p.trouble,
      reconnecting: !p.connected && !!p.reconnecting,
      screenSound: !!p.screenSoundStream,
    })),
  ];
  // Raised hands first, first raised first (K17); everyone else as they were.
  const handOf = (p: Person) => hands.indexOf(p.peerId ?? selfId ?? "");
  const people = everyone
    .map((p) => ({ ...p, hand: handOf(p) >= 0 }))
    .sort((a, b) => (a.hand && b.hand ? handOf(a) - handOf(b) : +b.hand - +a.hand));
  const sharer = huddle.peers.find((p) => p.screenStream);
  const sharing = sharer
    ? ` · ${users[sharer.userId]?.displayName ?? "Someone"} is sharing their screen`
    : huddle.sharingScreen
      ? " · You're sharing your screen"
      : "";
  // Everyone by name, so the line answers "who is here?" without a hover.
  const ringing = ringingLine(ring, users);
  const summary =
    huddle.peers.length === 0
      ? (aloneLine(ring, ringNotice, huddle.channelId, users) ?? "Waiting for someone to join…")
      : stuck.length > 0
        ? `Can't connect to ${stuck
            .map((p) => users[p.userId]?.displayName ?? "someone")
            .join(", ")} · Trying again`
        : `With ${namesList(huddle.peers.map((p) => users[p.userId]?.displayName ?? "someone"))}${
            connecting
          }${sharing}${ringing ? ` · ${ringing}` : ""}${notice ? ` · ${notice}` : ""}`;
  const calling = view === "call";
  return (
    <div
      role="region"
      aria-label="Active huddle"
      hidden={calling}
      className="huddle-live mx-4 mb-2 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-2.5"
    >
      <HuddleAudio
        peers={huddle.peers}
        speakerId={speakerId}
        volumes={volumes}
        deafened={!!huddle.deafened}
      />
      <CallKeys />
      <CallAnnouncer
        peerIds={huddle.peers.map((p) => p.userId)}
        users={users}
        selfId={selfId}
        hands={hands}
        reactions={huddle.reactions}
      />
      <BigCallNotice huddle={huddle} />
      <CallDock where={where} />
      {!calling && (
        <>
          {/* The minimum width is what sends the controls to a line of their own on a phone. */}
          <div className="flex min-w-40 flex-1 items-center gap-2.5">
            <Icon name="headphones" className="text-online" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <div className="truncate text-sm font-semibold" title={`Huddle in ${where}`}>
                  Huddle in {where}
                </div>
                <NotesBadge channelId={huddle.channelId} />
              </div>
              <div role="status" className="truncate text-xs text-ink-faint" title={summary}>
                {summary}
              </div>
              {stuck.length > 0 && onShowCallLog && (
                <button
                  type="button"
                  onClick={onShowCallLog}
                  className="text-xs text-copper underline decoration-copper/40 hover:decoration-copper"
                >
                  Why? See the call log
                </button>
              )}
            </div>
          </div>

          <ReactionTicker reactions={huddle.reactions} users={users} />
          <HuddlePeople people={people} />

          {/* An icon, so the bar fits one row on a laptop beside the controls. */}
          {onViewChange && (
            <Tooltip label="Show call">
              <button
                type="button"
                aria-label="Show call"
                onClick={() => onViewChange("call")}
                className="flex size-10 shrink-0 items-center justify-center rounded-full border border-edge text-ink-dim transition-colors hover:border-ink-faint hover:text-ink"
              >
                <Icon name="expand" size={16} />
              </button>
            </Tooltip>
          )}

          <HuddleControls onOpenSettings={onOpenSettings} />
        </>
      )}
    </div>
  );
}

/** The header's control lives on its own, so the bar can load only for a call. */
export { HuddleButton } from "./HuddleButton.js";

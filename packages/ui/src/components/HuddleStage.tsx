import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { CallReaction, CallView, HuddleState } from "@ownbase/client-core";
import type { ID, User } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { avatarColor, channelTitle } from "../lib/format.js";
import { aloneLine, ringingLine, useRingNotice } from "../lib/huddleView.js";
import { Avatar, usePicture } from "./Avatar.js";
import { HuddleControls } from "./HuddleControls.js";
import { NotesBadge } from "./CallNotes.js";
import { TileReactions } from "./CallReactions.js";
import { Icon, type IconName } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import { screenSoundKey, useCallVolumes, type PersonVolume as Volume } from "../lib/callVolumes.js";
import { PersonVolume } from "./PersonVolume.js";
import { attachStream } from "../lib/attachStream.js";

/** Cameras send 16:9, so tiles keep that shape and nobody's head is cropped off. */
const ASPECT = 16 / 9;
const GAP = 12;

/**
 * The largest 16:9 tile that fits `count` of them into a width × height box,
 * and how many go in a row. Trying every column count is cheap at the sizes a
 * mesh call reaches, and it beats a fixed grid in both directions: two people
 * sit side by side in a wide box and stacked in a tall one.
 */
export function bestFit(
  count: number,
  width: number,
  height: number,
  gap = GAP,
  aspect = ASPECT,
): { columns: number; width: number } {
  let best = { columns: 1, width: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.ceil(count / columns);
    const byWidth = (width - gap * (columns - 1)) / columns;
    const byHeight = ((height - gap * (rows - 1)) / rows) * aspect;
    const tile = Math.min(byWidth, byHeight);
    if (tile > best.width) best = { columns, width: tile };
  }
  return { columns: best.columns, width: Math.max(0, Math.floor(best.width)) };
}

/** The space between thumbnails in the row under the main view (Tailwind's gap-2). */
const STRIP_GAP = 8;
/** The shortest a thumbnail in the row gets: room for a face, and the name under it in the corner. */
const STRIP_SMALLEST = 96;
/** The bottom of a tile the name takes: its pill and the space under it. */
const NAME_ROOM = 32;
/** Room under a row that scrolls, for its scrollbar, so it never scrolls up and down too. */
const STRIP_SCROLLBAR = 10;

/**
 * The thumbnails' size in the row under the main view. They are as tall as a
 * sixth of the stage allows (96 to 120 px), and smaller when the row would not
 * fit across. Never under 96 px, as in Discord: below that the name has no
 * room beside the face. Past that the row scrolls.
 */
export function stripSize(
  count: number,
  width: number,
  height: number,
): { width: number; height: number; scrolls: boolean } {
  const tallest = Math.min(120, Math.max(STRIP_SMALLEST, height * 0.17));
  const across = (width - STRIP_GAP * (count - 1)) / Math.max(1, count) / ASPECT;
  const tall = Math.floor(Math.max(STRIP_SMALLEST, Math.min(tallest, across)));
  const wide = Math.floor(tall * ASPECT);
  if (count * wide + STRIP_GAP * (count - 1) <= width)
    return { width: wide, height: tall, scrolls: false };
  // Too many to fit even at the smallest: as many whole tiles as fit fill the
  // width exactly, so the row ends on a tile and not halfway through one.
  const smallest = Math.floor(STRIP_SMALLEST * ASPECT);
  const shown = Math.max(1, Math.floor((width + STRIP_GAP) / (smallest + STRIP_GAP)));
  const fills = Math.floor((width - STRIP_GAP * (shown - 1)) / shown);
  return {
    width: fills,
    height: Math.max(STRIP_SMALLEST, Math.floor(fills / ASPECT)),
    scrolls: true,
  };
}

/** One thing on the stage: a person, on camera or not, or a shared screen. */
interface StageItem {
  key: string;
  kind: "person" | "screen";
  userId: ID | undefined;
  user: User | undefined;
  /** "You", a display name, "Your screen" or "Priya Shah's screen". */
  name: string;
  stream: MediaStream | null;
  self: boolean;
  speaking: boolean;
  muted: boolean;
  /** Hears nobody, their microphone off with it (K16). */
  deafened?: boolean;
  /** Muted by you, for you alone: their voice, or a shared screen's sound. */
  mutedForYou?: boolean;
  /** A shared screen that sends its sound too. */
  sound?: boolean;
  connecting: boolean;
  /** Connecting has taken long enough to know something is wrong. */
  stuck?: boolean;
  /** Was connected, dropped, and is being connected again. */
  reconnecting?: boolean;
  /** Their hand is raised (K17). */
  hand?: boolean;
  /** Their reactions still showing (K17). */
  reactions?: CallReaction[];
}

/** Shares first, since they are what people came to look at, then everyone, you first. */
function stageItems(
  huddle: HuddleState,
  users: Record<ID, User>,
  selfId: ID | undefined,
  volumes: Record<ID, Volume> = {},
): StageItem[] {
  const nameOf = (id: ID) => users[id]?.displayName ?? "Someone";
  const me = selfId ? users[selfId] : undefined;
  // What is shown over someone's tile besides the picture (K17).
  const over = (id: ID | undefined) => ({
    hand: !!id && !!huddle.hands?.includes(id),
    reactions: huddle.reactions?.filter((r) => r.userId === id) ?? [],
  });
  const items: StageItem[] = [];
  for (const p of huddle.peers)
    if (p.screenStream)
      items.push({
        key: `screen:${p.userId}`,
        kind: "screen",
        userId: p.userId,
        user: users[p.userId],
        name: `${nameOf(p.userId)}'s screen`,
        stream: p.screenStream,
        self: false,
        speaking: false,
        muted: false,
        sound: !!p.screenSoundStream,
        mutedForYou: !!p.screenSoundStream && (volumes[screenSoundKey(p.userId)]?.muted ?? false),
        connecting: !p.connected,
        reconnecting: !p.connected && !!p.reconnecting,
      });
  if (huddle.localScreenStream)
    items.push({
      key: "screen:self",
      kind: "screen",
      userId: selfId,
      user: me,
      name: "Your screen",
      stream: huddle.localScreenStream,
      self: true,
      speaking: false,
      muted: false,
      sound: huddle.sharingScreenSound ?? false,
      connecting: false,
    });
  items.push({
    key: "self",
    kind: "person",
    userId: selfId,
    user: me,
    name: "You",
    stream: huddle.localCameraStream,
    self: true,
    speaking: huddle.speaking,
    muted: huddle.micMuted,
    deafened: !!huddle.deafened,
    connecting: false,
    ...over(selfId),
  });
  for (const p of huddle.peers)
    items.push({
      key: p.userId,
      kind: "person",
      userId: p.userId,
      user: users[p.userId],
      name: nameOf(p.userId),
      stream: p.cameraStream,
      self: false,
      speaking: p.speaking,
      muted: p.micMuted,
      deafened: !!p.deafened,
      mutedForYou: volumes[p.userId]?.muted ?? false,
      connecting: !p.connected,
      stuck: !p.connected && !!p.trouble,
      reconnecting: !p.connected && !!p.reconnecting,
      ...over(p.userId),
    });
  return items;
}

/** What a tile is called for a screen reader: who, and what is off. */
function describe(item: StageItem): string {
  const parts = [item.name];
  if (item.hand) parts.push("hand raised");
  if (item.kind === "screen") {
    if (item.sound) parts.push(item.mutedForYou ? "sound muted for you" : "with sound");
    if (item.connecting) parts.push(item.reconnecting ? "reconnecting" : "connecting");
    return parts.join(", ");
  }
  if (!item.stream) parts.push("camera off");
  if (item.deafened) parts.push("deafened");
  else if (item.muted) parts.push("muted");
  if (item.mutedForYou) parts.push("muted for you");
  if (item.connecting)
    parts.push(item.stuck ? "can't connect" : item.reconnecting ? "reconnecting" : "connecting");
  return parts.join(", ");
}

/**
 * Whether two renders of a tile show the same. The items are made afresh each
 * render, so they are compared field by field, the reactions one by one.
 */
function sameItem(a: StageItem, b: StageItem): boolean {
  const keys = Object.keys(b) as (keyof StageItem)[];
  if (keys.length !== Object.keys(a).length) return false;
  return keys.every((key) => {
    if (key !== "reactions") return a[key] === b[key];
    const [x = [], y = []] = [a.reactions, b.reactions];
    return x.length === y.length && x.every((r, i) => r === y[i]);
  });
}

/** A tile's picture of someone else: whose, which, and how tall, in CSS pixels. */
interface Drawn {
  userId: ID;
  kind: StageItem["kind"];
  height: number;
}

/** Tells the stage how tall a tile draws its picture, or, with null, that it no longer does. */
type ReportDrawn = (key: string, drawn: Drawn | null) => void;
const ReportDrawn = createContext<ReportDrawn>(() => {});

/**
 * How tall the tiles draw each other person's camera and share, in device
 * pixels; each has one tile at most. Out of sight, nothing is.
 */
function drawnViews(tiles: Iterable<Drawn>): Map<ID, CallView> {
  const views = new Map<ID, CallView>();
  if (document.visibilityState === "hidden") return views;
  const scale = window.devicePixelRatio || 1;
  for (const { userId, kind, height } of tiles) {
    const view = views.get(userId) ?? { camera: 0, screen: 0 };
    const pixels = Math.round(height * scale);
    if (kind === "person") view.camera = pixels;
    else view.screen = pixels;
    views.set(userId, view);
  }
  return views;
}

/**
 * Gathers how tall each tile draws someone else's camera or share, and gives
 * it to the client, which asks each of them to send no bigger (E13b). In a
 * mesh every viewer costs the sender an encoder of its own, so a picture
 * nobody looks at, behind the chat or in a window out of sight, is sent not
 * at all. The call closing draws nothing.
 */
function useCallViews(): ReportDrawn {
  const client = useClient();
  const tiles = useRef(new Map<string, Drawn>());
  const queued = useRef(false);
  const send = useCallback(() => {
    queued.current = false;
    client.calls.setCallViews(drawnViews(tiles.current.values()));
  }, [client]);
  const report = useCallback<ReportDrawn>(
    (key, drawn) => {
      if (drawn) tiles.current.set(key, drawn);
      else tiles.current.delete(key);
      if (queued.current) return;
      queued.current = true;
      // Once every tile of a render has said, not once for each.
      queueMicrotask(send);
    },
    [send],
  );
  useEffect(() => {
    document.addEventListener("visibilitychange", send);
    return () => {
      document.removeEventListener("visibilitychange", send);
      client.calls.setCallViews(new Map());
    };
  }, [client, send]);
  return report;
}

/** An element's size, followed as it changes. A callback ref, so a new element is measured too. */
function useElementSize() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size] as const;
}

/**
 * A video surface. Muted is not optional: the audio arrives on its own
 * element, and playing it here as well would double every voice.
 */
function Video({
  stream,
  mirrored,
  fit,
  onAspect,
}: {
  stream: MediaStream;
  mirrored?: boolean;
  /** A face fills its tile; a shared screen has to be shown whole. */
  fit: "cover" | "contain";
  /** Told the picture's shape when it is known and whenever it changes, as a shared window is resized. */
  onAspect?: (aspect: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const report = useRef(onAspect);
  report.current = onAspect;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const detach = attachStream(el, stream);
    const measure = () => {
      if (el.videoWidth > 0 && el.videoHeight > 0) report.current?.(el.videoWidth / el.videoHeight);
    };
    el.addEventListener("loadedmetadata", measure);
    el.addEventListener("resize", measure);
    measure();
    return () => {
      el.removeEventListener("loadedmetadata", measure);
      el.removeEventListener("resize", measure);
      detach();
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      className={`size-full ${fit === "cover" ? "object-cover" : "object-contain"} ${
        mirrored ? "-scale-x-100" : ""
      }`}
    />
  );
}

/** Everything inside a tile but its frame: the picture, the name, who is talking. */
function TileBody({
  item,
  height,
  onAspect,
}: {
  item: StageItem;
  height: number;
  onAspect?: (aspect: number) => void;
}) {
  // Scaled to the tile, so a face in a big tile is not a postage stamp.
  // A short tile, like a thumbnail in the row under a share, centres the face
  // in the space above the name: in the middle, a long name ran right under
  // it and read as a caption stuck to the picture.
  const short = height < 140;
  const avatar = short
    ? Math.max(20, Math.min(40, height - NAME_ROOM - 24))
    : Math.round(Math.min(112, Math.max(32, height * 0.34)));
  // Said with the camera off as well, so it comes the right size when it goes on.
  const report = useContext(ReportDrawn);
  const picture = usePicture(item.stream ? undefined : item.user);
  const { key, userId, kind, self } = item;
  useEffect(() => {
    if (self || !userId) return;
    report(key, { userId, kind, height });
    return () => report(key, null);
  }, [report, key, userId, kind, self, height]);
  return (
    <>
      {item.stream ? (
        <Video
          stream={item.stream}
          mirrored={item.self && item.kind === "person"}
          fit={item.kind === "screen" ? "contain" : "cover"}
          onAspect={onAspect}
        />
      ) : (
        <div
          className="flex size-full items-center justify-center"
          style={{
            paddingBottom: short ? NAME_ROOM : undefined,
            background:
              item.userId && !picture
                ? `radial-gradient(circle at 50% 45%, ${avatarColor(item.userId, 0.25)}, transparent 70%)`
                : undefined,
          }}
        >
          {picture && (
            // As Discord does with the camera off: their own picture, blurred,
            // fills the tile. Still, so the blur is drawn once, not every frame.
            <img
              src={picture}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 size-full scale-125 object-cover opacity-25 blur-2xl saturate-75"
            />
          )}
          <div className="relative">
            <Avatar user={item.user} size={avatar} />
          </div>
        </div>
      )}
      {item.connecting && (
        <span className="absolute inset-0 flex items-center justify-center gap-2 bg-black/50 text-xs text-white">
          <span
            className="size-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white"
            aria-hidden="true"
          />
          {item.stuck
            ? "Can't connect · trying again"
            : item.reconnecting
              ? "Reconnecting…"
              : "Connecting…"}
        </span>
      )}
      {item.hand && (
        <span
          data-hand=""
          className="call-dark pointer-events-none absolute left-2 top-2 flex animate-badge-in items-center rounded-lg bg-black/65 p-1.5 text-copper"
        >
          <Icon name="hand" size={18} />
        </span>
      )}
      {item.reactions && (
        <TileReactions reactions={item.reactions} rise={Math.round(height * 0.55)} />
      )}
      {/* Dark on any picture and in either theme, so its red is Onyx's, which reads on it.
          Not blurred: a blur over a video is drawn again at every frame of it, for
          every tile, and a call of seven spent a fifth of a core per person on it. */}
      <span
        aria-hidden="true"
        className="call-dark pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-black/65 px-2 py-1 text-xs font-medium text-white"
      >
        {item.kind === "screen" && <Icon name="screen" size={13} />}
        {item.sound && !item.mutedForYou && <Icon name="volume" size={13} />}
        {item.muted && (
          <Icon
            name={item.deafened ? "headphonesOff" : "micOff"}
            size={13}
            className="text-alert"
          />
        )}
        {item.mutedForYou && <Icon name="volumeOff" size={13} className="text-alert" />}
        <span className="truncate">{item.name}</span>
      </span>
      {/* Drawn over the picture, since a border under the video would be hidden by it. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 rounded-[inherit] ring-2 ring-inset transition-colors ${
          item.speaking ? "ring-online" : "ring-transparent"
        }`}
      />
    </>
  );
}

/** Someone else, on camera or not, or their screen with its sound: the volume is yours to set. */
const hasVolume = (item: StageItem): item is StageItem & { userId: ID } =>
  (item.kind === "person" || !!item.sound) && !item.self && item.userId !== undefined;

const tileFrame = (item: StageItem, radius = "rounded-2xl") =>
  `relative block size-full overflow-hidden ${radius} ${
    item.kind === "screen" ? "bg-black" : "bg-[var(--call-tile)]"
  }`;

/** A small button over a tile's corner, shown on hover and keyboard focus, and always on touch. */
function TileButton(props: {
  label: string;
  icon: IconName;
  onClick: () => void;
  /** Shown all the time, in the accent: the tile is pinned, and this lets it go. */
  active?: boolean;
  /** In the corner, or beside the one there. */
  place?: "corner" | "beside";
  /** Whether what it opens is open; it stays in sight while it is. */
  expanded?: boolean;
}) {
  return (
    <Tooltip label={props.label}>
      <button
        aria-label={props.label}
        aria-expanded={props.expanded}
        onClick={props.onClick}
        className={`absolute ${props.place === "beside" ? "right-11" : "right-2"} top-2 flex size-8 items-center justify-center rounded-lg transition-opacity focus-visible:opacity-100 pointer-coarse:opacity-100 ${
          props.active
            ? "bg-copper text-ground hover:bg-copper-deep"
            : `bg-black/65 text-white hover:bg-black/80 group-hover/tile:opacity-100 ${
                props.expanded ? "opacity-100" : "opacity-0"
              }`
        }`}
      >
        <Icon name={props.icon} size={15} />
      </button>
    </Tooltip>
  );
}

/**
 * How loud someone, or the screen they share, is to you, from their tile. It
 * opens in the tile rather than as a popover, so it is there in full screen
 * too, where only the stage is shown.
 */
function TileVolume({ item }: { item: StageItem & { userId: ID } }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  // Stable, so it runs once as the popover mounts rather than on every render.
  const focusSlider = useCallback((el: HTMLDivElement | null) => {
    el?.querySelector<HTMLInputElement>('input[type="range"]')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!(event.target instanceof Node) || !wrap.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
  return (
    <div ref={wrap} className="contents">
      <TileButton
        label={`Volume for ${item.name}`}
        icon="volume"
        place="beside"
        expanded={open}
        onClick={() => setOpen((o) => !o)}
      />
      {open && (
        <div
          role="presentation"
          // The slider takes focus as it opens, so the keyboard is already on it.
          ref={focusSlider}
          className="surface-float absolute inset-x-2 top-1/2 mx-auto max-w-64 -translate-y-1/2 rounded-xl px-2 py-1"
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setOpen(false);
            wrap.current?.querySelector<HTMLElement>("button[aria-expanded]")?.focus();
          }}
        >
          {item.kind === "screen" ? (
            <PersonVolume userId={item.userId} name={item.user?.displayName ?? "Someone"} screen />
          ) : (
            <PersonVolume userId={item.userId} name={item.name} />
          )}
        </div>
      )}
    </div>
  );
}

/** Everyone the same size: the layout without a share or a pin. */
function Gallery({
  items,
  width,
  height,
  onPin,
}: {
  items: StageItem[];
  width: number;
  height: number;
  onPin: (key: string) => void;
}) {
  const fit = bestFit(items.length, width, height);
  const tileHeight = Math.floor(fit.width / ASPECT);
  return (
    <ul
      aria-label="Everyone in the huddle"
      className="mx-auto flex h-full flex-wrap content-center items-center justify-center"
      style={{ gap: GAP, maxWidth: fit.columns * fit.width + (fit.columns - 1) * GAP }}
    >
      {items.map((item) => (
        <li key={item.key} style={{ width: fit.width, height: tileHeight }}>
          <GalleryTile item={item} height={tileHeight} onPin={onPin} />
        </li>
      ))}
    </ul>
  );
}

/** Tile props are equal when they show the same: a call redraws on every change in it. */
type TileProps = { item: StageItem; height: number; onPin: (key: string) => void };
const sameTile = (a: TileProps, b: TileProps) =>
  a.height === b.height && a.onPin === b.onPin && sameItem(a.item, b.item);

/** Someone in the gallery. Drawn again only when what it shows changes, not when someone else starts talking. */
const GalleryTile = memo(function GalleryTile({ item, height, onPin }: TileProps) {
  return (
    <div
      role="group"
      aria-label={describe(item)}
      className={`group/tile ${tileFrame(item)}`}
      onDoubleClick={() => onPin(item.key)}
    >
      <TileBody item={item} height={height} />
      <TileButton label={`Pin ${item.name}`} icon="pin" onClick={() => onPin(item.key)} />
      {hasVolume(item) && <TileVolume item={item} />}
    </div>
  );
}, sameTile);

/** Someone in the row under the main view, drawn again only as GalleryTile is. */
const StripTile = memo(function StripTile({ item, height, onPin }: TileProps) {
  return (
    <Tooltip label={`Show ${item.name} large`}>
      <button
        aria-label={`Pin ${describe(item)}`}
        onClick={() => onPin(item.key)}
        className={`group/tile ${tileFrame(item, "rounded-xl")} text-left outline-offset-2`}
      >
        <TileBody item={item} height={height} />
      </button>
    </Tooltip>
  );
}, sameTile);

/** What you see while you share: your own screen shown full size would only show itself. */
function Presenting({ item, width, height }: { item: StageItem; width: number; height: number }) {
  const client = useClient();
  // Tall enough: the preview above the words, as big as leaves room for them
  // and the button. Short but wide: beside them. Short and narrow, as on a
  // phone: the words and the button, no preview.
  const preview = Math.floor(Math.min(216, height - 200, (width - 40) / ASPECT));
  const layout = preview >= 96 ? "tall" : width >= 560 ? "wide" : "small";
  return (
    <div
      role="group"
      aria-label={describe(item)}
      className={`flex size-full items-center justify-center gap-4 rounded-2xl border border-edge bg-raised/50 p-5 ${
        layout === "wide" ? "flex-row text-left" : "flex-col text-center"
      }`}
    >
      {item.stream && layout !== "small" && (
        <div
          className={`shrink-0 overflow-hidden rounded-xl border border-edge bg-black shadow-lg ${
            layout === "wide" ? "aspect-video h-28" : ""
          }`}
          style={layout === "tall" ? { height: preview, width: preview * ASPECT } : undefined}
        >
          <Video stream={item.stream} fit="contain" />
        </div>
      )}
      <div className="min-w-0">
        <p className="font-semibold">You're sharing your screen</p>
        <p className="mt-1 text-sm text-ink-dim">
          {item.sound
            ? "Everyone in the huddle can see and hear it"
            : "Everyone in the huddle can see it"}
          {layout === "small" ? "." : ". This preview is only for you."}
        </p>
      </div>
      <button
        onClick={() => void client.calls.toggleScreenShare()}
        className="flex shrink-0 items-center gap-2 rounded-xl bg-alert px-4 py-2 text-sm font-semibold text-ground transition-colors hover:bg-alert/85"
      >
        <Icon name="screen" size={16} />
        Stop sharing
      </button>
    </div>
  );
}

/**
 * One thing large and everyone else in a row under it, as Discord shows a
 * stream. The row can be put away, and in full screen it starts put away, so
 * the share has the screen to itself.
 */
function Spotlight({
  main,
  others,
  width,
  height,
  pinned,
  onPin,
  onUnpin,
  strip,
  edge,
  onOpen,
  onStrip,
}: {
  main: StageItem;
  others: StageItem[];
  width: number;
  height: number;
  pinned: boolean;
  onPin: (key: string) => void;
  onUnpin: () => void;
  /** Everyone else shows, in the row under the main view. */
  strip: boolean;
  /** In full screen: the main view out to the screen's edges, with no frame. */
  edge: boolean;
  /** Double-clicking the main view, into full screen and out again. */
  onOpen: () => void;
  /** Hiding or showing the row, from the pill on it. */
  onStrip: () => void;
}) {
  const row = strip && others.length > 0;
  // Small enough to leave the share most of the height, big enough to tell faces apart.
  const thumb = stripSize(others.length, width, height);
  const rowHeight = thumb.height + (thumb.scrolls ? STRIP_SCROLLBAR : 0);
  const mainHeight = row ? height - rowHeight - GAP : height;
  // Which ends of a scrolling row have more past them, each with an arrow.
  const list = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState({ before: false, after: false });
  const track = useCallback(() => {
    const el = list.current;
    const before = !!el && el.scrollLeft > 1;
    const after = !!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((was) => (was.before === before && was.after === after ? was : { before, after }));
  }, []);
  useEffect(track, [track, row, others.length, thumb.width]);
  const step = thumb.width + STRIP_GAP;
  const lastWheel = useRef(0);
  // The picture's own shape, once the video says what it is. A screen is
  // rarely 16:9, and a frame of the wrong shape showed it in wide black bars.
  const [screenAspect, setScreenAspect] = useState<number | null>(null);
  const presenting = main.kind === "screen" && main.self;
  const aspect = main.kind === "screen" ? (screenAspect ?? ASPECT) : ASPECT;
  const box = presenting ? null : bestFit(1, width, mainHeight, GAP, aspect);

  let body: ReactNode;
  if (presenting) {
    body = <Presenting item={main} width={width} height={mainHeight} />;
  } else {
    body = (
      <div
        role="group"
        aria-label={describe(main)}
        className={`group/tile ${tileFrame(main, edge ? "" : "rounded-2xl")}`}
        style={box ? { width: box.width, height: Math.floor(box.width / aspect) } : undefined}
        onDoubleClick={onOpen}
      >
        <TileBody
          item={main}
          height={box ? box.width / aspect : mainHeight}
          onAspect={main.kind === "screen" ? setScreenAspect : undefined}
        />
        {pinned && <TileButton label={`Unpin ${main.name}`} icon="pin" onClick={onUnpin} active />}
        {hasVolume(main) && <TileVolume item={main} />}
      </div>
    );
  }

  return (
    <div className="group/spot relative flex size-full flex-col items-center" style={{ gap: GAP }}>
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">{body}</div>
      {!row && others.length > 0 && <StripPill shown={false} onClick={onStrip} bottom={12} />}
      {row && <StripPill shown onClick={onStrip} bottom={rowHeight + GAP + 12} />}
      {row && (
        <div className="relative flex max-w-full shrink-0">
          <ul
            ref={list}
            aria-label="Everyone else"
            className={`flex min-w-0 max-w-full flex-row gap-2 ${
              thumb.scrolls
                ? "snap-x snap-mandatory items-start overflow-x-auto overflow-y-hidden"
                : ""
            }`}
            style={{ height: rowHeight }}
            onScroll={track}
            onWheel={(e) => {
              // A mouse wheel turns up and down; the row goes sideways, a
              // person at a time, however far one notch says.
              if (!thumb.scrolls || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
              if (e.timeStamp - lastWheel.current < 180) return;
              lastWheel.current = e.timeStamp;
              e.currentTarget.scrollBy({ left: Math.sign(e.deltaY) * step, behavior: "smooth" });
            }}
          >
            {others.map((item) => (
              <li
                key={item.key}
                className="shrink-0 snap-start"
                style={{ width: thumb.width, height: thumb.height }}
              >
                <StripTile item={item} height={thumb.height} onPin={onPin} />
              </li>
            ))}
          </ul>
          {thumb.scrolls && more.before && (
            <RowArrow
              side="before"
              top={thumb.height / 2}
              onClick={() => list.current?.scrollBy({ left: -step, behavior: "smooth" })}
            />
          )}
          {thumb.scrolls && more.after && (
            <RowArrow
              side="after"
              top={thumb.height / 2}
              onClick={() => list.current?.scrollBy({ left: step, behavior: "smooth" })}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** An arrow over one end of the row, there while more people are past that end. */
function RowArrow(props: { side: "before" | "after"; top: number; onClick: () => void }) {
  const label = props.side === "before" ? "Earlier people" : "More people";
  return (
    <div
      className={`absolute -translate-y-1/2 ${props.side === "before" ? "left-1.5" : "right-1.5"}`}
      style={{ top: props.top }}
    >
      <Tooltip label={label}>
        <button
          aria-label={label}
          onClick={props.onClick}
          className="call-dark flex size-8 items-center justify-center rounded-full bg-black/75 text-white shadow-md transition-colors hover:bg-black/90"
        >
          <Icon name={props.side === "before" ? "chevronLeft" : "chevronRight"} size={18} />
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * Discord's pill for the row of people under a share, over the bottom of the
 * main view: to tuck the row away, and to bring it back. Shown with the pointer
 * over the stage or the keyboard on it, and always on touch.
 */
function StripPill({
  shown,
  onClick,
  bottom,
}: {
  shown: boolean;
  onClick: () => void;
  /** Its distance from the stage's bottom, in px: just over the row, or the stage's edge. */
  bottom: number;
}) {
  const label = shown ? "Hide everyone else" : "Show everyone else";
  return (
    <div
      className={`absolute left-1/2 z-10 -translate-x-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/spot:opacity-100 pointer-coarse:opacity-100`}
      style={{ bottom }}
    >
      <Tooltip label={label}>
        <button
          aria-label={label}
          onClick={onClick}
          className="call-dark flex h-8 items-center gap-0.5 rounded-full bg-black/70 px-2.5 text-white shadow-md transition-colors hover:bg-black/85"
        >
          <Icon name={shown ? "chevronDown" : "chevronUp"} size={16} />
          <Icon name="members" size={17} />
        </button>
      </Tooltip>
    </div>
  );
}

/** A button in the call's header or along its bottom, in ink, so it reads in either theme. */
function StageButton(props: {
  label: string;
  /** What pressing it does now, when the name alone does not say. */
  hint?: string;
  icon: IconName;
  pressed?: boolean;
  /** Where its hint shows: under a button in the header, over one at the bottom. */
  side?: "top" | "bottom";
  onClick: () => void;
}) {
  return (
    <Tooltip label={props.hint ?? props.label} side={props.side ?? "bottom"}>
      <button
        aria-label={props.label}
        aria-pressed={props.pressed}
        onClick={props.onClick}
        className={`flex size-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
          props.pressed ? "bg-ink/15 text-ink" : "text-ink/70 hover:bg-ink/10 hover:text-ink"
        }`}
      >
        <Icon name={props.icon} size={18} />
      </button>
    </Tooltip>
  );
}

/**
 * The call, as Discord draws a voice channel: everyone as a tile, and the
 * controls centred along the bottom. Black in Onyx; in White, the window's
 * grey with a white tile for each person. It takes the conversation's column,
 * with the chat beside it where there is room for both and under it where
 * there is not. A share takes the main view by itself, with everyone else in
 * a row under it, and any tile can be pinned there instead.
 *
 * In full screen the share fills the screen, edge to edge, dark in either
 * theme (.call-dark). The header and the controls float over it and step
 * aside after a few seconds without movement; everyone else starts hidden,
 * and the same button brings them back.
 */
export function HuddleStage({
  chat,
  onHide,
  onShowCallLog,
  onOpenSettings,
}: {
  /** The chat beside the call, on a window with room for both; absent on a narrower one. */
  chat?: { shown: boolean; onToggle: () => void };
  /** Back to the chat; the huddle carries on. */
  onHide: () => void;
  /** Opens the call log, for someone who cannot connect to know why. */
  onShowCallLog?: () => void;
  /** Opens Voice & video settings, from the device menus. */
  onOpenSettings: () => void;
}) {
  const huddle = useWorkspace((s) => s.huddle);
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const selfId = useWorkspace((s) => s.self?.id);
  const ring = useWorkspace((s) => (s.huddle ? s.rings[s.huddle.channelId] : undefined));
  const ringNotice = useWorkspace((s) => s.ringNotice);
  const notice = useRingNotice(ringNotice, huddle?.channelId, huddle?.peers.length === 0);
  const { volumes } = useCallVolumes();
  const stage = useRef<HTMLElement | null>(null);
  const [measure, area] = useElementSize();
  const reportDrawn = useCallViews();
  const [pinned, setPinned] = useState<string | null>(null);
  const [grid, setGrid] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  /** Whether everyone else shows under the spotlight, in the call and in full screen. */
  const [strip, setStrip] = useState({ call: true, fullscreen: false });
  // Kept, so a memoized tile is not drawn again for a new one.
  const pin = useCallback((key: string) => {
    setPinned(key);
    setGrid(false);
  }, []);

  useEffect(() => {
    const onChange = () =>
      setFullscreen(stage.current !== null && document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // In full screen the controls sit over the picture, so they step aside, with
  // the pointer, once nobody has moved for a few seconds. Any movement or key
  // brings them back, and keyboard focus inside them keeps them there.
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const el = stage.current;
    if (!fullscreen || !el) {
      setIdle(false);
      return;
    }
    let timer = setTimeout(() => setIdle(true), 3000);
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), 3000);
    };
    // A tap on a touch screen moves nothing, so pressing counts as well.
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    for (const type of events) el.addEventListener(type, wake);
    return () => {
      clearTimeout(timer);
      for (const type of events) el.removeEventListener(type, wake);
    };
  }, [fullscreen]);

  if (!huddle) return null;

  const items = stageItems(huddle, users, selfId, volumes);
  const pinnedItem = pinned ? items.find((i) => i.key === pinned) : undefined;
  const firstShare =
    items.find((i) => i.kind === "screen" && !i.self) ?? items.find((i) => i.kind === "screen");
  // Someone pinned who has left, or a grid with nothing left to spotlight, is
  // let go now, or it would come back unasked when they rejoin or share again.
  if (pinned !== null && !pinnedItem) setPinned(null);
  if (grid && !firstShare && !pinnedItem) setGrid(false);
  const main = grid ? undefined : (pinnedItem ?? firstShare);
  const others = main ? items.filter((i) => i.key !== main.key) : [];
  const showStrip = fullscreen ? strip.fullscreen : strip.call;
  // A phone's width has no room beside the controls, so these go up into the header.
  const compact = area.width > 0 && area.width < 600;

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void stage.current?.requestFullscreen().catch(() => {});
  };
  // A browser leaves full screen on Escape by itself; the desktop app does not.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || document.fullscreenElement !== stage.current) return;
    e.preventDefault();
    void document.exitFullscreen().catch(() => {});
  };

  const channel = channels[huddle.channelId];
  const where = channel
    ? channel.name
      ? `#${channel.name}`
      : channelTitle(channel, users, selfId)
    : "Huddle";
  const stuck = huddle.peers.some((p) => !p.connected && p.trouble);
  // Who a ring still rings, and for whoever rang or asked, how it went (E10, K18).
  const ringLine =
    huddle.peers.length === 0
      ? aloneLine(ring, ringNotice, huddle.channelId, users)
      : (ringingLine(ring, users) ?? notice);
  const viewButtons = (side: "top" | "bottom") => (
    <>
      {main && others.length > 0 && (
        <StageButton
          label="Everyone else"
          hint={showStrip ? "Hide everyone else" : "Show everyone else"}
          icon="members"
          pressed={showStrip}
          side={side}
          onClick={() =>
            setStrip((s) =>
              fullscreen ? { ...s, fullscreen: !s.fullscreen } : { ...s, call: !s.call },
            )
          }
        />
      )}
      {document.fullscreenEnabled && (
        <StageButton
          label="Full screen"
          hint={fullscreen ? "Leave full screen" : "Full screen"}
          icon={fullscreen ? "fullscreenExit" : "fullscreen"}
          pressed={fullscreen}
          side={side}
          onClick={toggleFullscreen}
        />
      )}
    </>
  );
  const focusText = main
    ? main.kind === "screen"
      ? main.self
        ? "You're sharing your screen"
        : `${main.user?.displayName ?? "Someone"} is sharing their screen`
      : `${main.name} is pinned`
    : null;

  // Over the picture in full screen, shaded so they read on any share, and out
  // of the way while nobody moves. Keyboard focus keeps them; the focus a
  // click leaves on Full screen does not.
  const floating = (edge: "top" | "bottom") =>
    fullscreen
      ? `absolute inset-x-0 z-10 transition-opacity duration-300 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 ${
          edge === "top"
            ? "top-0 bg-linear-to-b from-black/75 to-transparent"
            : "bottom-0 bg-linear-to-t from-black/75 to-transparent"
        } ${idle ? "pointer-events-none opacity-0" : "opacity-100"}`
      : "";

  return (
    <ReportDrawn.Provider value={reportDrawn}>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the call's shortcuts work from any of its controls */}
      <section
        ref={stage}
        aria-label="Huddle call"
        onKeyDown={onKeyDown}
        className={`flex flex-col bg-[var(--call-ground)] text-ink ${fullscreen ? "call-dark" : ""} ${
          idle ? "cursor-none" : ""
        } ${chat?.shown ? "relative min-w-0 flex-1" : "absolute inset-0 z-20"}`}
      >
        <div className={`flex h-14 shrink-0 items-center gap-1 pl-4 pr-2 ${floating("top")}`}>
          {/* Where the call is, and who is on the main view at a glance: their
            face, the sentence, and a badge while it is a screen. On a phone
            the sentence has the room; the app's header already says where. */}
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Icon name="headphones" size={18} className="shrink-0 text-online" />
            <p
              className={`max-w-[40%] shrink-0 truncate text-[15px] font-semibold ${
                compact && main ? "sr-only" : ""
              }`}
            >
              {where}
            </p>
            <NotesBadge channelId={huddle.channelId} />
            {main && (
              <>
                {!compact && <span aria-hidden="true" className="h-4 w-px shrink-0 bg-ink/15" />}
                {main.user && <Avatar user={main.user} size={20} />}
                <p className="min-w-0 truncate text-sm text-ink-dim">{focusText}</p>
                {main.kind === "screen" && (
                  <span
                    aria-hidden="true"
                    className="shrink-0 rounded-md bg-alert px-1.5 py-0.5 text-[11px] font-semibold text-ground"
                  >
                    Live
                  </span>
                )}
              </>
            )}
            {ringLine && (
              <>
                <span aria-hidden="true" className="h-4 w-px shrink-0 bg-ink/15" />
                <p role="status" className="min-w-0 truncate text-sm text-ink-dim">
                  {ringLine}
                </p>
              </>
            )}
            {stuck && onShowCallLog && (
              <button
                type="button"
                onClick={onShowCallLog}
                className="shrink-0 text-xs text-copper underline decoration-copper/40 hover:decoration-copper"
              >
                Can't connect to someone? See the call log
              </button>
            )}
          </div>
          {compact && viewButtons("bottom")}
          {(firstShare || pinnedItem) && (
            <StageButton
              label="Grid view"
              hint={grid ? "Show the shared screen large again" : "Show everyone the same size"}
              icon="grid"
              pressed={grid}
              onClick={() => {
                setGrid((on) => !on);
                setPinned(null);
              }}
            />
          )}
          {chat && !fullscreen && (
            <StageButton
              label="Chat"
              hint={chat.shown ? "Hide the chat" : "Show the chat beside the call"}
              icon="messages"
              pressed={chat.shown}
              onClick={chat.onToggle}
            />
          )}
          {!fullscreen && (
            <StageButton
              label="Hide call"
              hint="Back to the chat. The huddle keeps going."
              icon="chevronDown"
              onClick={onHide}
            />
          )}
        </div>
        <div
          ref={measure}
          className={`min-h-0 flex-1 ${
            !fullscreen ? "px-3" : main ? (showStrip ? "pb-24" : "") : "px-4 py-16"
          }`}
        >
          {main ? (
            <Spotlight
              main={main}
              others={others}
              width={area.width - (fullscreen ? 0 : 24)}
              height={area.height - (fullscreen && showStrip ? 96 : 0)}
              pinned={main.key === pinned}
              onPin={pin}
              onUnpin={() => setPinned(null)}
              strip={showStrip}
              edge={fullscreen}
              onOpen={toggleFullscreen}
              onStrip={() =>
                setStrip((s) =>
                  fullscreen ? { ...s, fullscreen: !s.fullscreen } : { ...s, call: !s.call },
                )
              }
            />
          ) : (
            <Gallery
              items={items.filter((i) => i.kind === "person" || grid)}
              width={area.width - (fullscreen ? 32 : 24)}
              height={area.height - (fullscreen ? 128 : 0)}
              onPin={pin}
            />
          )}
        </div>
        <div
          className={`shrink-0 px-4 pb-4 pt-3 ${
            compact ? "flex justify-center" : "grid grid-cols-[1fr_auto_1fr] items-end gap-3"
          } ${floating("bottom")}`}
        >
          {!compact && <div />}
          <div className="flex min-w-0 flex-col items-center gap-2">
            <HuddleControls stage overlay={fullscreen} onOpenSettings={onOpenSettings} />
          </div>
          {!compact && (
            <div className="flex items-center justify-end gap-1">{viewButtons("top")}</div>
          )}
        </div>
      </section>
    </ReportDrawn.Provider>
  );
}

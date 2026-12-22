import { useContext, useEffect, useRef, useState } from "react";
import { isRoom, pageLink } from "@ownbase/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { callKeyCombo } from "@ownbase/client-core/callKeys";
import {
  canChooseSpeaker,
  captureFailure,
  type MediaDeviceOption,
  type ScreenShareQuality,
} from "@ownbase/client-core";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { useCallPreferences, type CallDevices } from "../lib/callPreferences.js";
import { chooseDevices, useMediaDevices } from "../lib/mediaDevices.js";
import { FRAME_RATES, RESOLUTIONS } from "../lib/screenShareQuality.js";
import { Icon } from "./Icon.js";
import { Menu, type MenuItem } from "./Menu.js";
import { Swap } from "./Motion.js";
import { ReactionBar } from "./CallReactions.js";
import { ScreenShareDialog } from "./ScreenShareDialog.js";
import { Tooltip } from "./Tooltip.js";
import { shortcutLabel } from "../lib/shortcuts.js";
import { writeClipboard } from "../lib/useCopy.js";
import { AskToJoin } from "./AskToJoin.js";
import { useShareableServer } from "./ShareableServer.js";
import { ToastContext } from "./Toast.js";
import { NotesConsent, useCallNotes } from "./CallNotes.js";

/** Where the controls show alone, as in a test, a copied link goes unannounced. */
const quiet = () => () => {};

/**
 * Whether the desktop app's screen picker is open. The controls out of full
 * screen show it, in the bar or the call. In full screen they leave it to
 * open the picker, since a dialog does not show over full screen, and show it
 * once full screen has ended.
 */
const picker = createStore(() => ({ open: false }));

/** The system's default and then each device, the chosen one ticked. */
function deviceItems(
  kind: string,
  section: string,
  options: MediaDeviceOption[],
  chosen: string | undefined,
  systemDefault: string,
  onChoose: (id: string | undefined) => void,
): MenuItem[] {
  return [
    {
      id: `${kind}-default`,
      label: systemDefault ? `System default (${systemDefault})` : "System default",
      section,
      checked: !chosen,
      onSelect: () => onChoose(undefined),
    },
    ...options.map((option) => ({
      id: `${kind}-${option.id}`,
      label: option.label,
      checked: option.id === chosen,
      onSelect: () => onChoose(option.id),
    })),
  ];
}

/**
 * The small arrow beside the microphone and camera: which device the call
 * uses, changed without leaving it, and the way to the rest of Voice & video.
 */
function DeviceMenu({
  label,
  items,
  disabled,
  inCall,
}: {
  label: string;
  items: MenuItem[];
  disabled?: boolean;
  /** Along the call's bottom, rather than in the bar. */
  inCall?: boolean;
}) {
  return (
    <Menu
      label={label}
      items={items}
      disabled={disabled}
      tooltip={label}
      align="start"
      width={320}
      // On a phone, a sheet with rows a finger can hit, as the message menu.
      sheet
      triggerContent={
        <>
          <Icon name="chevronUp" size={14} />
          <span className="sr-only">{label}</span>
        </>
      }
      triggerClassName={
        inCall
          ? "-ml-1 flex h-11 w-6 items-center justify-center rounded-lg text-ink/65 transition-colors hover:bg-ink/10 hover:text-ink disabled:opacity-40"
          : "-ml-1.5 flex h-10 w-6 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
      }
    />
  );
}

/**
 * Microphone, camera, screen and Leave. The huddle bar shows them, and so does
 * the call, along its bottom, as Discord does: squarer, lit from within, and
 * in full screen without the device menus.
 *
 * A toggle names what it controls, and aria-pressed, not the name, says whether
 * it is on: a screen reader hears the same button before and after a press.
 */
export function HuddleControls({
  stage = false,
  overlay = false,
  onOpenSettings,
}: {
  /** In the call, rather than in the bar. */
  stage?: boolean;
  /** Over the call in full screen, where a menu or a dialog would open out of sight. */
  overlay?: boolean;
  /** Opens Voice & video settings, from the device menus. */
  onOpenSettings: () => void;
}) {
  const client = useClient();
  const platform = usePlatform();
  const huddle = useWorkspace((s) => s.huddle);
  // A dropped connection to the workspace does not end the call (see
  // WorkspaceClient.holdHuddle); this says what is going on meanwhile.
  const away = useWorkspace((s) => s.status === "reconnecting" || s.status === "connecting");
  const calls = useCallPreferences();
  const devices = useMediaDevices();
  const selfId = useWorkspace((s) => s.self?.id);
  const [reacting, setReacting] = useState(false);
  const [asking, setAsking] = useState(false);
  const room = useWorkspace((s) => isRoom(s.channels[s.huddle?.channelId ?? ""]?.type));
  const notesOffered = useWorkspace((s) => !!s.ai?.notes);
  const notes = useCallNotes();
  // Whoever started the notes stops them; anyone, once they have left (K30b).
  const canStopNotes = useWorkspace(
    (s) =>
      !!notes &&
      (notes.startedBy === s.self?.id ||
        !(s.huddles[notes.channelId] ?? []).includes(notes.startedBy)),
  );
  const shareable = useShareableServer();
  const toast = useContext(ToastContext) ?? quiet;
  const [busy, setBusy] = useState<"screen" | "camera" | "microphone" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const choosingScreen = useStore(picker, (s) => s.open);
  const reactButton = useRef<HTMLButtonElement>(null);
  const savedQuality = calls.screenShare.quality;
  // The picker goes with the huddle, and does not open again with the next
  // one. Moving between the bar and the call keeps it open.
  useEffect(
    () => () => {
      if (!client.store.getState().huddle) picker.setState({ open: false });
    },
    [client],
  );
  if (!huddle) return null;

  /**
   * A closed picker says nothing. A blocked permission, a missing device or a
   * page that cannot ask says what to do about it (CALL-01).
   */
  const guarded = async (which: "screen" | "camera" | "microphone", run: () => Promise<void>) => {
    setBusy(which);
    setFailure(null);
    try {
      await run();
    } catch (err) {
      setFailure(captureFailure(which, err));
    } finally {
      setBusy(null);
    }
  };

  // In ink, so the same buttons read on Onyx's black and on White's grey.
  const inCall = stage || overlay;
  const off = inCall
    ? "bg-ink/[0.09] text-ink hover:bg-ink/[0.16]"
    : "border-edge text-ink-dim hover:border-ink-faint hover:text-ink";
  const toggleCls = (on: boolean, onCls: string) =>
    `flex shrink-0 items-center justify-center transition-colors disabled:opacity-50 ${
      inCall ? "size-11 rounded-xl" : "size-10 rounded-full border"
    } ${on ? onCls : off}`;
  const lit = inCall
    ? "bg-ink text-ground hover:bg-ink/85"
    : "border-transparent bg-ink text-ground";

  // A phone's browser has media devices but no way to share a screen.
  const canShare =
    huddle.sharingScreen ||
    !!platform.screenShare ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getDisplayMedia === "function";
  const shareScreen = () => {
    // A browser shows its own picker, and stopping needs none.
    if (huddle.sharingScreen || !platform.screenShare) {
      void guarded("screen", () =>
        huddle.sharingScreen
          ? client.calls.toggleScreenShare()
          : client.calls.toggleScreenShare(savedQuality),
      );
      return;
    }
    setFailure(null);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    picker.setState({ open: true });
  };

  const choose = (kind: "microphone" | "camera", patch: CallDevices) =>
    void guarded(kind, async () => {
      await chooseDevices(client, calls.devices, patch, calls.setDevices);
    });
  const settings: MenuItem = {
    id: "settings",
    label: "Voice & video settings",
    icon: "settings",
    section: true,
    onSelect: onOpenSettings,
  };
  const pickerDisabled = busy !== null || !calls.loaded || calls.saving;
  const keyOf = (combo: string) => shortcutLabel(callKeyCombo(combo));
  const deafened = !!huddle.deafened;
  const holdingTalk = !!huddle.holdingTalk;
  const handRaised = !!selfId && !!huddle.hands?.includes(selfId);
  // The bar keeps to one row on a laptop, so what is used less goes in a menu.
  // Full screen opens no menu, as with the devices.
  const moreItems: MenuItem[] = overlay
    ? []
    : [
        ...(inCall
          ? []
          : [
              {
                id: "hand",
                label: handRaised ? "Lower your hand" : "Raise your hand",
                icon: "hand" as const,
                onSelect: () => client.calls.toggleHand(),
              },
            ]),
        // A direct call already rang everyone in it (K18).
        ...(room
          ? [
              {
                id: "ask",
                label: "Ask someone to join",
                icon: "userPlus" as const,
                onSelect: () => setAsking(true),
              },
            ]
          : []),
        ...(notes
          ? canStopNotes
            ? [
                {
                  id: "notes",
                  label: "Stop notes",
                  icon: "sparkles" as const,
                  onSelect: () => client.calls.setNotes(false),
                },
              ]
            : []
          : notesOffered
            ? [
                {
                  id: "notes",
                  label: "Take notes",
                  icon: "sparkles" as const,
                  hint: "Asks everyone first",
                  onSelect: () => client.calls.setNotes(true),
                },
              ]
            : []),
        // Opens the conversation and offers its call, as Copy link opens the conversation (K03).
        {
          id: "copy-call-link",
          label: "Copy link to call",
          icon: "link",
          onSelect: () =>
            void writeClipboard(
              pageLink(shareable.serverUrl, {
                kind: "conversation",
                channelId: huddle.channelId,
                call: true,
              }),
            ).then((ok) =>
              toast(
                ok
                  ? { message: "Link copied.", kind: "success" }
                  : { message: "Could not copy the link." },
              ),
            ),
        },
      ];
  // Full screen shows only what is inside the stage, and menus open on the
  // page beneath it, so devices are changed from the bar.
  const micMenu = !overlay && (
    <DeviceMenu
      label="Microphone and speaker"
      disabled={pickerDisabled}
      inCall={inCall}
      items={[
        ...deviceItems(
          "mic",
          "Microphone",
          devices.microphones,
          calls.devices.microphoneId,
          devices.defaultMicrophone,
          (microphoneId) => choose("microphone", { microphoneId }),
        ),
        ...(canChooseSpeaker()
          ? deviceItems(
              "speaker",
              "Speaker",
              devices.speakers,
              calls.devices.speakerId,
              devices.defaultSpeaker,
              (speakerId) => void calls.setDevices({ speakerId }),
            )
          : []),
        settings,
      ]}
    />
  );
  const cameraMenu = !overlay && (
    <DeviceMenu
      label="Camera options"
      disabled={pickerDisabled}
      inCall={inCall}
      items={[
        ...deviceItems(
          "camera",
          "Camera",
          devices.cameras,
          calls.devices.cameraId,
          "",
          (cameraId) => choose("camera", { cameraId }),
        ),
        settings,
      ]}
    />
  );

  // Discord's stream quality: sharper or smoother while the share goes, kept
  // for the next share on this device too.
  const shown = huddle.screenQuality ?? savedQuality;
  const changeQuality = (patch: Partial<ScreenShareQuality>) => {
    const next = { ...shown, ...patch };
    void guarded("screen", async () => {
      if (await client.calls.setScreenShareQuality(next)) calls.setScreenShare({ quality: next });
      else if (client.store.getState().huddle?.sharingScreen)
        setFailure("Could not change the share's quality. Your screen is still shared as before.");
    });
  };
  const shareMenu = !overlay && huddle.sharingScreen && (
    <DeviceMenu
      label="Screen share options"
      disabled={busy !== null}
      inCall={inCall}
      items={[
        ...RESOLUTIONS.map((height, i) => ({
          id: `share-${height}`,
          label: `${height}p`,
          hint: height === 1080 ? "Sharper" : "Uses less data",
          ...(i === 0 ? { section: "Resolution" } : {}),
          checked: shown.height === height,
          onSelect: () => changeQuality({ height }),
        })),
        ...FRAME_RATES.map((frameRate, i) => ({
          id: `share-${frameRate}fps`,
          label: `${frameRate} fps`,
          hint: frameRate === 15 ? "Best for text" : frameRate === 60 ? "Video, games" : undefined,
          ...(i === 0 ? { section: "Frame rate" } : {}),
          checked: shown.frameRate === frameRate,
          onSelect: () => changeQuality({ frameRate }),
        })),
        {
          id: "share-stop",
          label: "Stop sharing",
          icon: "screen",
          section: true,
          onSelect: () => void guarded("screen", () => client.calls.toggleScreenShare()),
        },
      ]}
    />
  );

  return (
    <>
      <div
        role="group"
        aria-label="Huddle controls"
        // As wide as the room it has, and no wider: on a phone the buttons wrap
        // onto a second row rather than running off the screen.
        className={`flex max-w-full shrink-0 flex-wrap items-center gap-2 ${
          overlay
            ? "justify-center rounded-2xl bg-black/50 p-1.5 backdrop-blur"
            : stage
              ? "justify-center"
              : "ml-auto justify-end"
        }`}
      >
        <Tooltip label={huddle.micMuted ? "Unmute" : "Mute"} keys={keyOf(calls.keys.mute)}>
          <button
            aria-label="Mute microphone"
            aria-pressed={huddle.micMuted}
            onClick={() => client.calls.toggleMic()}
            className={toggleCls(
              huddle.micMuted,
              inCall ? "bg-alert/20 text-alert hover:bg-alert/30" : "border-alert text-alert",
            )}
          >
            <Swap on={huddle.micMuted}>
              <Icon name={huddle.micMuted ? "micOff" : "mic"} />
            </Swap>
          </button>
        </Tooltip>
        {micMenu}
        <Tooltip
          label={deafened ? "Undeafen" : "Deafen: hear nobody and mute your microphone"}
          keys={keyOf(calls.keys.deafen)}
        >
          <button
            aria-label="Deafen"
            aria-pressed={deafened}
            onClick={() => client.calls.toggleDeafen()}
            className={toggleCls(
              deafened,
              inCall ? "bg-alert/20 text-alert hover:bg-alert/30" : "border-alert text-alert",
            )}
          >
            <Swap on={deafened}>
              <Icon name={deafened ? "headphonesOff" : "headphones"} />
            </Swap>
          </button>
        </Tooltip>
        {huddle.pushToTalk && (
          <Tooltip label={`Hold this button, or ${keyOf(calls.keys.talk)}, to talk`}>
            <button
              type="button"
              aria-label="Hold to talk"
              aria-pressed={holdingTalk}
              // Held, not clicked: down starts talking and up stops it, and a
              // long press on a touchscreen opens no menu.
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture?.(event.pointerId);
                client.calls.pressTalk();
              }}
              onPointerUp={() => client.calls.releaseTalk()}
              onPointerCancel={() => client.calls.releaseTalk()}
              onLostPointerCapture={() => client.calls.releaseTalk()}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (event.key !== " " && event.key !== "Enter") return;
                event.preventDefault();
                if (!event.repeat) client.calls.pressTalk();
              }}
              onKeyUp={(event) => {
                if (event.key === " " || event.key === "Enter") client.calls.releaseTalk();
              }}
              onBlur={() => client.calls.releaseTalk()}
              className={`flex shrink-0 touch-none select-none items-center gap-1.5 px-3 text-sm font-medium transition-colors ${
                inCall ? "h-11 rounded-xl" : "h-10 rounded-full border"
              } ${holdingTalk ? (inCall ? "bg-online text-ground" : "border-transparent bg-online text-ground") : off}`}
            >
              <Icon name="mic" size={16} />
              {holdingTalk ? "Talking" : "Hold to talk"}
            </button>
          </Tooltip>
        )}
        <Tooltip label={huddle.cameraOn ? "Turn your camera off" : "Turn your camera on"}>
          <button
            aria-label="Camera"
            aria-pressed={huddle.cameraOn}
            onClick={() => void guarded("camera", () => client.calls.toggleCamera())}
            disabled={busy !== null}
            className={toggleCls(huddle.cameraOn, lit)}
          >
            <Icon name="camera" />
          </button>
        </Tooltip>
        {cameraMenu}
        {/* A phone's browser cannot share a screen; a button that only says so is left out. */}
        {canShare && (
          <Tooltip label={huddle.sharingScreen ? "Stop sharing" : "Share your screen"}>
            <button
              aria-label="Share screen"
              aria-pressed={huddle.sharingScreen}
              onClick={shareScreen}
              disabled={busy !== null}
              className={toggleCls(huddle.sharingScreen, lit)}
            >
              <Icon name="screen" />
            </button>
          </Tooltip>
        )}
        {shareMenu}
        <Tooltip label={reacting ? "Hide reactions" : "Send a reaction"}>
          <button
            ref={reactButton}
            type="button"
            aria-label="Reactions"
            aria-expanded={reacting}
            onClick={() => setReacting((on) => !on)}
            className={toggleCls(reacting, lit)}
          >
            <Icon name="smile" />
          </button>
        </Tooltip>
        {inCall && (
          <Tooltip label={handRaised ? "Lower your hand" : "Raise your hand"}>
            <button
              type="button"
              aria-label="Raise hand"
              aria-pressed={handRaised}
              onClick={() => client.calls.toggleHand()}
              className={toggleCls(handRaised, lit)}
            >
              <Icon name="hand" />
            </button>
          </Tooltip>
        )}
        {moreItems.length > 0 && (
          <Menu
            label="More call options"
            items={moreItems}
            tooltip="More call options"
            triggerLabel="More call options"
            sheet
            triggerContent={<Icon name="dots" />}
            triggerClassName={`${toggleCls(false, "")} aria-expanded:bg-ink/[0.06]`}
          />
        )}
        {/* Leave keeps its word: an arrow out of a door reads as signing out just as easily. */}
        <button
          onClick={() => client.calls.leaveHuddle()}
          className={
            inCall
              ? "ml-1 flex h-11 items-center gap-2 rounded-xl bg-alert px-4 text-sm font-semibold text-ground transition-colors hover:bg-alert/85"
              : "flex h-10 items-center gap-2 rounded-full border border-alert/40 px-4 text-sm font-semibold text-alert transition-colors hover:bg-alert hover:text-ground"
          }
        >
          <Icon name="leave" size={16} />
          Leave
        </button>
      </div>
      {reacting && (
        <ReactionBar
          inCall={inCall}
          overlay={overlay}
          onClose={() => {
            setReacting(false);
            reactButton.current?.focus();
          }}
        />
      )}
      {away && (
        <p
          role="status"
          className={`flex basis-full items-center gap-2 text-xs ${
            inCall
              ? "justify-center rounded-lg bg-black/60 px-3 py-2 text-white"
              : "justify-end text-ink-dim"
          }`}
        >
          The connection to the workspace dropped. You stay in the call while OwnBase reconnects.
        </p>
      )}
      <NotesConsent inCall={inCall} />
      {huddle.talkingWhileMuted && huddle.micMuted && !huddle.micLost && (
        <p
          role="status"
          className={`flex basis-full items-center gap-3 text-xs ${
            inCall
              ? "justify-center rounded-lg bg-black/60 px-3 py-2 text-white"
              : "justify-end text-ink-dim"
          }`}
        >
          <span>You're muted, so nobody hears you.</span>
          <button
            type="button"
            onClick={() => client.calls.toggleMic()}
            className="shrink-0 rounded-lg border border-current px-2 py-1 font-medium"
          >
            Unmute
            <span className="ml-1.5 opacity-70">{keyOf(calls.keys.mute)}</span>
          </button>
        </p>
      )}
      {huddle.micLost && (
        <p
          role="alert"
          className={`flex basis-full items-center gap-3 text-xs ${
            inCall
              ? "justify-center rounded-lg bg-black/60 px-3 py-2 text-white"
              : "justify-end text-alert"
          }`}
        >
          <span>
            Your microphone stopped, so nobody can hear you. Connect a microphone and the call
            starts using it.
          </span>
          <button
            type="button"
            onClick={() => client.calls.retryMicrophone()}
            className="shrink-0 rounded-lg border border-current px-2 py-1 font-medium"
          >
            Try again
          </button>
        </p>
      )}
      {asking && !overlay && (
        <AskToJoin channelId={huddle.channelId} onClose={() => setAsking(false)} />
      )}
      {choosingScreen && !overlay && (
        <ScreenShareDialog onClose={() => picker.setState({ open: false })} />
      )}
      {failure && (
        <p
          role="alert"
          className={`flex basis-full items-start gap-2 text-xs ${
            inCall
              ? "justify-center rounded-lg bg-black/60 px-3 py-2 text-white"
              : "justify-end text-alert"
          }`}
        >
          <span>{failure}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setFailure(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <Icon name="close" size={12} />
          </button>
        </p>
      )}
    </>
  );
}

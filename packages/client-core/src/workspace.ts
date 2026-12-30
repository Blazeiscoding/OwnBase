import { createBatchingStore, type BatchingStore } from "./batchingStore.js";
import {
  PROTOCOL_VERSION,
  endpoints,
  SOCKET_CLOSE,
  SOCKET_REFUSALS,
  type Channel,
  type ChannelPrefs,
  type EphemeralEvent,
  type EventEnvelope,
  type ID,
  type Message,
  type ReadySnapshot,
  type ForwardReference,
  type GifChoice,
  type ReplyReference,
  type CreateChannelBody,
  type ReportReason,
  type SearchSort,
  type ServerToClient,
  type UpdateChannelBody,
  type UpdateMeBody,
  type ThreadFollow,
  type User,
} from "@ownbase/protocol";
import { Api, ApiError } from "./api.js";
import { AccountActions } from "./account.js";
import { AdminActions } from "./admin.js";
import { AppActions } from "./apps.js";
import { Calls } from "./calls.js";
import { Commands } from "./commands.js";
import { Lists } from "./lists.js";
import { directoryEvents, joined } from "./directoryEvents.js";
import {
  handlerFor,
  handlerTable,
  type AllDurableHandlers,
  type AllEphemeralHandlers,
  type DurableHandler,
  type EphemeralHandler,
  type EphemeralHandlers,
} from "./eventHandlers.js";
import { MessageActions } from "./messageActions.js";
import { messageEvents } from "./messageEvents.js";
import { Modals } from "./modals.js";
import { LOCAL_WORK, LocalLedger, type LocalWorkHost } from "./localWork.js";
import { FileCache, picturePreviewKey, previewImageKey } from "./fileCache.js";
import { HistoryLoader } from "./historyLoader.js";
import { AvatarCache } from "./avatars.js";
import { ClientEmitter, type ClientEvents, type ClientListener } from "./events.js";
import { isSignedOut } from "./selectors.js";
import { initialState, type WorkspaceState } from "./workspaceState.js";
import { WorkspaceSettings } from "./workspaceSettings.js";
import {
  forgetAllUnlisted,
  isMessageEvent,
  reduceMessages,
  unhandled,
  windowTimeline,
  type MessageCache,
  type MessageEvent,
  type OwnedRecords,
} from "./messageCache.js";
import { answerOf, doneOf, failureOf } from "./answers.js";
import { OptimisticWrites } from "./optimisticWrites.js";
import type { EarlyUploads } from "./earlyUploads.js";
import { Preferences } from "./preferences.js";
import { ReadMarks } from "./readMarks.js";
import { Sender, type SendAnswer } from "./sender.js";
import type { PollDraft } from "./polls.js";

/**
 * Someone typing is shown for this long after they last said so, and says so
 * again sooner while they type, so the dots do not blink out between keys.
 */
const TYPING_SHOWN_FOR_MS = 5000;
const TYPING_SAY_EVERY_MS = 3000;
/** The longest a reconnect replay holds the store's listeners back. */
const REPLAY_HOLD_MS = 1000;
/**
 * How long to go on trying every second or so once the server says to come
 * back, before the waits grow: long enough for it to update and start again.
 */
const COME_BACK_MS = 120_000;
/** With no word from the server for this long, it is asked for one. */
const QUIET_FOR_MS = 45_000;
/** How long the server has to answer before its connection is taken for dead. */
const ANSWER_MS = 10_000;
/**
 * How long one try at connecting may take before a new one replaces it: after
 * a lost signal, a hung try can go on for a minute. A wait between tries that
 * has grown past this allows a try as long, for slow lines. The first
 * snapshot, which comes before any answer, has as long too.
 */
const TRY_MS = 20_000;
/**
 * How long a socket the page opened before this client ran has to open, or to
 * answer when it is open already. It may have been lost meanwhile without a
 * word, so its replacement, up to a second later, is made within ten.
 */
const EARLY_MS = 8_000;
/** Someone looking at the app replaces a try older than this. */
const STALE_TRY_MS = 5_000;
/** News younger than this is good enough for someone looking, and one look is often two events. */
const FRESH_MS = 1000;
/** Coming back to the app: its tab is shown, or its window is chosen. */
const LOOKS = ["visibilitychange", "focus"];
/** The shortest wait before connecting again. */
const RECONNECT_FLOOR_MS = 250;

/**
 * How long to wait before connecting again: anywhere from a moment to the
 * backoff `cap`. Every client behind one address loses its server at the same
 * moment when it restarts, and without this they would all come back in the
 * same instant, then again, on the same steps of the backoff.
 */
export function reconnectWait(cap: number, random: () => number = Math.random): number {
  return RECONNECT_FLOOR_MS + Math.floor(random() * Math.max(cap - RECONNECT_FLOOR_MS, 0));
}

/**
 * A live connection to one workspace server: typed REST + resilient WebSocket
 * + a store holding the local replica the UI renders from.
 */
export class WorkspaceClient {
  /**
   * Holds its listeners while a reconnect replays what was missed, so a
   * replay of up to 2000 events reaches the UI as one change, not 2000.
   */
  readonly store: BatchingStore<WorkspaceState>;
  /**
   * The server's REST API, for this client's own use and for tests that stand
   * in for the server. Everything else asks the client, so the store hears.
   */
  readonly api: Api;
  readonly files: FileCache;
  /** Profile pictures, fetched with this session and kept as object URLs (E9). */
  readonly avatars: AvatarCache;
  /** Custom emoji pictures, by emoji id, which names one picture for good (J12). */
  readonly emojiPictures: AvatarCache;
  readonly account: AccountActions;
  readonly admin: AdminActions;
  readonly apps: AppActions;
  readonly lists: Lists;
  readonly commands: Commands;
  readonly modals: Modals;
  readonly calls: Calls;
  readonly settings: WorkspaceSettings;
  readonly preferences: Preferences;
  readonly messages: MessageActions;
  readonly readMarks: ReadMarks;
  private readonly sender: Sender;
  readonly history: HistoryLoader;
  /** Uploads begun as their files were attached; made with the first one, by `earlyUploadsOf`. */
  earlyUploads: EarlyUploads | null = null;
  /** The sends waiting to hear whether this device keeps their words (GL-02). */
  readonly kept = new LocalLedger();
  private ws: WebSocket | null = null;
  private reconnectDelay = 1000;
  /** Until when a server that said to come back is tried without longer waits. */
  private expectedBackUntil = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  /** When this connection was last tried, opened or heard from. */
  private newsAt = 0;
  /** Gives this connection up unless it opens, or the server speaks, first. */
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private typingSweep: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  /**
   * The next connection asks for a whole snapshot rather than what it missed,
   * because applying what was missed failed once and would fail again.
   */
  private wantsSnapshot = false;
  private readonly events = new ClientEmitter();

  /** Listens for one kind of news from this workspace; the function returned stops listening. */
  on<K extends keyof ClientEvents>(event: K, listener: ClientListener<K>): () => void {
    return this.events.on(event, listener);
  }

  /**
   * The server's seq when this connection opened. Everything at or below it
   * already happened; everything above it is arriving as it is sent.
   */
  private connectedAtSeq = 0;
  /** The event log `lastSeq` counts in, as the server last named it. */
  private logId: string | undefined;
  private acknowledgedMessages = new Set<ID>();
  /** Pins, saves, votes, reactions, snoozes, notification choices and thread follows not yet answered. */
  private writes = new OptimisticWrites();
  /** What each kind of durable event changes, from the modules that own it. */
  private readonly durable: ReadonlyMap<string, DurableHandler>;
  /** What each kind of ephemeral event changes, from the modules that own it. */
  private readonly ephemeral: ReadonlyMap<string, EphemeralHandler>;

  constructor(
    public readonly baseUrl: string,
    private token: string,
  ) {
    this.api = new Api(baseUrl, token);
    this.files = new FileCache(this.api, undefined, (fileId) => this.fileOwner(fileId));
    this.avatars = new AvatarCache((id, version) =>
      this.api.callBytes(endpoints.avatar, { params: { id }, query: { v: version } }),
    );
    this.emojiPictures = new AvatarCache((id) =>
      this.api.callBytes(endpoints.customEmojiPicture, { params: { id } }),
    );
    this.store = createBatchingStore<WorkspaceState>(() => ({ ...initialState }));
    this.account = new AccountActions(this.api);
    this.admin = new AdminActions(this.api, (users) =>
      users.forEach((user) => this.keepUser(user)),
    );
    this.apps = new AppActions(this.api, () => void this.commands.loadCommands());
    this.lists = new Lists(this.api, this.store);
    this.commands = new Commands(this.api, this.store, () => this.stopped);
    this.modals = new Modals(this.api, this.store);
    this.settings = new WorkspaceSettings(this.api, this.store, () => this.stopped);
    this.preferences = new Preferences(this.api, this.store, this.writes, () => this.stopped);
    this.messages = new MessageActions(this.api, this.store, this.writes);
    this.readMarks = new ReadMarks(this.api, this.store, this.writes, () => this.stopped);
    this.history = new HistoryLoader(this.api, this.store, this.writes, () => this.stopped);
    this.sender = new Sender(
      this.api,
      this.store,
      this.kept,
      this.commands,
      () => this.earlyUploads,
      (message) => this.settleSent(message),
      () => this.stopped,
    );
    this.calls = new Calls(this.api, this.store, (msg) => this.sendSocket(msg));
    this.durable = handlerTable({
      ...messageEvents({
        arrived: (s, patch, message) => this.arrived(s, patch, message),
        events: this.events,
        connectedAtSeq: () => this.connectedAtSeq,
        messageActions: this.messages,
        writes: this.writes,
        files: this.files,
        history: this.history,
      }),
      ...directoryEvents(this.writes),
    } satisfies AllDurableHandlers);
    this.ephemeral = handlerTable({
      ...this.settings.ephemeral,
      ...this.preferences.ephemeral,
      ...this.readMarks.ephemeral,
      ...this.messages.ephemeral,
      ...this.calls.ephemeral,
      ...this.commands.ephemeral,
      ...this.modals.ephemeral,
      ...this.ownEphemeral(),
    } satisfies AllEphemeralHandlers);
    // A session that has ended keeps nothing it downloaded (F07).
    this.store.subscribe((now, before) => {
      if (now.status !== before.status && isSignedOut(now.status)) this.files.invalidateAll();
    });
  }

  get state(): WorkspaceState {
    return this.store.getState();
  }

  /**
   * The loaded message a file is attached to, asked when the file is first
   * fetched, so the cache can let it go with that message or conversation
   * after the history listing it is gone (F07).
   */
  private fileOwner(fileId: ID): { channelId: ID; messageId: ID; threadRootId: ID | null } | null {
    for (const m of Object.values(this.state.messages)) {
      if (
        m.files.some((f) => f.id === fileId || picturePreviewKey(f.id) === fileId) ||
        m.previews.some((p) => previewImageKey(p.id) === fileId)
      )
        return { channelId: m.channelId, messageId: m.id, threadRootId: m.threadRootId };
    }
    return null;
  }

  /** Where the next connection picks up: after what was heard, or afresh. */
  private resumeSeq(): number | null {
    return this.wantsSnapshot || this.state.lastSeq === 0 ? null : this.state.lastSeq;
  }

  /**
   * Connects, on `early` when given: a socket to this server already opening
   * or open, on which nothing has been said.
   */
  connect(early?: WebSocket | null): void {
    if (this.ws) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.stopped = false;
    this.openSocket(this.resumeSeq(), early);
    this.typingSweep ??= setInterval(() => {
      this.sweepTyping();
      // Quiet may mean that nobody spoke, or a connection lost without a word.
      if (Date.now() - this.newsAt > QUIET_FOR_MS) this.askForAnswer();
    }, 2000);
    this.readMarks.start();
    if (typeof window !== "undefined" && !this.listeningOnline) {
      window.addEventListener("online", this.onNetworkBack);
      for (const look of LOOKS) window.addEventListener(look, this.onLook);
      this.listeningOnline = true;
    }
  }

  private listeningOnline = false;
  /**
   * The device's network is back. A socket that never noticed it was gone
   * sends what was lost on the way now; one waiting out its backoff, up to
   * half a minute, tries at once.
   */
  private onNetworkBack = (): void => {
    if (this.stopped) return;
    if (this.state.status === "online") {
      this.sender.retryLostSends();
      return;
    }
    if (this.reconnectTimer) this.tryNow();
  };

  /**
   * Someone looks at the app again. A connection lost without a word is found
   * out by asking the server for an answer; one waiting to be made, or whose
   * try hangs, is tried now.
   */
  private onLook = (): void => {
    const age = Date.now() - this.newsAt;
    if (globalThis.document?.hidden || age < FRESH_MS) return;
    if (this.ws?.readyState === WebSocket.CONNECTING && age > STALE_TRY_MS) this.giveUp();
    if (this.reconnectTimer) this.tryNow();
    else this.askForAnswer();
  };

  private tryNow(): void {
    this.reconnectDelay = 1000;
    this.connect();
  }

  /** Anything the server says is an answer. A try still opening has its own deadline. */
  private askForAnswer(): void {
    if (!this.ws || this.deadline) return;
    this.sendSocket({ type: "ping" });
    this.giveUpAfter(this.state.status === "online" ? ANSWER_MS : TRY_MS);
  }

  private giveUpAfter(ms: number): void {
    this.dropDeadline();
    this.deadline = setTimeout(() => this.giveUp(), ms);
  }

  private dropDeadline(): void {
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  /** Goes on without this connection: a dead one can take minutes to close by itself. */
  private giveUp(): void {
    const { ws } = this;
    if (!ws) return;
    this.lostSocket(1006);
    ws.close();
  }

  destroy(): void {
    this.stopped = true;
    this.avatars.clear();
    this.emojiPictures.clear();
    // Writes still out answer to nobody now; none may correct the server,
    // and none waiting behind them may go (REV-11).
    this.writes.close();
    this.history.stop();
    this.readMarks.clearReadRequests();
    this.readMarks.stop();
    // Release the microphone before the socket goes, so no call is left open.
    this.calls.leaveHuddle();
    clearTimeout(this.reconnectTimer);
    this.dropDeadline();
    this.sender.stopWaiting();
    if (this.listeningOnline) {
      window.removeEventListener("online", this.onNetworkBack);
      for (const look of LOOKS) window.removeEventListener(look, this.onLook);
    }
    this.listeningOnline = false;
    clearInterval(this.typingSweep);
    this.typingSweep = undefined;
    this.ws?.close();
    this.ws = null;
    this.store.endBatch();
    for (const p of this.state.pending) {
      for (const a of p.attachments) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    }
    this.files.dispose();
    this.sender.dropFiles();
    this.store.setState((s) => ({
      status: "closed",
      threadPages: Object.fromEntries(
        Object.entries(s.threadPages).map(([id, page]) => [id, { ...page, loading: false }]),
      ),
      timelineStatus: Object.fromEntries(
        Object.entries(s.timelineStatus).map(([id, status]) => [id, { ...status, loading: null }]),
      ),
    }));
  }

  private openSocket(lastSeq: number | null, early?: WebSocket | null): void {
    const ws = early ?? new WebSocket(this.baseUrl.replace(/^http/, "ws") + "/ws");
    this.ws = ws;
    this.newsAt = Date.now();
    this.giveUpAfter(early ? EARLY_MS : Math.max(TRY_MS, this.reconnectDelay));
    // A replay the last socket left unfinished holds no listeners on this one.
    this.store.endBatch();

    const hello = () =>
      this.sendSocket({
        type: "hello",
        token: this.token,
        lastSeq,
        protocolVersion: PROTOCOL_VERSION,
      });
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.heard();
      hello();
    };

    ws.onmessage = (e) => {
      if (this.ws !== ws || this.stopped) return;
      this.heard();
      let msg: ServerToClient;
      try {
        msg = JSON.parse(String(e.data)) as ServerToClient;
      } catch {
        ws.close(SOCKET_CLOSE.invalidMessage, "invalid server message");
        return;
      }
      try {
        this.handleServerMessage(msg);
      } catch (error) {
        this.recoverFrom(ws, msg, error);
      }
    };

    ws.onclose = (event) => {
      if (this.ws === ws) this.lostSocket(event.code);
    };

    ws.onerror = () => ws.close();
    // Open before it was handed over, which is no news that it still works.
    if (ws.readyState === WebSocket.OPEN) hello();
  }

  /** This connection is gone, closed with `code`; another follows unless the server refused. */
  private lostSocket(code: number): void {
    this.ws = null;
    this.dropDeadline();
    // A replay cut short ends here: what it applied is told now.
    this.store.endBatch();
    this.history.dropEarly();
    if (code === SOCKET_CLOSE.comeBack) {
      this.reconnectDelay = 1000;
      this.expectedBackUntil = Date.now() + COME_BACK_MS;
    }
    const refusal = SOCKET_REFUSALS.find((r) => SOCKET_CLOSE[r] === code);
    if (refusal) this.store.setState({ status: refusal });
    // A refusal lasts until somebody does something, so reconnecting would be
    // a loop that never ends and never says why.
    if (this.stopped || SOCKET_REFUSALS.some((r) => r === this.state.status)) {
      this.calls.leaveHuddle();
      return;
    }
    // A call goes on through a dropped connection: its sound and video do
    // not pass through this socket, and the server keeps this device's
    // place a while. `resumeHuddle` takes it back once the socket returns.
    this.calls.holdHuddle();
    this.store.setState({ status: "reconnecting" });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (Date.now() > this.expectedBackUntil)
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
      this.openSocket(this.resumeSeq());
    }, reconnectWait(this.reconnectDelay));
  }

  /** The connection works. */
  private heard(): void {
    this.newsAt = Date.now();
    this.dropDeadline();
  }

  /**
   * Applying a server message failed here: a fault in this client, not in the
   * message. Asking for what was missed would replay the same event and fail
   * again, so an event that failed is dropped with whatever it half changed:
   * the connection starts over from a whole snapshot. Anything else is only
   * reported; the connection goes on.
   */
  private recoverFrom(ws: WebSocket, msg: ServerToClient, error: unknown): void {
    console.error("Could not apply the server's %s message.", msg.type, error);
    this.store.endBatch();
    if (msg.type !== "event") return;
    this.wantsSnapshot = true;
    ws.close(1000, "resync");
  }

  private handleServerMessage(msg: ServerToClient): void {
    switch (msg.type) {
      case "ready":
        // What was missed follows this snapshot, one event a frame, until
        // `synced`. Listeners hear the snapshot and the replay once, then;
        // or after a second, if the replay is that slow, so what the user
        // does meanwhile (a send, a draft) still shows. The rest of a replay
        // that long is told event by event, as before.
        this.store.beginBatch(REPLAY_HOLD_MS);
        this.wantsSnapshot = false;
        this.applyReady(msg);
        this.afterReady(msg);
        if (this.state.status === "online") this.sender.retryLostSends();
        break;
      case "synced":
        this.store.setState((s) => ({ lastSeq: Math.max(s.lastSeq, msg.seq), status: "online" }));
        this.store.endBatch();
        this.readMarks.flushReads();
        this.sender.retryLostSends();
        break;
      case "event":
        this.applyEvent(msg.envelope);
        break;
      case "ephemeral":
        this.applyEphemeral(msg.event);
        break;
      case "error":
        this.store.endBatch();
        if (msg.code === "protocol_mismatch")
          this.store.setState({
            status: "protocol_mismatch",
            serverProtocolVersion: msg.protocolVersion ?? 0,
          });
        else this.store.setState({ status: msg.code });
        break;
      case "pong":
        break;
      default:
        unhandled(msg);
    }
  }

  private applyReady(snap: ReadySnapshot): void {
    // A replaced server must not inherit this connection's private drafts or
    // outbox, even if a copied session token happens to work there. Keep the
    // old identity intact so unmount can flush its work before signing in again.
    if (
      this.state.self &&
      (this.state.self.id !== snap.self.id ||
        (this.state.workspaceId && snap.workspaceId && this.state.workspaceId !== snap.workspaceId))
    ) {
      this.destroy();
      this.store.setState({ status: "auth_failed" });
      return;
    }
    this.reconnectDelay = 1000;
    // Anything the server had already recorded when we connected is history,
    // however soon after it reaches us.
    this.connectedAtSeq = snap.seq;
    const visible = new Set(snap.channels.map((c) => c.id));
    for (const id of Object.keys(this.state.channels)) {
      if (!visible.has(id)) this.removeChannel(id);
    }
    const otherLog = this.logId !== undefined && snap.logId !== this.logId;
    this.logId = snap.logId;
    const reset = snap.replayFrom === null || this.state.lastSeq > snap.seq || otherLog;
    if (reset) this.resetHistory();
    const users: Record<ID, User> = {};
    for (const u of snap.users) users[u.id] = u;
    const channels: Record<ID, Channel> = {};
    for (const c of snap.channels) channels[c.id] = c;
    const memberships: Record<ID, number> = {};
    const prefs: Record<ID, ChannelPrefs> = {};
    const repliesRead: Record<ID, number> = {};
    for (const m of snap.memberships) {
      memberships[m.channelId] = this.readMarks.readyCursor(m, snap);
      repliesRead[m.channelId] = m.repliesReadSeq;
      prefs[m.channelId] = m.prefs;
    }
    const saved: Record<ID, true> = {};
    for (const id of snap.savedMessageIds) saved[id] = true;
    const threadFollows: Record<ID, ThreadFollow> = {};
    for (const follow of snap.threadFollows) threadFollows[follow.rootId] = follow;
    const leftWhileAway = Object.keys(this.state.prefs).filter((id) => !(id in prefs));

    this.store.setState((prev) => ({
      status: "connecting",
      // Each module reads its own part, as its events change it later.
      ...this.settings.fromSnapshot(snap),
      ...this.preferences.fromSnapshot(snap),
      ...this.calls.fromSnapshot(snap),
      workspaceId: snap.workspaceId,
      clockSkewMs: snap.serverTime - Date.now(),
      reminders: Object.fromEntries(
        snap.reminders.map((reminder) => [reminder.messageId, reminder]),
      ),
      // But for those this device is reading, which the server may not have yet.
      channelRemovals: Object.fromEntries(
        snap.channelRemovals
          .filter((removal) => !this.readMarks.isReading(removal.id))
          .map((removal) => [removal.id, removal]),
      ),
      // Whatever changed while this client was away was not heard.
      reactionActivity: {
        seenAt: snap.reactionsSeenAt,
        unseen: snap.unseenReactions,
        revision: prev.reactionActivity.revision + 1,
      },
      pollChoices: snap.pollChoices,
      // What the server now says stands, but for votes still on their way.
      pollPicks: Object.fromEntries(
        Object.entries(prev.pollPicks).filter(([messageId]) =>
          this.writes.isPending({ kind: "poll", messageId }),
        ),
      ),
      gifs: snap.gifs,
      timeout: snap.timeout ?? null,
      // Whatever was said while this client was away was not heard.
      scheduledChanges: prev.scheduledChanges + 1,
      self: snap.self,
      users,
      channels,
      memberships,
      repliesRead,
      prefs,
      channelLastSeq: snap.channelLastSeq,
      presence: snap.presence,
      threadFollows,
      mentionCounts: snap.mentionCounts,
      saved,
      friends: snap.friends,
      blocked: snap.blocked,
      keywords: snap.keywords,
      gettingStartedDone: snap.gettingStartedDone,
      openReports: snap.openReports ?? null,
      memberNotice: snap.memberNotice ?? null,
      serverNotices: snap.notices ?? [],
      lastSeq: reset || prev.lastSeq === 0 ? snap.seq : (snap.replayFrom ?? prev.lastSeq),
      typing: {},
    }));
    // The snapshot is the server's word; writes still out go on top of it.
    for (const channelId of leftWhileAway) this.writes.forget({ kind: "prefs", channelId });
    for (const [channelId, channelPrefs] of Object.entries(prefs))
      this.writes.heard({ kind: "prefs", channelId }, channelPrefs);
    this.writes.heard({ kind: "sectionOrder" }, snap.sidebarSections);
    this.writes.reshow();
    this.history.reloadAfterReady(channels);
    this.calls.resumeHuddle(snap);
  }

  private resetHistory(): void {
    this.history.reset();
    this.readMarks.clearReadRequests();
    this.acknowledgedMessages.clear();
    this.store.setState({
      messages: {},
      messageSeqs: {},
      timelines: {},
      threads: {},
      threadPages: {},
      timelineStatus: {},
      typing: {},
      ephemerals: {},
      ephemeralsDropped: {},
      modal: null,
      modalsBelow: [],
    });
  }

  private removeChannel(channelId: ID): void {
    this.history.forgetTimeline(channelId);
    this.readMarks.forgetChannel(channelId);
    this.calls.leaveIfIn(channelId);
    const state = this.state;
    const inChannel = Object.values(state.messages).filter((m) => m.channelId === channelId);
    const roots = new Set(state.timelines[channelId]?.ids ?? []);
    for (const [id, page] of Object.entries(state.threadPages))
      if (page.channelId === channelId) roots.add(id);
    for (const m of inChannel) if (m.threadRootId) roots.add(m.threadRootId);
    // A choice for a channel this account can no longer see has nowhere to go.
    this.writes.forget({ kind: "prefs", channelId });
    this.history.forgetThreads(roots);
    for (const m of inChannel) for (const f of m.files) this.files.invalidate(f.id);
    // And those it fetched earlier, from history that has since been let go (F07).
    this.files.invalidateChannel(channelId);
    const without = <T>(values: Record<ID, T>) =>
      Object.fromEntries(Object.entries(values).filter(([id]) => id !== channelId));
    const notRoot = <T>(values: Record<ID, T>) =>
      Object.fromEntries(Object.entries(values).filter(([id]) => !roots.has(id)));
    this.store.setState(
      forgetAllUnlisted({
        messages: state.messages,
        messageSeqs: state.messageSeqs,
        timelines: without(state.timelines),
        threads: notRoot(state.threads),
        threadPages: notRoot(state.threadPages),
      }),
    );
    this.store.setState((s) => ({
      timelineStatus: without(s.timelineStatus),
      channels: without(s.channels),
      memberships: without(s.memberships),
      repliesRead: without(s.repliesRead),
      prefs: without(s.prefs),
      prefsWrites: without(s.prefsWrites),
      channelLastSeq: without(s.channelLastSeq),
      typing: without(s.typing),
      huddles: without(s.huddles),
      rings: without(s.rings),
      ephemerals: without(s.ephemerals),
      ephemeralsDropped: without(s.ephemeralsDropped),
      saved: notRoot(s.saved),
      modal: null,
      modalsBelow: [],
    }));
  }

  /** What a message arriving changes besides the messages held: badges, typing, the outbox. */
  private arrived(s: WorkspaceState, patch: Partial<WorkspaceState>, message: Message): void {
    // A reply belongs to its thread; only what the channel shows moves its badge.
    if (!message.threadRootId || message.broadcast)
      patch.channelLastSeq = {
        ...s.channelLastSeq,
        [message.channelId]: Math.max(s.channelLastSeq[message.channelId] ?? 0, message.seq),
      };
    const settled = s.pending.find((p) => p.userId === message.userId && p.nonce === message.nonce);
    if (settled) {
      for (const a of settled.attachments) {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      }
      this.sender.forgetFiles(settled);
      patch.pending = s.pending.filter((p) => p.nonce !== message.nonce);
    }
    const typing = s.typing[message.channelId];
    if (typing?.[message.userId]) {
      const { [message.userId]: _gone, ...rest } = typing;
      patch.typing = { ...s.typing, [message.channelId]: rest };
    }
  }

  /**
   * The server's answer to a send, which can arrive before its event. The
   * message takes its pending copy's place at once; its event, when it
   * comes, changes nothing more.
   */
  private settleSent(message: Message): void {
    const s = this.state;
    if (!s.channels[message.channelId]) return;
    if (!s.pending.some((p) => p.userId === message.userId && p.nonce === message.nonce)) return;
    if (message.seq > s.lastSeq) this.acknowledgedMessages.add(message.id);
    const envelope = { seq: message.seq, event: { type: "message.created" as const, message } };
    const patch: Partial<WorkspaceState> = liveMessages(
      s,
      envelope,
      false,
      this.store.heldRecords(),
    );
    this.arrived(s, patch, message);
    this.history.holdForLoads(envelope);
    this.store.setState(patch);
    this.writes.reshow();
  }

  private applyEvent(envelope: EventEnvelope): void {
    const { event, seq } = envelope;
    const s = this.state;
    if (seq <= s.lastSeq && s.lastSeq !== 0) return;
    const patch: Partial<WorkspaceState> = { lastSeq: seq };
    if (event.type === "message.created" && this.acknowledgedMessages.delete(event.message.id)) {
      this.store.setState(patch);
      return;
    }
    // The snapshot already says how channels, members and people are now.
    const inSnapshot = seq <= this.connectedAtSeq;
    const changed = (channelId: ID) => {
      patch.changedContent = { ...s.changedContent, [channelId]: seq };
    };
    /** The server's word on writes of this device's, told once the event is applied. */
    const heard: (() => void)[] = [];
    handlerFor(this.durable, event)(event, s, patch, seq, {
      inSnapshot,
      changed,
      heard: (tell) => heard.push(tell),
    });
    if (isMessageEvent(event)) {
      const message = { ...envelope, event };
      Object.assign(
        patch,
        liveMessages({ ...s, ...patch }, message, true, this.store.heldRecords()),
      );
      this.history.holdForLoads(message);
    }
    this.store.setState(patch);
    for (const tell of heard) tell();
  }

  private applyEphemeral(event: EphemeralEvent): void {
    const patch = handlerFor(this.ephemeral, event)(event, this.store.getState());
    if (patch) this.store.setState(patch);
  }

  /**
   * The ephemeral events that change what this client keeps itself: who
   * the account is close to, what it can see, its reminders, reactions and
   * typing, rather than one module's part.
   */
  private ownEphemeral(): EphemeralHandlers<
    | "friends"
    | "blocks"
    | "keywords"
    | "gettingStarted"
    | "reports"
    | "workspace.gifs"
    | "timeout"
    | "channel.access"
    | "presence"
    | "mentions"
    | "reminder"
    | "reminder.removed"
    | "channel.removal"
    | "reactions.changed"
    | "reactions.seen"
    | "scheduled"
    | "typing"
  > {
    const set = (patch: Partial<WorkspaceState>) => this.store.setState(patch);
    return {
      friends: (event) => ({ friends: event.friends }),
      blocks: (event) => ({ blocked: event.blocked }),
      keywords: (event) => ({ keywords: event.keywords }),
      gettingStarted: (event) => ({ gettingStartedDone: event.done }),
      reports: (event) => ({ openReports: event.open }),
      "workspace.gifs": (event) => {
        set({ gifs: event.gifs });
        // /gif is listed only while GIFs are on.
        void this.commands.loadCommands();
      },
      timeout: (event) => ({ timeout: event.timeout }),
      "channel.access": (event, s) => {
        if (!event.channel) {
          this.removeChannel(event.channelId);
          return;
        }
        const memberships = { ...s.memberships };
        const repliesRead = { ...s.repliesRead };
        const prefs = { ...s.prefs };
        const prefsWrites = { ...s.prefsWrites };
        if (event.membership) {
          memberships[event.channelId] = event.membership.lastReadSeq;
          repliesRead[event.channelId] = event.membership.repliesReadSeq;
          prefs[event.channelId] = event.membership.prefs;
        } else {
          delete memberships[event.channelId];
          delete repliesRead[event.channelId];
          delete prefs[event.channelId];
          delete prefsWrites[event.channelId];
          this.writes.forget({ kind: "prefs", channelId: event.channelId });
        }
        set({
          channels: { ...s.channels, [event.channelId]: event.channel },
          memberships,
          repliesRead,
          prefs,
          prefsWrites,
        });
        if (event.membership)
          this.writes.heard({ kind: "prefs", channelId: event.channelId }, event.membership.prefs);
      },
      presence: (event, s) => ({ presence: { ...s.presence, [event.userId]: event.presence } }),
      mentions: (event) => ({ mentionCounts: event.counts }),
      reminder: (event, s) => {
        const known = s.reminders[event.reminder.messageId];
        set({ reminders: { ...s.reminders, [event.reminder.messageId]: event.reminder } });
        // Told once as it comes due; the same reminder told again is not news.
        if (event.message && event.reminder.dueAt !== null && known?.dueAt !== event.reminder.dueAt)
          this.events.emit("reminderDue", event.reminder, event.message);
      },
      "reminder.removed": (event, s) => {
        if (!s.reminders[event.messageId]) return;
        const { [event.messageId]: _gone, ...reminders } = s.reminders;
        return { reminders };
      },
      "channel.removal": (event, s) => ({
        channelRemovals: { ...s.channelRemovals, [event.removal.id]: event.removal },
      }),
      "reactions.changed": (event, s) => ({
        reactionActivity: {
          ...s.reactionActivity,
          unseen: event.unseen,
          revision: s.reactionActivity.revision + 1,
        },
      }),
      "reactions.seen": (event) => this.reactionsSeen(event),
      scheduled: (_event, s) => ({ scheduledChanges: s.scheduledChanges + 1 }),
      typing: (event, s) => {
        if (event.userId === s.self?.id) return;
        return {
          typing: {
            ...s.typing,
            [event.channelId]: {
              ...s.typing[event.channelId],
              [event.userId]: Date.now() + TYPING_SHOWN_FOR_MS,
            },
          },
        };
      },
    };
  }

  private sweepTyping(): void {
    const s = this.store.getState();
    const now = Date.now();
    let changed = false;
    const typing: WorkspaceState["typing"] = {};
    for (const [chId, byUser] of Object.entries(s.typing)) {
      const kept = Object.fromEntries(Object.entries(byUser).filter(([, exp]) => exp > now));
      if (Object.keys(kept).length !== Object.keys(byUser).length) changed = true;
      if (Object.keys(kept).length > 0) typing[chId] = kept;
    }
    if (changed) this.store.setState({ typing });
  }

  /** Visible history is protected while inactive caches are evicted by recency. */
  focusConversation(channelId: ID | null): void {
    this.readMarks.focusConversation(channelId);
    this.history.focusConversation(channelId);
  }

  focusThread(rootId: ID | null): void {
    this.readMarks.focusThread(rootId);
    this.history.focusThread(rootId);
  }

  /**
   * Optimistic send: the message (and local image previews) appear instantly,
   * then attachments upload and the server event reconciles it by nonce.
   * A refused send took nothing; the caller keeps the draft.
   */
  send(
    channelId: ID,
    text: string,
    opts: {
      threadRootId?: ID;
      files?: File[];
      alsoSendToChannel?: boolean;
      /** The message this one answers in place; see `quoteOf`. */
      replyTo?: ReplyReference;
      /** The message this one passes on, words of its own or none; see `forwardOf`. */
      forward?: ForwardReference;
      /** Makes it a poll, `text` its question (E6); alone, without files or a forward. */
      poll?: PollDraft;
      /** A GIF under any words (K21); without files, a poll or a forward. */
      gif?: GifChoice;
    } = {},
  ): SendAnswer {
    return this.sender.send(channelId, text, opts);
  }

  retrySend(nonce: string): void {
    this.sender.retrySend(nonce);
  }

  get [LOCAL_WORK](): LocalWorkHost {
    return {
      outboxSnapshot: () => this.sender.outboxSnapshot(),
      restoreOutbox: (entries) => this.sender.restoreOutbox(entries),
      adoptRefusal: (nonce, reason) => this.sender.adoptRefusal(nonce, reason),
      hydrateDrafts: (drafts, stored) => this.hydrateDrafts(drafts, stored),
    };
  }

  discardSend(nonce: string): void {
    this.sender.discardSend(nonce);
  }

  /**
   * Marks the reactions to this account's messages seen up to `upTo`, or up
   * to now, on every device of theirs (K13). Resolves with why it could not.
   */
  async seeReactions(upTo?: number): Promise<ApiError | null> {
    try {
      this.reactionsSeen(
        await this.api.call(endpoints.seeReactions, { body: upTo === undefined ? {} : { upTo } }),
      );
      return null;
    } catch (error) {
      return failureOf(error);
    }
  }

  /** Takes what the server says about seen reactions; a mark never moves back. */
  reactionsSeen({ seenAt, unseen }: { seenAt: number; unseen: number }): void {
    this.store.setState((s) =>
      seenAt < s.reactionActivity.seenAt
        ? {}
        : { reactionActivity: { ...s.reactionActivity, seenAt, unseen } },
    );
  }

  private sendSocket(msg: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** `changedAt` is when the words were written: now, or earlier for a draft put back. */
  setDraft(key: string, text: string, changedAt = Date.now()): void {
    this.store.setState((s) => {
      const drafts = { ...s.drafts };
      const draftTimes = { ...s.draftTimes };
      if (text.trim()) {
        // The same words again change nothing, and say nothing new about when.
        if (drafts[key] === text) return s;
        drafts[key] = text;
        draftTimes[key] = changedAt;
      } else {
        delete drafts[key];
        delete draftTimes[key];
      }
      return { drafts, draftTimes };
    });
  }

  /**
   * Replaces the drafts with what is stored: at startup, with the times
   * stored beside them (`stored`), or as another window changed them. A draft
   * whose text is unchanged keeps its time; one restored takes its stored
   * time, if any; one another window changed is as new as hearing of it.
   */
  private hydrateDrafts(drafts: Record<string, string>, stored?: Record<string, number>): void {
    this.store.setState((s) => {
      const draftTimes: Record<string, number> = {};
      const now = Date.now();
      for (const [key, text] of Object.entries(drafts)) {
        const time = s.drafts[key] === text ? s.draftTimes[key] : stored ? stored[key] : now;
        if (time !== undefined) draftTimes[key] = time;
      }
      return { drafts, draftTimes };
    });
  }

  /** Whether this device has gone idle, as it last told the server (E9). */
  private idle = false;

  /**
   * Says this device has gone idle, nobody touching it for a while, or is in
   * use again (E9). Every device of an account idle makes it away. Said again
   * on each new connection, so a server that restarted still knows.
   */
  setIdle(idle: boolean): void {
    if (this.idle === idle) return;
    this.idle = idle;
    this.sendSocket({ type: "idle", idle });
  }

  /**
   * Blocks or unblocks someone for this account (E12); resolves with the
   * server's refusal, or null. The list is kept from the answer, before the
   * socket says it.
   */
  setBlocked(userId: ID, blocked: boolean): Promise<ApiError | null> {
    return doneOf(async () => {
      const result = blocked
        ? await this.api.call(endpoints.blockUser, { params: { id: userId } })
        : await this.api.call(endpoints.unblockUser, { params: { id: userId } });
      if (!this.stopped) this.store.setState({ blocked: result.blocked });
    });
  }

  /**
   * Replaces this account's keywords (K11); resolves with the server's
   * refusal, or null. The list is kept from the answer, tidied as the server
   * kept it, before the socket says it.
   */
  setKeywords(keywords: string[]): Promise<ApiError | null> {
    return doneOf(async () => {
      const result = await this.api.call(endpoints.setKeywords, { body: { keywords } });
      if (!this.stopped) this.store.setState({ keywords: result.keywords });
    });
  }

  /**
   * Whether this account is done with Getting started (K26), shown at once and
   * kept for every device. A refusal is only said: the next snapshot has the
   * server's word.
   */
  setGettingStartedDone(done: boolean): Promise<ApiError | null> {
    this.store.setState({ gettingStartedDone: done });
    return doneOf(() => this.api.call(endpoints.setGettingStarted, { body: { done } }));
  }

  private changeSelf(request: () => Promise<{ user: User }>): Promise<ApiError | null> {
    return doneOf(async () => this.keepUser((await request()).user));
  }

  /** Away by hand, until set back (E9). */
  setAway(away: boolean): Promise<ApiError | null> {
    return this.changeSelf(() => this.api.call(endpoints.updateMe, { body: { away } }));
  }

  /** A time zone for this account, such as one chosen in settings; null forgets it (E9). */
  setTimeZone(timeZone: string | null): Promise<ApiError | null> {
    return this.changeSelf(() => this.api.call(endpoints.updateMe, { body: { timeZone } }));
  }

  /** Keeps a new profile picture for this account, made small first (E9). */
  setAvatar(image: Blob): Promise<ApiError | null> {
    return this.changeSelf(() => this.api.call(endpoints.setAvatar, { body: image }));
  }

  removeAvatar(): Promise<ApiError | null> {
    return this.changeSelf(() => this.api.call(endpoints.removeAvatar));
  }

  /** An account as the server now has it, shown at once rather than when its event comes. */
  private keepUser(user: User): void {
    if (this.stopped) return;
    this.store.setState((s) => ({
      self: s.self?.id === user.id ? user : s.self,
      users: { ...s.users, [user.id]: user },
    }));
  }

  /**
   * What this device tells the server once it is in (E9):
   * that it is idle, if it is, and its time zone, for an account with none.
   */
  private afterReady(snap: ReadySnapshot): void {
    if (this.idle) this.sendSocket({ type: "idle", idle: true });
    void this.commands.loadCommands();
    if (snap.self.timeZone) return;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) void this.setTimeZone(zone);
  }

  /** Changes this account's name or status; resolves with the server's refusal, or null. */
  updateProfile(body: UpdateMeBody): Promise<ApiError | null> {
    return this.changeSelf(() => this.api.call(endpoints.updateMe, { body }));
  }

  /** This account's phone number, and whether its title comes from the identity provider (K27). */
  myProfile(): Promise<{ phone: string; titleFromProvider: boolean } | ApiError> {
    return answerOf(() => this.api.call(endpoints.myProfile));
  }

  /** Someone's phone number, "" for none (K27); a guest is refused. */
  async phoneOf(userId: ID): Promise<string | ApiError> {
    const answer = await answerOf(() => this.api.call(endpoints.phone, { params: { id: userId } }));
    return answer instanceof ApiError ? answer : answer.phone;
  }

  setFriendship(userId: ID, action: "request" | "accept" | "remove"): Promise<ApiError | null> {
    return doneOf(async () => {
      const { friends } = await this.api.updateFriend(userId, action);
      if (!this.stopped) this.store.setState({ friends });
    });
  }

  private signingOut = false;

  /**
   * Signs this session out. Doing so closes the connection, which reads as a
   * sign-in that ended, often before the answer arrives; `signedOutOnPurpose`
   * tells the two apart.
   */
  async signOut(): Promise<ApiError | null> {
    this.signingOut = true;
    const refused = await doneOf(() => this.api.call(endpoints.logout));
    if (refused) this.signingOut = false;
    return refused;
  }

  get signedOutOnPurpose(): boolean {
    return this.signingOut;
  }

  serverInfo() {
    return answerOf(() => this.api.call(endpoints.serverInfo));
  }

  private fileLimit: Promise<number | null> | null = null;

  /**
   * The largest file this workspace takes, asked once: null where the server
   * does not say, or could not be asked, which is asked again next time.
   */
  maxFileBytes(): Promise<number | null> {
    this.fileLimit ??= this.api.call(endpoints.myStorageUsage, {}, { signal: undefined }).then(
      (usage) => (Number.isFinite(usage.maxFileBytes) ? usage.maxFileBytes : null),
      () => {
        this.fileLimit = null;
        return null;
      },
    );
    return this.fileLimit;
  }

  search(
    q: string,
    limit?: number,
    opts?: { cursor?: string; channelId?: ID; sort?: SearchSort; signal?: AbortSignal },
  ) {
    return answerOf(() => this.api.search(q, limit, opts));
  }

  /** One message, for the card under a link to it; a 404 when it is gone or not readable. */
  getMessage(channelId: ID, messageId: ID, signal?: AbortSignal) {
    return answerOf(
      async () =>
        (
          await this.api.call(
            endpoints.getMessage,
            { params: { id: channelId, messageId } },
            { signal },
          )
        ).message,
    );
  }

  /** Refused as `message_changed` if the words are no longer `expectedText`. */
  editMessage(messageId: ID, text: string, expectedText: string) {
    return doneOf(() =>
      this.api.call(endpoints.editMessage, {
        params: { id: messageId },
        body: { text, expectedText },
      }),
    );
  }

  deleteMessage(messageId: ID) {
    return doneOf(() => this.api.call(endpoints.deleteMessage, { params: { id: messageId } }));
  }

  /** Presses a button an app put on a message. */
  runMessageAction(messageId: ID, actionId: string) {
    return answerOf(() =>
      this.api.call(endpoints.runMessageAction, { params: { id: messageId }, body: { actionId } }),
    );
  }

  /** Reports a message to the workspace's admins (E12), with why and anything to add. */
  reportMessage(messageId: ID, reason: ReportReason, note?: string) {
    return doneOf(() => this.api.reportMessage(messageId, reason, note));
  }

  /** An address that downloads the file once, within a minute, by a browser's navigation. */
  downloadUrl(fileId: ID) {
    return answerOf(() => this.api.downloadUrl(fileId));
  }

  /** An address that plays a video in place; see `Api.mediaUrl`. */
  mediaUrl(fileId: ID) {
    return answerOf(() => this.api.mediaUrl(fileId));
  }

  /** A file's first `bytes` bytes, for showing the start of a text file; throws as a fetch does. */
  fileStart(fileId: ID, bytes: number, signal?: AbortSignal) {
    return this.api.fileStart(fileId, bytes, signal);
  }

  reminders(signal?: AbortSignal) {
    return answerOf(
      async () => (await this.api.call(endpoints.listReminders, {}, { signal })).reminders,
    );
  }

  latestDirectMessages(signal?: AbortSignal) {
    return answerOf(() => this.api.call(endpoints.latestDirectMessages, {}, { signal }));
  }

  /** Every channel this account can see, with how many active people each room holds. */
  browseChannels(signal?: AbortSignal) {
    return answerOf(() => this.api.call(endpoints.listChannels, {}, { signal }));
  }

  updateChannel(channelId: ID, body: UpdateChannelBody) {
    return doneOf(() =>
      this.api.call(endpoints.updateChannel, { params: { id: channelId }, body }),
    );
  }

  joinChannel(channelId: ID) {
    return doneOf(() => this.api.call(endpoints.joinChannel, { params: { id: channelId } }));
  }

  leaveChannel(channelId: ID) {
    return doneOf(() => this.api.call(endpoints.leaveChannel, { params: { id: channelId } }));
  }

  channelMembers(channelId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.channelMembers, { params: { id: channelId } })).memberIds,
    );
  }

  addToChannel(channelId: ID, userId: ID) {
    return doneOf(() =>
      this.api.call(endpoints.inviteMember, { params: { id: channelId }, body: { userId } }),
    );
  }

  removeFromChannel(channelId: ID, userId: ID) {
    return doneOf(() =>
      this.api.call(endpoints.removeChannelMember, { params: { id: channelId, userId } }),
    );
  }

  setChannelManager(channelId: ID, userId: ID, manager: boolean) {
    return doneOf(() =>
      this.api.call(endpoints.setChannelManager, {
        params: { id: channelId, userId },
        body: { manager },
      }),
    );
  }

  private typingSaid = new Map<ID, number>();

  /** Says this person is typing here, at most once every `TYPING_SAY_EVERY_MS`. */
  sendTyping(channelId: ID): void {
    const now = Date.now();
    if (now - (this.typingSaid.get(channelId) ?? 0) < TYPING_SAY_EVERY_MS) return;
    this.typingSaid.set(channelId, now);
    this.sendSocket({ type: "typing", channelId });
  }

  openDm(userIds: ID[]): Promise<Channel | ApiError> {
    return this.createChannel({
      type: userIds.length === 1 ? "dm" : "group_dm",
      memberIds: userIds,
    });
  }

  /** Makes a conversation this account is in, shown at once rather than when its event comes. */
  createChannel(body: CreateChannelBody): Promise<Channel | ApiError> {
    return answerOf(async () => {
      const { channel } = await this.api.call(endpoints.createChannel, { body });
      if (this.stopped) return channel;
      this.store.setState((s) => ({
        channels: { ...s.channels, [channel.id]: channel },
        memberships: { ...s.memberships, [channel.id]: s.memberships[channel.id] ?? 0 },
        repliesRead:
          channel.id in s.memberships
            ? s.repliesRead
            : joined(s.repliesRead, channel.id, s.lastSeq),
      }));
      return channel;
    });
  }
}

/**
 * A message event as it happens, rather than replayed onto a page: a channel
 * at its newest end lets go of its oldest messages past the cap.
 */
function liveMessages(
  cache: MessageCache,
  envelope: EventEnvelope & { event: MessageEvent },
  inOrder: boolean,
  owned: OwnedRecords = new WeakSet(),
): MessageCache {
  const next = reduceMessages(cache, envelope, inOrder, owned);
  return envelope.event.type === "message.created"
    ? windowTimeline(next, envelope.event.message.channelId, "oldest", owned)
    : next;
}

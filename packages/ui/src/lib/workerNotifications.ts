/**
 * Notifications shown by a service worker, where the browser will not let a
 * page make one: Android's Chrome throws "Illegal constructor" from `new
 * Notification` and shows only what a service worker asks for. The worker,
 * apps/web/public/notification-worker.js, hands a click back to the page as a
 * message naming the notification, and the page does what it was given to.
 */
export const NOTIFICATION_WORKER = "/notification-worker.js";
/**
 * The message the worker sends a page when one of its notifications is
 * clicked.
 */
export const NOTIFICATION_CLICK = "ownbase:notification-click";
/**
 * The message the worker sends the page used last when a push the server
 * sent is clicked: the link of the message it was about, on this site.
 */
export const OPEN_LINK = "ownbase:open-link";

/** Hands `cb` each link the worker asks this page to open; returns a stop. */
export function onOpenLink(container: ServiceWorkerContainer, cb: (link: string) => void) {
  const listener = (event: MessageEvent) => {
    const data = event.data as { type?: unknown; link?: unknown } | null;
    if (data?.type !== OPEN_LINK || typeof data.link !== "string") return;
    let url: URL;
    try {
      url = new URL(data.link);
    } catch {
      return;
    }
    if (url.origin === window.location.origin) cb(url.href);
  };
  container.addEventListener("message", listener);
  return () => container.removeEventListener("message", listener);
}

/**
 * A message a notification tells of, as much as it takes to know whether it
 * has been read: its conversation, its place there, and its thread.
 */
export interface NotificationAbout {
  channelId: string;
  seq: number;
  threadRootId: string | null;
  broadcast: boolean;
}

/** As the worker keeps it in a notification's data, checked, or [] when it is not that. */
function readAbout(data: unknown): NotificationAbout[] {
  const about = (data as { about?: unknown } | null)?.about;
  if (!Array.isArray(about)) return [];
  const read = about.filter(
    (one): one is NotificationAbout =>
      typeof one?.channelId === "string" &&
      Number.isSafeInteger(one.seq) &&
      (one.threadRootId === null || typeof one.threadRootId === "string") &&
      typeof one.broadcast === "boolean",
  );
  return read.length === about.length ? read : [];
}

/** What a notification is shown with: newer with the same tag sounds again, unless silent. */
export function notificationOptions(
  body: string,
  options: { tag?: string; silent?: boolean; about?: readonly NotificationAbout[] } = {},
): NotificationOptions & { renotify?: boolean } {
  return {
    body,
    tag: options.tag,
    silent: options.silent,
    // Both together are refused; a tag is needed for either.
    ...(options.tag && !options.silent ? { renotify: true } : {}),
  };
}

/** The most kept, oldest let go first: one per conversation is far fewer. */
const KEPT_SHOWN = 200;

/**
 * Notifications this window showed itself, by tag, with what each is about,
 * so one whose messages were read can be closed. A newer one with a tag
 * takes the place of the one before, as the system does.
 */
export class ShownNotifications<N extends { close(): void; onclose: unknown }> {
  private readonly byTag = new Map<string, { note: N; about: readonly NotificationAbout[] }>();

  /**
   * Closes the one shown with `tag`, before a newer one takes its place:
   * shown afresh rather than as a replacement, it comes up on screen again
   * even when silent, which a replacement does only when it sounds.
   */
  closeTag(tag: string | undefined): void {
    const entry = tag === undefined ? undefined : this.byTag.get(tag);
    if (!entry) return;
    this.byTag.delete(tag!);
    entry.note.close();
  }

  add(note: N, options?: { tag?: string; about?: readonly NotificationAbout[] }): void {
    const tag = options?.tag;
    if (!tag) return;
    this.byTag.delete(tag);
    this.byTag.set(tag, { note, about: options.about ?? [] });
    if (this.byTag.size > KEPT_SHOWN) this.byTag.delete(this.byTag.keys().next().value!);
    (note as { onclose: unknown }).onclose = () => {
      if (this.byTag.get(tag)?.note === note) this.byTag.delete(tag);
    };
  }

  close(isRead: (about: NotificationAbout) => boolean): void {
    for (const [tag, { note, about }] of this.byTag) {
      if (about.length === 0 || !about.every(isRead)) continue;
      this.byTag.delete(tag);
      note.close();
    }
  }
}

/**
 * Closes the service worker's notifications about messages now read, or
 * those with one tag: what it showed for a page that could not show its own,
 * and what the server pushed while no page was open.
 */
export async function closeWorkerNotifications(
  container: ServiceWorkerContainer,
  which: string | ((about: NotificationAbout) => boolean),
): Promise<void> {
  try {
    const registration = await container.getRegistration(NOTIFICATION_WORKER);
    if (!registration) return;
    if (typeof which === "string") return await closeTagged(registration, which);
    for (const note of await registration.getNotifications()) {
      const about = readAbout(note.data);
      if (about.length > 0 && about.every(which)) note.close();
    }
  } catch {
    // No worker, or a browser without getNotifications: nothing to close.
  }
}

/** Closes what the worker shows with `tag`; nothing where the browser cannot list them. */
async function closeTagged(registration: ServiceWorkerRegistration, tag: string): Promise<void> {
  try {
    for (const note of await registration.getNotifications({ tag })) note.close();
  } catch {
    // Too old to list them: the newer one replaces it all the same.
  }
}

/** Clicks a page still answers, oldest dropped first. */
const KEPT_CLICKS = 50;

export interface WorkerNotifications {
  /** Shows a notification through the worker, registering it on first use. */
  show: (
    title: string,
    body: string,
    onClick?: () => void,
    options?: { tag?: string; silent?: boolean; about?: readonly NotificationAbout[] },
  ) => Promise<void>;
}

export function workerNotifications(container: ServiceWorkerContainer): WorkerNotifications {
  const clicks = new Map<string, () => void>();
  let registration: Promise<ServiceWorkerRegistration> | null = null;
  const registered = () => {
    if (!registration) {
      container.addEventListener("message", (event: MessageEvent) => {
        const data = event.data as { type?: unknown; click?: unknown } | null;
        if (data?.type !== NOTIFICATION_CLICK || typeof data.click !== "string") return;
        const click = clicks.get(data.click);
        clicks.delete(data.click);
        click?.();
      });
      registration = container.register(NOTIFICATION_WORKER).then(() => container.ready);
      // Refused once (a page served over plain HTTP, say), asked again next time.
      registration.catch(() => {
        registration = null;
      });
    }
    return registration;
  };
  return {
    show: async (title, body, onClick, options) => {
      // Every page of this site hears every click, so each names its own.
      const click = crypto.randomUUID();
      if (onClick) {
        clicks.set(click, onClick);
        if (clicks.size > KEPT_CLICKS) clicks.delete(clicks.keys().next().value!);
      }
      try {
        const registration = await registered();
        // Shown afresh rather than replaced, it comes up again even when silent.
        if (options?.tag) await closeTagged(registration, options.tag);
        await registration.showNotification(title, {
          ...notificationOptions(body, options),
          data: { click, ...(options?.about?.length ? { about: options.about } : {}) },
        });
      } catch {
        clicks.delete(click);
      }
    },
  };
}

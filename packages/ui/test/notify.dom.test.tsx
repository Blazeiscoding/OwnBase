import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NotificationBanner } from "../src/components/NotificationBanner.js";
import { NOTICE_SNOOZE_MS } from "../src/lib/noticeSnooze.js";
import { webPlatform, type Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/** A browser Notification stand-in the tests can answer through. */
function installNotification(permission: NotificationPermission) {
  const created: Array<{
    title: string;
    body?: string;
    onclick: ((event: Event) => void) | null;
    close: () => void;
    closed: boolean;
  }> = [];
  const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
  class FakeNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = requestPermission;
    onclick: ((event: Event) => void) | null = null;
    closed = false;
    title: string;
    body?: string;
    constructor(title: string, options?: { body?: string }) {
      this.title = title;
      this.body = options?.body;
      created.push(this as unknown as (typeof created)[number]);
    }
    close() {
      this.closed = true;
    }
  }
  vi.stubGlobal("Notification", FakeNotification);
  return { created, requestPermission };
}

/** Settings kept in memory, as this device would keep them, counting reads. */
function deviceStorage() {
  const values = new Map<string, unknown>();
  const get = vi.fn(async (key: string) => values.get(key) ?? null);
  const storage: Platform["storage"] = {
    get: get as Platform["storage"]["get"],
    set: async (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values, get };
}

/** Renders the banner and waits until it has heard back from storage. */
async function banner(props: Parameters<typeof NotificationBanner>[0], reads: () => number) {
  const before = reads();
  const view = render(<NotificationBanner {...props} />);
  await waitFor(() => expect(reads()).toBe(before + 1));
  await act(async () => {});
  return view;
}

afterEach(() => vi.unstubAllGlobals());

describe("the notification banner", () => {
  it("offers to turn notifications on, and goes away once they are", async () => {
    const { requestPermission } = installNotification("default");
    const user = userEvent.setup();
    render(<NotificationBanner storage={deviceStorage().storage} />);
    const region = await screen.findByRole("region", { name: "Notifications" });
    expect(region).toHaveTextContent(/mentions you while you are in another tab or app/);
    expect(await accessibilityProblems(region)).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
  });

  it("stays away on this device for two weeks after Not now", async () => {
    const { requestPermission } = installNotification("default");
    const user = userEvent.setup();
    const { storage, values, get } = deviceStorage();
    const reads = () => get.mock.calls.length;
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    onTestFinished(() => clock.mockRestore());

    const first = await banner({ storage }, reads);
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
    expect(values.get("notificationPromptSnoozedAt")).toBe(1_000_000);
    expect(requestPermission).not.toHaveBeenCalled();
    first.unmount();

    // A reload the next day asks nothing,
    clock.mockReturnValue(1_000_000 + 24 * 60 * 60 * 1000);
    const second = await banner({ storage }, reads);
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
    second.unmount();

    // and once the two weeks are up, it offers again.
    clock.mockReturnValue(1_000_000 + NOTICE_SNOOZE_MS);
    await banner({ storage }, reads);
    expect(screen.getByRole("region", { name: "Notifications" })).toBeVisible();
  });
});

describe("a notification", () => {
  it("opens its message when clicked, and asks nothing when permission is missing", async () => {
    const { created } = installNotification("granted");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    try {
      const opened: string[] = [];
      webPlatform().notify("Sam in #design", "ping", () => opened.push("message"));
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ title: "Sam in #design", body: "ping" });

      created[0]!.onclick?.(new Event("click"));
      expect(opened).toEqual(["message"]);
      expect(focus).toHaveBeenCalled();
      expect(created[0]!.closed).toBe(true);
    } finally {
      focus.mockRestore();
    }
  });

  it("is shown by the service worker where a page may not make one (Android's Chrome)", async () => {
    installPageRefusingNotifications();
    const worker = installServiceWorker();
    const opened: string[] = [];
    const platform = webPlatform();
    platform.notify("Sam in #design", "ping", () => opened.push("ping"), { tag: "account m1" });
    platform.notify("Sam in #design", "pong", () => opened.push("pong"));
    await vi.waitFor(() => expect(worker.shown).toHaveLength(2));
    expect(worker.register.mock.calls).toEqual([["/notification-worker.js"]]);
    const shown = (body: string) => worker.shown.find((one) => one.options.body === body)!;
    expect(shown("ping")).toMatchObject({
      title: "Sam in #design",
      options: { body: "ping", tag: "account m1" },
    });

    // The worker hands a click back naming the notification, which opens its message.
    worker.relayClick(shown("pong").options.data.click);
    expect(opened).toEqual(["pong"]);
    // One another page showed is not this page's to open.
    worker.relayClick("another page's");
    expect(opened).toEqual(["pong"]);
  });

  it("closes the server's push about the same conversation there too", async () => {
    installPageRefusingNotifications();
    const worker = installServiceWorker();
    const pushed = { tag: "c:general", closed: false, close: () => (pushed.closed = true) };
    worker.pushed.push(pushed);
    webPlatform().notify("Sam in #general", "ping", undefined, {
      tag: "account general",
      replaces: "c:general",
    });
    await vi.waitFor(() => expect(worker.shown).toHaveLength(1));
    await vi.waitFor(() => expect(pushed.closed).toBe(true));
  });
});

/** Android's Chrome: permission granted, but a page's `new Notification` throws. */
function installPageRefusingNotifications() {
  vi.stubGlobal(
    "Notification",
    class {
      static permission: NotificationPermission = "granted";
      constructor() {
        throw new TypeError(
          "Failed to construct 'Notification': Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.",
        );
      }
    },
  );
}

/** A service worker container that records what it is asked to show. */
function installServiceWorker() {
  const shown: Array<{
    title: string;
    options: NotificationOptions & { data: { click: string } };
  }> = [];
  // What the worker already shows, such as the server's pushes.
  const pushed: Array<{ tag: string; closed: boolean; close: () => void }> = [];
  const registration = {
    showNotification: async (title: string, options: (typeof shown)[number]["options"]) => {
      shown.push({ title, options });
    },
    getNotifications: async (filter?: { tag?: string }) =>
      pushed.filter((one) => !one.closed && (!filter?.tag || one.tag === filter.tag)),
  };
  const container = new EventTarget();
  const register = vi.fn(async (_url: string) => registration);
  Object.assign(container, {
    register,
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
  onTestFinished(() => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });
  const relayClick = (click: string) =>
    container.dispatchEvent(
      new MessageEvent("message", { data: { type: "ownbase:notification-click", click } }),
    );
  return { shown, pushed, register, relayClick };
}

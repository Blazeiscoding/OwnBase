import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { PushSettings } from "../src/components/PushSettings.js";
import {
  keepPushCurrent,
  pushBlock,
  PUSH_BLOCK_TEXT,
  PUSH_DISMISSED_TEXT,
  pushKeyBytes,
  subscribeFailureText,
  type PushEnvironment,
} from "../src/lib/webPush.js";
import type { Platform } from "../src/platform.js";
import { render } from "./render.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/** "Notify me when OwnBase is closed" (G09): one browser, one account. */
const sam: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};
const ACCOUNT = "http://127.0.0.1:9 U_SAM";
/** A made-up server key: 65 bytes, as a P-256 point is. */
const SERVER_KEY = Buffer.alloc(65, 7).toString("base64url");

const env = (over: Partial<PushEnvironment> = {}): PushEnvironment => ({
  isSecureContext: true,
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150.0",
  maxTouchPoints: 0,
  standalone: false,
  hasPush: true,
  permission: "default",
  ...over,
});

describe("whether a browser can be pushed to", () => {
  it("says why not, in the order someone can do something about it", () => {
    expect(pushBlock(env())).toBeNull();
    expect(pushBlock(env({ isSecureContext: false }))).toBe("insecure");
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1";
    expect(pushBlock(env({ userAgent: iphone, hasPush: false }))).toBe("home-screen");
    expect(pushBlock(env({ userAgent: iphone, standalone: true }))).toBeNull();
    // iPadOS says it is a Mac, with a touch screen.
    const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1";
    expect(pushBlock(env({ userAgent: ipad, maxTouchPoints: 5 }))).toBe("home-screen");
    expect(pushBlock(env({ userAgent: ipad }))).toBeNull();
    expect(pushBlock(env({ hasPush: false }))).toBe("unsupported");
    expect(pushBlock(env({ permission: "denied" }))).toBe("denied");
  });
});

describe("why a browser would not subscribe", () => {
  const failure = (name: string) =>
    subscribeFailureText(new DOMException("from the browser", name));

  it("names the likely cause and what to do, and says try again only where it may help", () => {
    expect(failure("NotAllowedError")).toBe(
      "This browser blocked notifications from OwnBase. Allow them in its site settings, then try again.",
    );
    // Chrome and Brave say this when their push service is off or cannot be reached.
    expect(failure("AbortError")).toBe(
      "This browser's push service is off or out of reach. In Brave, turn on Google push messaging in Privacy settings.",
    );
    expect(failure("SecurityError")).toBe(
      "This window cannot get notifications. In a private window, open OwnBase in a normal one instead.",
    );
    expect(failure("NotSupportedError")).toBe(PUSH_BLOCK_TEXT.unsupported);
    const again = "This browser could not subscribe to notifications. Please try again.";
    expect(subscribeFailureText(new TypeError("Failed to fetch"))).toBe(again);
    expect(failure("InvalidStateError")).toBe(again);
    expect(subscribeFailureText(null)).toBe(again);
    for (const name of ["NotAllowedError", "AbortError", "SecurityError", "NotSupportedError"])
      expect(failure(name)).not.toMatch(/please try again/i);
  });
});

/** A browser's push machinery, as far as the switch uses it. */
function fakeBrowser(permission: NotificationPermission = "default") {
  const subscription = {
    endpoint: "https://push.example.com/send/abc",
    options: { applicationServerKey: null as ArrayBuffer | null },
    toJSON: () => ({
      endpoint: "https://push.example.com/send/abc",
      keys: { p256dh: "p256dh-from-the-browser", auth: "auth-from-the-browser" },
    }),
    unsubscribe: vi.fn(async () => true),
  };
  let current: typeof subscription | null = null;
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async (options: { applicationServerKey: Uint8Array }) => {
      subscription.options.applicationServerKey = options.applicationServerKey
        .buffer as ArrayBuffer;
      current = subscription;
      return subscription;
    }),
  };
  const registration = { pushManager };
  const container = {
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
    getRegistration: vi.fn(async () => registration),
  };
  const notification = {
    permission,
    requestPermission: vi.fn(async (): Promise<NotificationPermission> => {
      notification.permission = "granted";
      return "granted";
    }),
  };
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", notification);
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  return { subscription, pushManager, notification, forget: () => (current = null) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

function setUp(saved: Record<string, unknown> = {}) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
  const stored: Record<string, unknown> = { ...saved };
  const platform: Platform = {
    kind: "web",
    storage: {
      get: async <T,>(key: string) => (stored[key] ?? null) as T | null,
      set: async (key: string, value: unknown) => {
        stored[key] = value;
      },
    },
    notify: () => {},
  };
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <PushSettings />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { client, platform, stored };
}

describe("the switch", () => {
  it("asks, subscribes and tells the server; then stops both", async () => {
    const browser = fakeBrowser();
    const { client, stored } = setUp();
    const pushKey = spyOnEndpoint(client.api, endpoints.pushKey).mockResolvedValue({
      publicKey: SERVER_KEY,
    });
    const add = spyOnEndpoint(client.api, endpoints.addPushSubscription).mockResolvedValue({
      ok: true,
    });
    const remove = spyOnEndpoint(client.api, endpoints.removePushSubscription).mockResolvedValue({
      ok: true,
    });
    const user = userEvent.setup();

    const toggle = screen.getByRole("switch", { name: "Notify me when OwnBase is closed" });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(await accessibilityProblems(document.body)).toEqual([]);

    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(browser.notification.requestPermission).toHaveBeenCalled();
    expect(pushKey).toHaveBeenCalled();
    expect(browser.pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: pushKeyBytes(SERVER_KEY),
    });
    // Until the choice of what notifications show is read, they show nothing.
    expect(add).toHaveBeenCalledWith({
      body: {
        endpoint: "https://push.example.com/send/abc",
        keys: { p256dh: "p256dh-from-the-browser", auth: "auth-from-the-browser" },
        preview: expect.stringMatching(/^(full|none)$/),
      },
    });
    expect(stored["push-accounts"]).toEqual({ [ACCOUNT]: "on" });

    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(remove).toHaveBeenCalled();
    expect(browser.subscription.unsubscribe).toHaveBeenCalled();
    expect(stored["push-accounts"]).toEqual({ [ACCOUNT]: "off" });
  });

  it("stays off, and says what to do, when the browser refuses", async () => {
    fakeBrowser("denied");
    setUp();
    const toggle = screen.getByRole("switch", { name: "Notify me when OwnBase is closed" });
    await waitFor(() => expect(toggle).toBeEnabled());
    // How to allow them is said once, under "On this device" just above.
    expect(
      screen.getByText("Works once this browser allows notifications from OwnBase."),
    ).toBeVisible();
  });
});

describe("turning it on when the browser will not", () => {
  async function turnOn() {
    const toggle = screen.getByRole("switch", { name: "Notify me when OwnBase is closed" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await userEvent.setup().click(toggle);
    return toggle;
  }

  it("says the push service is off, not to try again, when the browser's is", async () => {
    const browser = fakeBrowser();
    browser.pushManager.subscribe.mockRejectedValueOnce(
      new DOMException("Registration failed - push service error", "AbortError"),
    );
    const { client, stored } = setUp();
    spyOnEndpoint(client.api, endpoints.pushKey).mockResolvedValue({ publicKey: SERVER_KEY });
    const add = spyOnEndpoint(client.api, endpoints.addPushSubscription);
    const toggle = await turnOn();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This browser's push service is off or out of reach. In Brave, turn on Google push messaging in Privacy settings.",
    );
    expect(toggle).not.toBeChecked();
    expect(add).not.toHaveBeenCalled();
    expect(stored["push-accounts"]).toBeUndefined();
    expect(await accessibilityProblems(document.body)).toEqual([]);
  });

  it("says so when its question was closed without an answer", async () => {
    const browser = fakeBrowser();
    browser.notification.requestPermission.mockImplementationOnce(async () => "default");
    const { client } = setUp();
    const pushKey = spyOnEndpoint(client.api, endpoints.pushKey);
    const toggle = await turnOn();
    expect(await screen.findByRole("alert")).toHaveTextContent(PUSH_DISMISSED_TEXT);
    expect(toggle).not.toBeChecked();
    expect(pushKey).not.toHaveBeenCalled();
  });
});

describe("keeping the server's copy current", () => {
  it("sends the subscription again only for an account that turned it on", async () => {
    const browser = fakeBrowser("granted");
    await browser.pushManager.subscribe({ applicationServerKey: pushKeyBytes(SERVER_KEY) });
    const stored: Record<string, unknown> = {};
    const platform = {
      kind: "web",
      storage: {
        get: async (key: string) => stored[key] ?? null,
        set: async () => {},
      },
      notify: () => {},
    } as unknown as Platform;
    const send = vi.fn(async () => {});
    const granted = env({ permission: "granted" });

    await keepPushCurrent({ platform, account: ACCOUNT, preview: "sender", send, env: granted });
    expect(send).not.toHaveBeenCalled();

    stored["push-accounts"] = { [ACCOUNT]: "on", "http://127.0.0.1:9 U_OTHER": "off" };
    await keepPushCurrent({ platform, account: ACCOUNT, preview: "sender", send, env: granted });
    expect(send).toHaveBeenCalledWith({
      endpoint: "https://push.example.com/send/abc",
      keys: { p256dh: "p256dh-from-the-browser", auth: "auth-from-the-browser" },
      preview: "sender",
    });

    send.mockClear();
    await keepPushCurrent({
      platform,
      account: "http://127.0.0.1:9 U_OTHER",
      preview: "full",
      send,
      env: granted,
    });
    expect(send).not.toHaveBeenCalled();
  });
});

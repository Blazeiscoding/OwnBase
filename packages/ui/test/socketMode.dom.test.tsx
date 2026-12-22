import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type AppDetail } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { AppsDialog } from "../src/components/AppsDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/** Socket Mode on an app's card (J14): how it receives, its app-level token, its connections. */
const owner: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "owner",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

const app = (over: Partial<AppDetail> = {}): AppDetail => ({
  id: "A_LAPTOP",
  name: "Laptop Bot",
  botUserId: "U_LAPTOP",
  createdBy: owner.id,
  createdAt: 0,
  interactivityUrl: "",
  receive: "url",
  hasAppToken: false,
  sockets: 0,
  scopes: [],
  webhooks: [],
  commands: [],
  subscriptions: [],
  ...over,
});

function appsDialog(listed: AppDetail) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: owner, users: { [owner.id]: owner }, status: "online" });
  const listApps = spyOnEndpoint(client.api, endpoints.listApps).mockResolvedValue({
    apps: [listed],
  });
  const user = userEvent.setup();
  const { unmount } = render(
    <ConfirmProvider>
      <ClientContext.Provider value={client}>
        <AppsDialog onClose={() => {}} />
      </ClientContext.Provider>
    </ConfirmProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Apps and integrations" });
  return { client, user, dialog, listApps, unmount };
}

/** The app's card, once the list has loaded. */
async function card(dialog: HTMLElement) {
  const name = await within(dialog).findByText("Laptop Bot", { selector: "span" });
  return name.closest("li")!;
}

afterEach(() => vi.restoreAllMocks());

describe("how an app receives", () => {
  it("switches an app to Socket Mode", async () => {
    const { client, user, dialog, listApps } = appsDialog(app());
    const setReceive = spyOnEndpoint(client.api, endpoints.setAppReceive).mockResolvedValue({
      app: app({ receive: "socket" }),
    });
    const shown = await card(dialog);
    const choice = within(shown).getByRole("radiogroup", { name: "How it receives" });
    expect(within(choice).getByRole("radio", { name: /Request URLs/ })).toBeChecked();

    await user.click(within(choice).getByRole("radio", { name: /Socket Mode/ }));
    expect(setReceive).toHaveBeenCalledWith({
      params: { id: "A_LAPTOP" },
      body: { receive: "socket" },
    });
    expect(listApps).toHaveBeenCalledTimes(2);
  });
});

describe("an app on Socket Mode", () => {
  it("makes an app-level token, shows it once with a copy button, and counts connections", async () => {
    const { client, user, dialog } = appsDialog(app({ receive: "socket", sockets: 2 }));
    const made = spyOnEndpoint(client.api, endpoints.replaceAppLevelToken).mockResolvedValue({
      token: "xapp-test-" + "a".repeat(8),
    });
    const shown = await card(dialog);
    expect(within(shown).getByText("Connected (2)")).toBeInTheDocument();

    await user.click(within(shown).getByRole("button", { name: "Make app-level token" }));
    expect(made).toHaveBeenCalledWith({ params: { id: "A_LAPTOP" } });
    expect(await within(shown).findByText("xapp-test-aaaaaaaa")).toBeInTheDocument();
    expect(within(shown).getByText(/App-level token · shown once/)).toBeInTheDocument();
    expect(within(shown).getAllByRole("button", { name: "Copy" }).length).toBeGreaterThan(0);
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("asks before replacing or taking away a token it already has", async () => {
    const { client, user, dialog } = appsDialog(
      app({ receive: "socket", hasAppToken: true, sockets: 0 }),
    );
    const revoke = spyOnEndpoint(client.api, endpoints.revokeAppLevelToken).mockResolvedValue({
      ok: true,
    });
    const shown = await card(dialog);
    expect(within(shown).getByText("Not connected")).toBeInTheDocument();
    expect(within(shown).getByRole("button", { name: "New app-level token" })).toBeInTheDocument();

    await user.click(within(shown).getByRole("button", { name: "Take token away" }));
    const asked = await screen.findByRole("dialog", {
      name: "Take away Laptop Bot's app-level token?",
    });
    expect(asked).toHaveTextContent(/connections close/);
    await user.click(within(asked).getByRole("button", { name: "Take it away" }));
    expect(revoke).toHaveBeenCalledWith({ params: { id: "A_LAPTOP" } });
  });

  it("adds commands and subscriptions without a URL, and has no button URL to set", async () => {
    const { client, user, dialog } = appsDialog(app({ receive: "socket" }));
    const createCommand = spyOnEndpoint(client.api, endpoints.createCommand).mockResolvedValue({
      command: {
        id: "SC1",
        appId: "A_LAPTOP",
        command: "deploy",
        url: "",
        description: "",
        usageHint: "",
        createdAt: 0,
      },
    });
    const subscribe = spyOnEndpoint(client.api, endpoints.createSubscription).mockResolvedValue({
      subscription: { id: "S1", appId: "A_LAPTOP", url: "", eventTypes: [], createdAt: 0 },
    });
    const shown = await card(dialog);
    expect(within(shown).queryByLabelText("Request URL")).not.toBeInTheDocument();
    expect(within(shown).getByRole("group", { name: "Interactivity" })).toHaveTextContent(
      "Button presses and forms arrive over its connection.",
    );

    const commands = within(shown).getByRole("group", { name: "Slash commands" });
    await user.type(within(commands).getByLabelText("Command"), "/deploy");
    await user.click(within(commands).getByRole("button", { name: "Add" }));
    expect(createCommand).toHaveBeenCalledWith({
      params: { id: "A_LAPTOP" },
      body: { command: "/deploy", description: "" },
    });

    const events = within(shown).getByRole("group", { name: "Event subscriptions" });
    await user.click(within(events).getByRole("button", { name: "Subscribe" }));
    expect(subscribe).toHaveBeenCalledWith({
      params: { id: "A_LAPTOP" },
      body: { eventTypes: [] },
    });
  });
});

describe("audit X4 (2026-11-20)", () => {
  afterEach(() => vi.useRealTimers());

  it("S1: follows the connection count while a Socket Mode app is on show, and only then", async () => {
    vi.useFakeTimers();
    const { listApps, dialog, unmount } = appsDialog(app({ receive: "socket", hasAppToken: true }));
    listApps.mockResolvedValue({
      apps: [app({ receive: "socket", hasAppToken: true, sockets: 1 })],
    });
    await act(async () => {});
    const shown = within(dialog).getByText("Laptop Bot", { selector: "span" }).closest("li")!;
    expect(within(shown).getByText("Not connected")).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(within(shown).getByText("Connected (1)")).toBeInTheDocument();
    expect(within(shown).getByText("Connected (1)").closest("[role=status]")).not.toBeNull();

    // A hidden window does not ask, and asks once when it is seen again.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    const asked = listApps.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listApps).toHaveBeenCalledTimes(asked);
    visibility.mockReturnValue("visible");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(listApps).toHaveBeenCalledTimes(asked + 1);

    // Closing Apps stops it.
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listApps).toHaveBeenCalledTimes(asked + 1);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type AppDetail } from "@ownbase/client-core";
import { type AppEventType, type EventSubscription, type User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { AppsDialog } from "../src/components/AppsDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * What an app may do (E18c) is chosen when it is made, changed on its card,
 * and named where a subscription's events are waiting on a scope.
 */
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

const app = (over: Partial<AppDetail>): AppDetail => ({
  id: "A_DEPLOY",
  name: "Deploy Bot",
  botUserId: "U_DEPLOY",
  createdBy: owner.id,
  createdAt: 0,
  interactivityUrl: "",
  receive: "url",
  hasAppToken: false,
  sockets: 0,
  webhooks: [],
  commands: [],
  subscriptions: [],
  scopes: ["chat:write"],
  ...over,
});

const subscription = (eventTypes: AppEventType[]): EventSubscription =>
  ({
    id: "S_1",
    appId: "A_DEPLOY",
    url: "https://bot.example.com/events",
    eventTypes,
    createdAt: 0,
  }) as EventSubscription;

afterEach(() => vi.restoreAllMocks());

function appsDialog(apps: AppDetail[]) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: owner, users: { [owner.id]: owner }, status: "online" });
  const listApps = spyOnEndpoint(client.api, endpoints.listApps).mockResolvedValue({ apps });
  render(
    <ToastProvider>
      <ConfirmProvider>
        <ClientContext.Provider value={client}>
          <AppsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </ConfirmProvider>
    </ToastProvider>,
  );
  return { client, listApps, user: userEvent.setup() };
}

/** The app's card, once the list has loaded. */
const card = async (name: string) =>
  (await screen.findByText(name, { selector: "span.font-medium" })).closest("li")!;

describe("what an app may do", () => {
  it("saves an app's scopes as they are ticked, and takes back one that did not save", async () => {
    const { client, user } = appsDialog([app({})]);
    const scopes = within(await card("Deploy Bot")).getByRole("group", { name: "What it may do" });
    const setAppScopes = spyOnEndpoint(client.api, endpoints.setAppScopes)
      .mockResolvedValueOnce({ app: app({ scopes: ["chat:write", "pins:read"] }) })
      .mockRejectedValueOnce(new Error("offline"));
    // Closed to one line until opened.
    await user.click(within(scopes).getByText("Posts where it has been added, is sent no events"));
    await user.click(within(scopes).getByRole("checkbox", { name: "Pins pins:read" }));
    expect(setAppScopes).toHaveBeenCalledWith({
      params: { id: "A_DEPLOY" },
      body: { scopes: ["chat:write", "pins:read"] },
    });

    const users = within(scopes).getByRole("checkbox", {
      name: "People joining, and changes to profiles users:read",
    });
    await user.click(users);
    await waitFor(() => expect(users).not.toBeChecked());
    expect(within(scopes).getByRole("alert")).toHaveTextContent("Could not change what it may do.");
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);
  });

  it("names the scopes a subscription's events are waiting on, and allows them", async () => {
    const { client, user } = appsDialog([
      app({ subscriptions: [subscription(["reaction.added", "message.created"])] }),
    ]);
    const events = within(await card("Deploy Bot")).getByRole("group", {
      name: "Event subscriptions",
    });
    // Messages come from four kinds of conversation, each its own scope.
    expect(events).toHaveTextContent(
      "Not sent without channels:history, groups:history, im:history, mpim:history, reactions:read.",
    );
    const setAppScopes = spyOnEndpoint(client.api, endpoints.setAppScopes).mockResolvedValue({
      app: app({}),
    });
    await user.click(within(events).getByRole("button", { name: "Allow them" }));
    expect(setAppScopes).toHaveBeenCalledWith({
      params: { id: "A_DEPLOY" },
      body: {
        scopes: [
          "chat:write",
          "channels:history",
          "groups:history",
          "im:history",
          "mpim:history",
          "reactions:read",
        ],
      },
    });
  });
});

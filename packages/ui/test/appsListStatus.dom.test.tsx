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

const deployApp: AppDetail = {
  id: "A_DEPLOY",
  name: "Deploy Bot",
  botUserId: "U_DEPLOY",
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
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function appsDialog() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: owner, users: { [owner.id]: owner }, status: "online" });
  const user = userEvent.setup();
  function renderDialog() {
    render(
      <ConfirmProvider>
        <ClientContext.Provider value={client}>
          <AppsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </ConfirmProvider>,
    );
    return screen.getByRole("dialog", { name: "Apps and integrations" });
  }
  return { client, user, renderDialog };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Apps list status", () => {
  it("puts the workspace's own apps first once there are any, the ways to add one after", async () => {
    const { client, renderDialog } = appsDialog();
    spyOnEndpoint(client.api, endpoints.listApps).mockResolvedValue({ apps: [deployApp] });
    const dialog = renderDialog();
    await within(dialog).findAllByText("Deploy Bot");
    const yours = within(dialog).getByRole("heading", { name: "Your apps" });
    const adding = within(dialog).getByRole("tab", { name: "Incoming webhook" });
    expect(yours.compareDocumentPosition(adding) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("reports a failed first load without claiming there are no apps, then retries to an empty list", async () => {
    const { client, user, renderDialog } = appsDialog();
    const retryLoad = deferred<{ apps: AppDetail[] }>();
    const listApps = spyOnEndpoint(client.api, endpoints.listApps)
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => retryLoad.promise);
    const dialog = renderDialog();
    const status = within(dialog).getByRole("status");

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not load apps. Check your connection and try again.",
    );
    expect(within(dialog).queryByText(/No apps yet/)).not.toBeInTheDocument();
    expect(listApps).toHaveBeenCalledTimes(1);

    const retry = within(dialog).getByRole("button", { name: "Retry" });
    retry.focus();
    await user.keyboard("{Enter}");
    expect(listApps).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Loading apps…");
    expect(within(dialog).queryByText(/No apps yet/)).not.toBeInTheDocument();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");

    await act(async () => retryLoad.resolve({ apps: [] }));
    expect(within(dialog).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(
      "No apps yet. Create one above to connect it to this workspace.",
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(status.parentElement).toHaveFocus();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

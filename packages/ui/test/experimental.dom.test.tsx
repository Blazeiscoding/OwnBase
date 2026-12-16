import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { ExperimentalSettings, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/** Workspace settings → Experimental: the owner's own tab, each feature off until turned on. */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role,
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const sam = person("U_SAM", "Sam", "owner");
const ada = person("U_ADA", "Ada", "admin");
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

function settings(self: User, kept: ExperimentalSettings = { fasterWrites: false }) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self,
    users: { U_SAM: sam, U_ADA: ada },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
    linkPreviews: true,
  });
  const load = vi.spyOn(client.admin, "experimentalSettings").mockResolvedValue(kept);
  const change = vi
    .spyOn(client.admin, "setExperimental")
    .mockImplementation(async (body) => ({ ...kept, ...body }) as ExperimentalSettings);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <ConfirmProvider>
          <WorkspaceSettings onClose={() => {}} />
        </ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
  return { load, change, dialog, user: userEvent.setup() };
}

describe("experimental features", () => {
  it("are a tab of the owner's alone", () => {
    const { dialog, load } = settings(ada);
    expect(within(dialog).queryByRole("tab", { name: "Experimental" })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("offer faster database writes, off, saved as soon as it changes", async () => {
    const { dialog, change, user } = settings(sam);
    await user.click(within(dialog).getByRole("tab", { name: "Experimental" }));
    const box = await within(dialog).findByRole("checkbox", { name: /Faster database writes/ });
    expect(box).not.toBeChecked();
    expect(within(dialog).getByText(/the most recent changes can be lost/)).toBeVisible();
    await user.click(box);
    expect(change).toHaveBeenCalledWith({ fasterWrites: true });
    await waitFor(() => expect(box).toBeChecked());
    expect(await within(dialog).findByText("Saved")).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("go back and say so when a change is refused", async () => {
    const { dialog, change, user } = settings(sam, { fasterWrites: true });
    change.mockResolvedValue(new ApiError(500, "internal", "Something went wrong."));
    await user.click(within(dialog).getByRole("tab", { name: "Experimental" }));
    const box = await within(dialog).findByRole("checkbox", { name: /Faster database writes/ });
    expect(box).toBeChecked();
    await user.click(box);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /The experimental features were not changed/,
    );
    expect(box).toBeChecked();
  });
});

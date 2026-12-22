import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { EmailAddressInfo, User } from "@ownbase/protocol";
import { AccountDialog } from "../src/components/AccountDialog.js";
import { accessibilityProblems } from "./accessibility.js";
import { testPlatform, workspaceParts } from "./workspaceParts.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/** Notifications → By email: mail about direct messages and mentions missed (item 37). */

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

const CONFIRMED: EmailAddressInfo = { email: "sam@example.test", verifiedAt: 1, pending: null };

function open(address: EmailAddressInfo, sendsEmail = true) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    status: "online",
    workspaceName: "Rocket Team",
  });
  spyOnEndpoint(client.api, endpoints.listSessions).mockResolvedValue({ sessions: [] });
  spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue({ email: sendsEmail } as never);
  spyOnEndpoint(client.api, endpoints.emailAddress).mockResolvedValue(address);
  const save = spyOnEndpoint(client.api, endpoints.setNotifyEmail).mockImplementation(
    async ({ body: { on } }) => ({ on }),
  );
  const parts = workspaceParts(client, { shell: { platform: testPlatform("desktop") } });
  render(
    parts.wrap(
      <AccountDialog onClose={() => {}} section="notifications" onSectionChange={() => {}} />,
    ),
  );
  return { client, save, dialog: screen.getByRole("dialog", { name: "Account settings" }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Notifications → By email", () => {
  it("is off until turned on, and saves the choice for the account", async () => {
    const { client, save, dialog } = open(CONFIRMED);
    const choice = await within(dialog).findByRole("checkbox", {
      name: /Email me about what I miss/,
    });
    expect(choice).not.toBeChecked();
    expect(within(dialog).getByText(/sent to sam@example\.test/)).toBeInTheDocument();

    await userEvent.setup().click(choice);
    expect(save).toHaveBeenCalledWith({ body: { on: true } });
    expect(client.state.notifyEmail).toBe(true);
    expect(choice).toBeChecked();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("asks for a confirmed address first", async () => {
    const { dialog } = open({ email: "sam@example.test", verifiedAt: null, pending: null });
    expect(
      await within(dialog).findByText(/add an email address under\s+Security/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("checkbox", { name: /Email me/ })).toBeNull();
  });

  it("is not there where the workspace sends no email", async () => {
    const { client, dialog } = open(CONFIRMED, false);
    await vi.waitFor(() => expect(client.api.call).toHaveBeenCalledWith(endpoints.serverInfo));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(dialog).queryByRole("heading", { name: "By email" })).toBeNull();
  });
});

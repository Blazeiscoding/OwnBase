import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { Api, ApiError } from "@ownbase/client-core";
import type { ServerInfo } from "@ownbase/protocol";
import { JoinScreen } from "../src/screens/JoinScreen.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * A link to claim a workspace nobody owns yet, <server>/#/claim/<code>, as
 * OwnBase's hosting sends a new workspace's owner (P7): it opens on creating
 * the account, with the claim code filled in.
 */
const unclaimed: ServerInfo = {
  app: "ownbase",
  protocolVersion: 2,
  serverVersion: "0.0.0-test",
  workspaceName: "Acme",
  userCount: 0,
  requiresInvite: false,
  accessPolicy: "account_required",
  workspaceCopies: false,
  iconVersion: null,
  requiresClaim: true,
};

const web: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

function joinScreen(info: ServerInfo, claimCode?: string) {
  spyOnEndpoint(Api.prototype, endpoints.serverInfo).mockResolvedValue(info);
  const onConnected = vi.fn();
  render(
    <JoinScreen
      platform={web}
      savedServers={[]}
      autoProbe="https://acme.ownbase.chat"
      claimCode={claimCode}
      onConnected={onConnected}
      onForget={() => {}}
    />,
  );
  return { onConnected };
}

afterEach(() => vi.restoreAllMocks());

describe("a link to claim a workspace", () => {
  it("opens on creating the account, with the claim code filled in and sent", async () => {
    const register = spyOnEndpoint(Api.prototype, endpoints.register).mockRejectedValue(
      new Error("stop here"),
    );
    joinScreen(unclaimed, "claim-0123456789abcdef");
    await screen.findByRole("heading", { name: "Acme" });
    const code = screen.getByLabelText("Workspace claim code");
    expect(code).toHaveValue("claim-0123456789abcdef");
    expect(code).toHaveAccessibleDescription(
      "Filled in from your link. It makes this account the workspace's owner.",
    );
    expect(await accessibilityProblems()).toEqual([]);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Username"), "ada");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: /^(Join workspace|Create workspace)$/ }));
    await waitFor(() => expect(register).toHaveBeenCalled());
    expect(register.mock.calls[0]![0].body).toMatchObject({
      handle: "ada",
      claimCode: "claim-0123456789abcdef",
    });
  });

  it("names the workspace as its first account makes it, before the first invite", async () => {
    const order: string[] = [];
    const register = spyOnEndpoint(Api.prototype, endpoints.register).mockImplementation(
      async () => {
        order.push("register");
        return { token: "made-now", user: { handle: "riley", role: "owner" } } as never;
      },
    );
    const rename = spyOnEndpoint(Api.prototype, endpoints.renameWorkspace).mockImplementation(
      async ({ body: { name } }) => {
        order.push("rename");
        return { workspaceName: name };
      },
    );
    const { onConnected } = joinScreen(
      { ...unclaimed, workspaceName: "My Workspace" },
      "claim-0123456789abcdef",
    );
    await screen.findByRole("heading", { name: "My Workspace" });
    const name = screen.getByLabelText(/^Workspace name/);
    // The default name is not offered as theirs, and the box comes first.
    expect(name).toHaveValue("");
    expect(name).toHaveFocus();
    expect(await accessibilityProblems()).toEqual([]);

    const user = userEvent.setup();
    await user.type(name, "Riley Studio");
    await user.type(screen.getByLabelText("Username"), "riley");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(order).toEqual(["register", "rename"]);
    expect(rename).toHaveBeenCalledWith({ body: { name: "Riley Studio" } });
    expect(register.mock.calls[0]![0].body).not.toHaveProperty("workspaceName");
    expect(onConnected.mock.calls[0]![0]).toMatchObject({ workspaceName: "Riley Studio" });
  });

  it("says where the claim code is, without a link", async () => {
    spyOnEndpoint(Api.prototype, endpoints.register).mockRejectedValue(
      new ApiError(403, "claim_required", "claim_required"),
    );
    joinScreen(unclaimed);
    await screen.findByRole("heading", { name: "Acme" });
    const user = userEvent.setup();
    const create = screen.queryByRole("tab", { name: "Create account" });
    if (create) await user.click(create);
    const code = await screen.findByLabelText("Workspace claim code");
    // On Docker or systemd the code is only in the server's log.
    expect(code).toHaveAccessibleDescription(/printed in the server's log when it starts/);
    expect(code).toHaveAccessibleDescription(/"Claim code"/);

    await user.type(screen.getByLabelText("Username"), "ada");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.type(code, "not-the-code");
    await user.click(screen.getByRole("button", { name: /^(Join workspace|Create workspace)$/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("not accepted");
    expect(alert).toHaveTextContent(/in the server's log/);
  });
});

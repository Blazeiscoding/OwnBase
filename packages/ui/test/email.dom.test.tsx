import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Api, ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { ServerInfo, User } from "@ownbase/protocol";
import { render } from "./render.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { EmailSettings } from "../src/components/EmailSettings.js";
import { InviteByEmail } from "../src/components/InviteByEmail.js";
import { JoinScreen } from "../src/screens/JoinScreen.js";
import { parseDeepLink } from "../src/lib/deeplink.js";
import type { Platform, SavedServer } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Email in the app (G10): "Forgot your password?" and the mailed link that
 * sets a new one, the link that confirms an address, the address in Account
 * settings, and sending an invite by email. Where the workspace sends no
 * email, none of it shows.
 */
const URL_ = "https://chat.example.test";
const TOKEN = "a1".repeat(24);
const info = (over: Partial<ServerInfo> = {}): ServerInfo => ({
  app: "ownbase",
  protocolVersion: 2,
  serverVersion: "0.0.0-test",
  workspaceName: "Rocket Team",
  userCount: 3,
  requiresInvite: false,
  accessPolicy: "account_required",
  workspaceCopies: false,
  iconVersion: null,
  requiresClaim: false,
  email: true,
  ...over,
});
const maya: User = {
  id: "U_MAYA",
  handle: "maya",
  displayName: "Maya Lin",
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};
const shell: Platform = {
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

function joinScreen(given: ServerInfo, opts: { resetToken?: string; saved?: SavedServer[] } = {}) {
  spyOnEndpoint(Api.prototype, endpoints.serverInfo).mockResolvedValue(given);
  render(
    <PlatformContext.Provider value={shell}>
      <JoinScreen
        platform={shell}
        savedServers={opts.saved ?? []}
        autoProbe={URL_}
        resetToken={opts.resetToken}
        onConnected={() => {}}
        onForget={() => {}}
      />
    </PlatformContext.Provider>,
  );
  return userEvent.setup();
}

function workspace(given: ServerInfo) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: maya,
    users: { U_MAYA: maya },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
  });
  spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue(given);
  return client;
}

describe("links from mail", () => {
  it("read as a new password's link or an address's, and nothing else", () => {
    expect(parseDeepLink(`${URL_}/#/reset/${TOKEN}`)).toEqual({
      kind: "reset",
      serverUrl: URL_,
      token: TOKEN,
    });
    expect(parseDeepLink(`${URL_}/#/verify-email/${TOKEN}`)).toEqual({
      kind: "verifyEmail",
      serverUrl: URL_,
      token: TOKEN,
    });
    expect(parseDeepLink(`${URL_}/#/reset/`)).toBeNull();
    expect(parseDeepLink(`${URL_}/#/reset/${TOKEN}/more`)).toBeNull();
    expect(parseDeepLink(`${URL_}/#/verify-email/not%20a%20token`)).toBeNull();
  });
});

describe("forgot your password", () => {
  it("sends no link where the workspace sends no email, and says who can reset it", async () => {
    const hint = "Forgot your password? Ask a workspace admin to reset it in People.";
    joinScreen(info({ email: false }));
    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByRole("button", { name: "Forgot your password?" })).toBeNull();
    expect(screen.getByText(hint)).toBeTruthy();
    expect(await accessibilityProblems()).toEqual([]);
    cleanup();
    joinScreen(info({ email: undefined }));
    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByRole("button", { name: "Forgot your password?" })).toBeNull();
    expect(screen.getByText(hint)).toBeTruthy();
    cleanup();
    // With email, the button as before, and no hint beside it.
    joinScreen(info());
    await screen.findByRole("button", { name: "Forgot your password?" });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("asks for the address, and answers the same whoever it belongs to", async () => {
    const forgot = spyOnEndpoint(Api.prototype, endpoints.forgotPassword).mockResolvedValue({
      ok: true,
    });
    const user = joinScreen(info());
    await user.click(await screen.findByRole("button", { name: "Forgot your password?" }));
    const field = screen.getByLabelText("Email address");
    expect(field).toHaveFocus();
    expect(await accessibilityProblems()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the email address on your account");
    // Tied to the field it is about.
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Enter the email address on your account/);
    expect(forgot).not.toHaveBeenCalled();
    await user.type(field, "maya@example.test");
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "If an account here uses maya@example.test, a link to set a new password is on its way to it.",
    );
    expect(forgot).toHaveBeenCalledWith({ body: { email: "maya@example.test" } });
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByLabelText("Username")).toBeVisible();
  });
});

describe("a mailed link to set a new password", () => {
  it("sets it, then asks for a sign-in with it, the saved one not reopened", async () => {
    const check = spyOnEndpoint(Api.prototype, endpoints.checkResetLink).mockResolvedValue({
      ok: true,
    });
    const me = spyOnEndpoint(Api.prototype, endpoints.me);
    const reset = spyOnEndpoint(Api.prototype, endpoints.resetPasswordWithLink).mockResolvedValue({
      handle: "maya",
    });
    const saved: SavedServer = {
      url: URL_,
      token: "older-token",
      workspaceName: "Rocket Team",
      // Another account on this device: the link says whose password it set.
      handle: "sam",
      lastUsedAt: 1,
    };
    const user = joinScreen(info(), { resetToken: TOKEN, saved: [saved] });
    const fresh = await screen.findByLabelText("New password");
    expect(fresh).toHaveFocus();
    expect(check).toHaveBeenCalledWith({ body: { token: TOKEN } });
    expect(screen.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    expect(me).not.toHaveBeenCalled();
    await user.type(fresh, "password456");
    await user.type(screen.getByLabelText("Confirm new password"), "password457");
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Those two do not match.");
    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "password456");
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    expect(reset).toHaveBeenCalledWith({ body: { token: TOKEN, password: "password456" } });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your new password is set, and every device was signed out. Sign in with it.",
    );
    expect(screen.getByLabelText("Username")).toHaveValue("maya");
  });

  const GONE =
    "This link was already used or is more than 30 minutes old. Send yourself a new one.";

  it("says a used or old link no longer works as soon as it opens, and sends a new one", async () => {
    spyOnEndpoint(Api.prototype, endpoints.checkResetLink).mockRejectedValue(
      new ApiError(410, "email_link_gone"),
    );
    const reset = spyOnEndpoint(Api.prototype, endpoints.resetPasswordWithLink);
    const user = joinScreen(info(), { resetToken: TOKEN });
    expect(await screen.findByRole("alert")).toHaveTextContent(GONE);
    expect(screen.queryByLabelText("New password")).toBeNull();
    const again = screen.getByRole("button", { name: "Send a new link" });
    expect(again).toHaveFocus();
    expect(again.className).toContain("bg-copper ");
    expect(screen.getByRole("button", { name: "Back to sign in" }).className).not.toContain(
      "bg-copper ",
    );
    expect(await accessibilityProblems()).toEqual([]);
    await user.click(again);
    expect(screen.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    expect(screen.getByLabelText("Email address")).toHaveFocus();
    expect(reset).not.toHaveBeenCalled();
  });
});

describe("the email address in Account settings", () => {
  const settings = (client: WorkspaceClient) =>
    render(
      <ClientContext.Provider value={client}>
        <ConfirmProvider>
          <EmailSettings />
        </ConfirmProvider>
      </ClientContext.Provider>,
    );

  it("is not there, and says nothing, when the workspace cannot be asked", async () => {
    const client = workspace(info());
    const serverInfo = spyOnEndpoint(client.api, endpoints.serverInfo).mockRejectedValue(
      new ApiError(0, "network_error"),
    );
    settings(client);
    await waitFor(() => expect(serverInfo).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("heading", { name: "Email address" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is added with the password, and waits for its link to be opened", async () => {
    const client = workspace(info());
    const read = spyOnEndpoint(client.api, endpoints.emailAddress).mockResolvedValue({
      email: null,
      verifiedAt: null,
      pending: null,
    });
    const set = spyOnEndpoint(client.api, endpoints.setEmailAddress).mockResolvedValue({
      ok: true,
    });
    settings(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add email address" }));
    await user.type(screen.getByLabelText("New email address"), "maya@example.test");
    // One "Current password" in Security is the password form's.
    expect(screen.queryByLabelText("Current password")).toBeNull();
    const password = screen.getByLabelText("Your password");
    expect(password).toHaveAccessibleDescription("To check it's you.");
    await user.type(password, "password123");
    read.mockResolvedValue({ email: null, verifiedAt: null, pending: "maya@example.test" });
    await user.click(screen.getByRole("button", { name: "Send link" }));
    // No code: this account has no two-step sign-in.
    expect(set).toHaveBeenCalledWith({
      body: { email: "maya@example.test", password: "password123" },
    });
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "A link is on its way to maya@example.test. Open it to confirm the address.",
    );
    // News, not success: the address does not count yet.
    expect(notice.className).not.toContain("text-online");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    // Said once: the notice, rather than the notice and the waiting line too.
    expect(screen.queryByText(/isn't confirmed yet/)).toBeNull();

    // Opened again later, the address is still waiting on its link.
    cleanup();
    settings(client);
    expect(
      await screen.findByText(
        "maya@example.test isn't confirmed yet. Open the link sent to it within 24 hours.",
      ),
    ).toBeVisible();
  });

  it("takes no password from someone single sign-on signs in: the workspace asks them to sign in again", async () => {
    const client = workspace(info({ signIn: { methods: [], passwords: "owner_only" } }));
    spyOnEndpoint(client.api, endpoints.emailAddress).mockResolvedValue({
      email: null,
      verifiedAt: null,
      pending: null,
    });
    const set = spyOnEndpoint(client.api, endpoints.setEmailAddress).mockResolvedValue({
      ok: true,
    });
    settings(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add email address" }));
    await user.type(screen.getByLabelText("New email address"), "maya@example.test");
    expect(screen.queryByLabelText("Your password")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect(set).toHaveBeenCalledWith({
      body: { email: "maya@example.test", password: undefined },
    });
  });

  it("ties each mistake to its field", async () => {
    const client = workspace(info());
    spyOnEndpoint(client.api, endpoints.emailAddress).mockResolvedValue({
      email: null,
      verifiedAt: null,
      pending: null,
    });
    const set = spyOnEndpoint(client.api, endpoints.setEmailAddress).mockRejectedValue(
      new ApiError(403, "invalid_credentials", "That is not your password."),
    );
    settings(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add email address" }));
    const email = screen.getByLabelText("New email address");
    const password = screen.getByLabelText("Your password");
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription(/Enter an email address/);
    expect(email).toHaveFocus();

    await user.type(email, "maya@example.test");
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect(email).not.toHaveAttribute("aria-invalid");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription(/Enter your password/);
    expect(set).not.toHaveBeenCalled();

    await user.type(password, "wrong-password");
    await user.click(screen.getByRole("button", { name: "Send link" }));
    await waitFor(() => expect(password).toHaveAccessibleDescription(/That is not your password/));
    expect(password).toHaveFocus();
  });
});

describe("sending an invite by email", () => {
  const invite = (client: WorkspaceClient, onSent = () => {}) =>
    render(
      <ClientContext.Provider value={client}>
        <ToastProvider>
          <InviteByEmail onSent={onSent} />
        </ToastProvider>
      </ClientContext.Provider>,
    );

  it("sends an invite of its own, and ties a mistake to the field", async () => {
    const client = workspace(info());
    const send = spyOnEndpoint(client.api, endpoints.emailInvite).mockResolvedValue({
      invite: {
        code: "WXYZ6789",
        createdBy: "U_MAYA",
        createdAt: 0,
        expiresAt: 7 * 24 * 3600_000,
        maxUses: 1,
        uses: 0,
        revokedAt: null,
        status: "active",
      },
    });
    const onSent = vi.fn();
    invite(client, onSent);
    const user = userEvent.setup();
    const field = await screen.findByLabelText("Send an invite by email");
    expect(field).toHaveAccessibleDescription("Each one works once, for 7 days.");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Enter an email address/);
    expect(send).not.toHaveBeenCalled();

    await user.type(field, "sam@example.test");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    expect(send).toHaveBeenCalledWith({ body: { email: "sam@example.test" } });
    expect(await screen.findByText("Invite sent to sam@example.test.")).toBeVisible();
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(field).not.toHaveAttribute("aria-invalid");

    send.mockRejectedValue(new ApiError(502, "mail_failed", "The mail server did not send it."));
    await user.type(field, "sam@example.test");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(
        /The invite was not sent\. The workspace's mail server did not take it\./,
      ),
    );
  });
});

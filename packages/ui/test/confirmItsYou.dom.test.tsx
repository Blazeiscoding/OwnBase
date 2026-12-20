import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { SignInConnection, SignInMethod, User } from "@ownbase/protocol";
import { ConfirmItsYou } from "../src/components/ConfirmItsYou.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { accessibilityProblems } from "./accessibility.js";
import { renderPart } from "./workspaceParts.js";

/**
 * Over the workspace's settings, with a server that wants a recent sign-in:
 * the changes go through the client's own transport, so a switch here asks,
 * waits and is sent again exactly as in the app.
 */
const owner: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam",
  role: "owner",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};
const okta: SignInMethod = {
  id: "oidc",
  name: "Okta",
  start: "/api/sso/start",
  redeem: "/api/sso/redeem",
  connect: "/api/sso/connect",
};
const PASSWORD = "a-test-password";
const CODE = "123456";

let confirmed = false;
let passwords: "everyone" | "owner_only" = "everyone";
let methods: SignInMethod[] = [];
let linked = true;
/** The account has two-step sign-in (S3). */
let twoStepOn = false;
/** Each change the server let through. */
let changed: unknown[] = [];

function answer(url: string, init: RequestInit): [number, unknown] {
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as never) : {};
  const route = `${init.method ?? "GET"} ${new URL(url).pathname}`;
  switch (route) {
    case "POST /api/auth/confirm":
      if ((body as { password: string }).password !== PASSWORD)
        return [401, { error: "invalid_credentials", message: "Wrong." }];
      if (twoStepOn && (body as { code?: string }).code !== CODE)
        return [403, { error: "invalid_two_step_code", message: "Wrong code." }];
      confirmed = true;
      return [200, { ok: true }];
    case "GET /api/me/two-step":
      return [200, { enabled: twoStepOn, recoveryCodesLeft: 10 }];
    case "GET /api/server-info":
      return [200, { name: "Rocket Team", signIn: { passwords, methods } }];
    case "GET /api/sso/connect":
      return [200, { connected: linked } satisfies SignInConnection];
    case "GET /api/admin/workspace/experimental":
      return [200, { settings: { fasterWrites: false } }];
    case "PUT /api/admin/workspace/experimental":
      if (!confirmed) return [403, { error: "confirm_required", message: "Sign in again." }];
      changed.push(body);
      return [200, { settings: body }];
    default:
      return [404, { error: "not_found", message: "Not here." }];
  }
}

const clients: WorkspaceClient[] = [];
beforeEach(() => {
  confirmed = false;
  passwords = "everyone";
  methods = [];
  linked = true;
  twoStepOn = false;
  changed = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const [status, body] = answer(url, init);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.unstubAllGlobals();
});

const confirmDialog = () => screen.findByRole("dialog", { name: "Confirm it's you" });

/** Settings open on the switch that has just been pressed, with the question over them. */
async function pressSwitch(self: User = owner) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self,
    users: { [self.id]: self },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
    linkPreviews: true,
  });
  const onClose = vi.fn();
  renderPart(
    client,
    <>
      <WorkspaceSettings onClose={onClose} />
      <ConfirmItsYou />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("tab", { name: "Experimental" }));
  const box = await screen.findByRole("checkbox", { name: /Faster database writes/ });
  await user.click(box);
  return { client, user, box, onClose, dialog: await confirmDialog() };
}

describe("confirming it's you", () => {
  it("asks over the settings, says what is wrong at the field, then makes the change", async () => {
    const { user, box, dialog } = await pressSwitch();
    expect(dialog).toHaveTextContent("Changing Rocket Team needs your password.");
    const field = within(dialog).getByLabelText("Password for @sam");
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("autocomplete", "current-password");
    expect(await accessibilityProblems(dialog)).toEqual([]);

    const confirm = within(dialog).getByRole("button", { name: "Confirm" });
    await user.click(confirm);
    expect(field).toHaveAccessibleDescription("Enter your password.");
    await user.type(field, "not-it{Enter}");
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription("That isn't your password. Try again."),
    );
    expect(field).toHaveFocus();
    expect(changed).toEqual([]);

    await user.clear(field);
    await user.type(field, `${PASSWORD}{Enter}`);
    await waitFor(() => expect(changed).toEqual([{ fasterWrites: true }]));
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(box).toBeChecked());
  });

  it("asks an account with two-step sign-in for its code too, and sends both", async () => {
    twoStepOn = true;
    const { user, dialog } = await pressSwitch();
    const code = await within(dialog).findByLabelText("Code from your authenticator app");
    expect(dialog).toHaveTextContent(
      "Changing Rocket Team needs your password and a code from your authenticator app.",
    );
    await user.type(within(dialog).getByLabelText("Password for @sam"), `${PASSWORD}{Enter}`);
    expect(code).toHaveAccessibleDescription("Enter the code your app shows.");
    expect(code).toHaveFocus();
    await user.type(code, "000000{Enter}");
    await waitFor(() =>
      expect(code).toHaveAccessibleDescription(
        "That code is not right. Enter the one your app shows now.",
      ),
    );
    await user.clear(code);
    await user.type(code, `${CODE}{Enter}`);
    await waitFor(() => expect(changed).toEqual([{ fasterWrites: true }]));
  });

  it("closes alone on Escape, and the switch goes back without an error", async () => {
    const { user, box, dialog, onClose } = await pressSwitch();
    await user.keyboard("{Escape}");
    expect(dialog).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(box).not.toBeChecked());
    expect(box).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(changed).toEqual([]);
  });

  it("sends an admin whose password is not taken through single sign-on", async () => {
    passwords = "owner_only";
    methods = [okta];
    // Settings' own switches for an admin are elsewhere; the refusal is the same.
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    clients.push(client);
    client.store.setState({ self: { ...owner, role: "admin" }, workspaceName: "Rocket Team" });
    renderPart(client, <ConfirmItsYou />);
    const user = userEvent.setup();
    const refused = client.admin.setExperimental({ fasterWrites: true });
    const dialog = await confirmDialog();
    await within(dialog).findByRole("button", { name: "Sign in with Okta again" });
    expect(within(dialog).queryByLabelText(/Password/)).toBeNull();
    expect(dialog).toHaveTextContent("anything you typed and didn't save is lost");
    expect(await accessibilityProblems(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await refused).toBeInstanceOf(ApiError);

    // Not linked yet: how to get there, rather than a button that cannot work.
    linked = false;
    void client.admin.setExperimental({ fasterWrites: true });
    const again = await confirmDialog();
    await waitFor(() => expect(again).toHaveTextContent("Link it in Account settings"));
    expect(within(again).queryByRole("button", { name: /Okta/ })).toBeNull();
  });

  it("offers an owner both, since they may never have had a password", async () => {
    passwords = "owner_only";
    methods = [okta];
    const { dialog } = await pressSwitch();
    await within(dialog).findByRole("button", { name: "Sign in with Okta again" });
    expect(within(dialog).getByLabelText("Password for @sam")).toBeVisible();
  });
});

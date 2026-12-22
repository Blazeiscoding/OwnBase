import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type AppDetail } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { AppsDialog } from "../src/components/AppsDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { GuestAccountDialog } from "../src/components/dialogs.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Forms that used to grey out their button until something was typed. Now
 * the button always works: sent empty, the form says what is missing under
 * each field and puts the cursor in the first one.
 */
const person = (id: string, handle: string, role: User["role"]): User => ({
  id,
  handle,
  displayName: handle,
  role,
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});

function workspace(self: User) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self, users: { [self.id]: self }, status: "online" });
  return client;
}

/** A field's error line, found through the field rather than by its words. */
function problemOf(field: HTMLElement): string {
  return field.getAttribute("aria-invalid") === "true"
    ? (document.getElementById(field.getAttribute("aria-describedby")!.split(" ")[0]!)
        ?.textContent ?? "")
    : "";
}

describe("a guest creating an account", () => {
  function open() {
    const client = workspace(person("U_GUEST", "guest-1", "guest"));
    const create = spyOnEndpoint(client.api, endpoints.createAccountFromGuest);
    const onCreated = vi.fn();
    render(
      <ClientContext.Provider value={client}>
        <GuestAccountDialog onClose={() => {}} onCreated={onCreated} />
      </ClientContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Create an account" });
    expect(within(dialog).getByLabelText("Username")).toHaveFocus();
    return {
      dialog,
      create,
      onCreated,
      username: within(dialog).getByLabelText("Username"),
      password: within(dialog).getByLabelText("Password"),
      submit: within(dialog).getByRole("button", { name: "Create account" }),
    };
  }

  it("says what is missing beside each field and goes to the first, then creates the account", async () => {
    const user = userEvent.setup();
    const { dialog, create, onCreated, username, password, submit } = open();
    create.mockResolvedValue({
      token: "test-session-not-a-credential",
      user: person("U_GUEST", "vic", "member"),
    });
    expect(username).toHaveAccessibleDescription(
      "Lowercase letters and numbers, such as maya or sam.r",
    );
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("aria-disabled");

    await user.click(submit);
    expect(create).not.toHaveBeenCalled();
    expect(username).toHaveFocus();
    expect(username).toHaveAttribute("aria-invalid", "true");
    expect(problemOf(username)).toBe("Choose a username.");
    expect(problemOf(password)).toBe("Choose a password.");
    expect(await accessibilityProblems(dialog)).toEqual([]);

    // Typing in a field takes its complaint away; the other's stays until sent again.
    await user.type(username, "Vic");
    expect(username).not.toHaveAttribute("aria-invalid");
    expect(problemOf(password)).toBe("Choose a password.");
    await user.type(password, "short{Enter}");
    expect(password).toHaveFocus();
    expect(problemOf(password)).toBe("Use at least 8 characters for the password.");
    expect(create).not.toHaveBeenCalled();

    await user.type(password, "-and-longer");
    await user.click(submit);
    expect(create).toHaveBeenCalledWith({
      body: { handle: "vic", password: "short-and-longer" },
    });
    expect(onCreated).toHaveBeenCalledWith("test-session-not-a-credential", "vic");
  });
});

describe("an app's forms", () => {
  const deployBot: AppDetail = {
    id: "A_DEPLOY",
    name: "Deploy Bot",
    botUserId: "U_DEPLOY",
    createdBy: "U_SAM",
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

  async function open() {
    const client = workspace(person("U_SAM", "sam", "owner"));
    spyOnEndpoint(client.api, endpoints.listApps).mockResolvedValue({ apps: [deployBot] });
    render(
      <ConfirmProvider>
        <ClientContext.Provider value={client}>
          <AppsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </ConfirmProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Apps and integrations" });
    await within(dialog).findByText("Deploy Bot", { selector: "span" });
    return { client, dialog };
  }

  it("asks for a command and its address before adding it", async () => {
    const user = userEvent.setup();
    const { client, dialog } = await open();
    const createCommand = spyOnEndpoint(client.api, endpoints.createCommand).mockResolvedValue({
      command: {
        id: "SC_DEPLOY",
        appId: "A_DEPLOY",
        command: "deploy",
        url: "https://bot.example.com/deploy",
        description: "",
        usageHint: "",
      },
    } as never);
    const section = within(dialog).getByRole("group", { name: "Slash commands" });
    const command = within(section).getByLabelText("Command");
    const url = within(section).getByLabelText("Request URL");
    const add = within(section).getByRole("button", { name: "Add" });
    expect(add).toBeEnabled();

    await user.click(add);
    expect(createCommand).not.toHaveBeenCalled();
    expect(command).toHaveFocus();
    expect(problemOf(command)).toBe("Name the command, such as /deploy.");
    expect(problemOf(url)).toBe("Give the address your service answers on.");
    expect(await accessibilityProblems(section)).toEqual([]);

    await user.type(command, "/deploy");
    await user.click(add);
    expect(url).toHaveFocus();
    expect(problemOf(command)).toBe("");
    await user.type(url, "https://bot.example.com/deploy{Enter}");
    expect(createCommand).toHaveBeenCalledWith({
      params: { id: "A_DEPLOY" },
      body: { command: "/deploy", url: "https://bot.example.com/deploy", description: "" },
    });
    expect(command).toHaveValue("");
  });
});

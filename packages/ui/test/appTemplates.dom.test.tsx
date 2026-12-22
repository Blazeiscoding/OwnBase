import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type AppDetail } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { AppsDialog } from "../src/components/AppsDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WEBHOOK_EXAMPLE, curlExample } from "../src/lib/appTemplates.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Apps and integrations starts from outcomes (UX-63): a template sets up a
 * webhook or a command in a click or two, gives an example ready to copy, and
 * proves it with a test, without anyone reading how this differs from Slack.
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

const room = (id: string, name: string): Channel => ({
  id,
  type: "public",
  name,
  topic: "",
  description: "",
  creatorId: owner.id,
  archived: false,
  createdAt: 0,
});
const general = room("C_GENERAL", "general");
const builds = room("C_BUILDS", "builds");

const SECRET = "test-signing-secret-not-a-credential";
const app = (over: Partial<AppDetail>): AppDetail => ({
  id: "A_HOOK",
  name: "Webhook",
  botUserId: "U_HOOK",
  createdBy: owner.id,
  createdAt: 0,
  interactivityUrl: "",
  receive: "url",
  hasAppToken: false,
  sockets: 0,
  webhooks: [],
  commands: [],
  subscriptions: [],
  scopes: [],
  ...over,
});
const HOOK_PATH = "/hooks/test-webhook-not-a-credential";
/** An example as Testing Library reads it: its lines and indents run together. */
const asRead = (code: string) => code.replace(/\s+/g, " ").trim();

function appsDialog(apps: AppDetail[] = []) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: owner,
    users: { [owner.id]: owner },
    channels: { [builds.id]: builds, [general.id]: general },
    status: "online",
  });
  const listApps = spyOnEndpoint(client.api, endpoints.listApps).mockResolvedValue({ apps });
  const listCommands = spyOnEndpoint(client.api, endpoints.listCommands).mockResolvedValue({
    commands: [],
  });
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <ConfirmProvider>
        <ClientContext.Provider value={client}>
          <AppsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </ConfirmProvider>
    </ToastProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Apps and integrations" });
  return { client, user, dialog, listApps, listCommands };
}

/** What the server answers when a template makes its app. */
function makesApp(client: WorkspaceClient, made: AppDetail) {
  return spyOnEndpoint(client.api, endpoints.createApp).mockResolvedValue({
    app: {
      id: made.id,
      name: made.name,
      botUserId: made.botUserId,
      createdBy: made.createdBy,
      createdAt: made.createdAt,
      interactivityUrl: "",
      receive: "url",
      scopes: [],
    },
    botUser: { ...owner, id: made.botUserId, handle: "webhook-bot", isBot: true },
    token: "test-bot-token-not-a-credential",
    signingSecret: SECRET,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Apps and integrations' templates", () => {
  it("posts a test message through a new webhook without opening the notes on Slack", async () => {
    const { client, user, dialog, listApps } = appsDialog();
    const createApp = makesApp(client, app({}));
    const createWebhook = spyOnEndpoint(client.api, endpoints.createWebhook).mockResolvedValue({
      webhook: { id: "W_1", appId: "A_HOOK", channelId: general.id, createdAt: 0 },
      url: HOOK_PATH,
    });
    const postToWebhook = vi.spyOn(client.api, "postToWebhook").mockResolvedValue();
    await within(dialog).findByText(/No apps yet/);

    // It opens on the first template, with the notes on Slack folded away.
    const templates = within(dialog).getByRole("tablist", { name: "Templates" });
    expect(within(templates).getByRole("tab", { name: "Incoming webhook" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const panel = within(dialog).getByRole("tabpanel", { name: "Incoming webhook" });
    const notes = within(dialog).getByText("How this differs from Slack").closest("details")!;
    expect(notes.open).toBe(false);
    expect(within(panel).getByLabelText("Channel")).toHaveDisplayValue("#general");
    expect(within(panel).getByLabelText("Post as")).toHaveDisplayValue("A new app");
    expect(within(panel).getByLabelText("New app name")).toHaveValue("Webhook");
    // Before there is a URL, the example says where it will go.
    expect(within(panel).getByText(/hooks\/…/)).toBeVisible();
    expect(within(panel).queryByRole("button", { name: "Send test message" })).toBeNull();

    listApps.mockResolvedValue({
      apps: [
        app({ webhooks: [{ id: "W_1", appId: "A_HOOK", channelId: general.id, createdAt: 0 }] }),
      ],
    });
    await user.click(within(panel).getByRole("button", { name: "Create webhook" }));
    // A template's app may post, and is sent nothing until more is allowed (E18c).
    expect(createApp).toHaveBeenCalledWith({
      body: { name: "Webhook", scopes: ["chat:write", "chat:write.public"] },
    });
    expect(createWebhook).toHaveBeenCalledWith({
      params: { id: "A_HOOK" },
      body: { channelId: general.id },
    });
    const url = `http://127.0.0.1:9${HOOK_PATH}`;
    expect(await within(panel).findByText(asRead(curlExample(url)))).toBeVisible();
    expect(within(panel).getByLabelText("Post as")).toHaveDisplayValue("Webhook");
    expect(within(panel).queryByRole("button", { name: "Create webhook" })).toBeNull();

    // The example copies whole, and says so.
    await user.click(within(panel).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(curlExample(url));
    expect(await screen.findByText("Example with curl copied.")).toBeVisible();

    await user.click(within(panel).getByRole("button", { name: "Send test message" }));
    expect(postToWebhook).toHaveBeenCalledWith(url, WEBHOOK_EXAMPLE);
    expect(within(panel).getByRole("status")).toHaveTextContent("Posted to #general.");

    // The app it made is listed below, with the token it shows only once.
    expect(within(dialog).getByText(/Bot token · shown once/)).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("adds a slash command to an app that has one, with its secret, and runs it as a test", async () => {
    const deploy = app({ id: "A_DEPLOY", name: "Deploy Bot", botUserId: "U_DEPLOY" });
    const { client, user, dialog, listApps, listCommands } = appsDialog([deploy]);
    await within(dialog).findByText("Deploy Bot", { selector: "span" });
    await user.click(within(dialog).getByRole("tab", { name: "Slash command" }));
    const panel = within(dialog).getByRole("tabpanel", { name: "Slash command" });
    expect(within(panel).getByLabelText("New app name")).toHaveValue("Deploy Bot");
    await user.selectOptions(within(panel).getByLabelText("Post as"), "Deploy Bot");
    expect(within(panel).queryByLabelText("New app name")).toBeNull();

    // The app list leaves the signing secret out (S3): the example waits for
    // it, and the app's own row asks for it.
    const example = within(panel).getByText(/Answers \/deploy for OwnBase/);
    expect(example).toHaveTextContent("paste the app's signing secret here");
    const reveal = spyOnEndpoint(client.api, endpoints.revealSigningSecret).mockResolvedValue({
      signingSecret: SECRET,
    });
    const secretRow = within(dialog).getByText("Signing secret").parentElement!;
    expect(secretRow).not.toHaveTextContent(SECRET);
    await user.click(within(secretRow).getByRole("button", { name: "Reveal" }));
    expect(reveal).toHaveBeenCalledWith({ params: { id: deploy.id } });
    expect(secretRow).toHaveTextContent(SECRET);

    // Then the example has it, dotted out on screen but copied whole.
    expect(example).not.toHaveTextContent(SECRET);
    await user.click(within(panel).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toContain(`const signingSecret = "${SECRET}";`);
    await user.click(within(panel).getByRole("button", { name: "Reveal secret" }));
    expect(example).toHaveTextContent(SECRET);

    // Missing pieces are asked for by name.
    const createCommand = spyOnEndpoint(client.api, endpoints.createCommand).mockResolvedValue({
      command: {
        id: "SC_1",
        appId: deploy.id,
        command: "deploy",
        url: "https://bot.example.com/deploy",
        description: "",
        usageHint: "",
        createdAt: 0,
      },
    });
    await user.click(within(panel).getByRole("button", { name: "Add command" }));
    expect(within(panel).getByRole("alert")).toHaveTextContent(
      "Give the address your service answers on",
    );
    expect(createCommand).not.toHaveBeenCalled();

    await user.type(within(panel).getByLabelText("Request URL"), "https://bot.example.com/deploy");
    await user.click(within(panel).getByRole("button", { name: "Add command" }));
    expect(createCommand).toHaveBeenCalledWith({
      params: { id: deploy.id },
      body: { command: "deploy", url: "https://bot.example.com/deploy" },
    });
    // The composer's hints know the new command.
    await waitFor(() => expect(listCommands).toHaveBeenCalled());
    expect(listApps).toHaveBeenCalledTimes(2);

    const runCommand = spyOnEndpoint(client.api, endpoints.runCommand)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({
        ok: false,
        error: "command_failed",
        message: "the app answered 500",
      })
      // An older server says why only in the channel.
      .mockResolvedValueOnce({ ok: false, error: "command_failed" });
    expect(within(panel).getByLabelText("Try it in")).toHaveDisplayValue("#general");
    const send = within(panel).getByRole("button", { name: "Send test command" });
    await user.click(send);
    expect(runCommand).toHaveBeenCalledWith({
      params: { id: general.id },
      body: { text: "/deploy test" },
    });
    const status = within(panel).getByRole("status");
    expect(status).toHaveTextContent(
      "Your service answered /deploy test. Its reply, if it sent one, is in #general.",
    );
    await user.click(send);
    expect(status).toHaveTextContent("/deploy test failed: the app answered 500.");
    await user.click(send);
    expect(status).toHaveTextContent("/deploy test failed. #general says why.");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

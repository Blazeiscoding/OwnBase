import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import {
  DEFAULT_MESSAGE_RULES,
  type Channel,
  type Message,
  type MessageRules,
  type ReportedMessage,
  type User,
} from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { MessageEditor } from "../src/components/MessageEditor.js";
import { ReportsDialog } from "../src/components/ReportsDialog.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Message rules (K25): an owner or admin keeps them in Workspace settings;
 * a flagged message shows in Reported messages as the rule's, and an edit a
 * rule refuses says why and keeps its words.
 */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role,
  canInvite: role !== "member",
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const maya = person("U_MAYA", "Maya", "owner");
const sam = person("U_SAM", "Sam", "member");
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: maya.id,
  archived: false,
  createdAt: 0,
  managerIds: [],
};
const message = (text: string): Message =>
  ({
    id: "M1",
    channelId: general.id,
    userId: sam.id,
    text,
    seq: 1,
    createdAt: 0,
    editedAt: null,
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    reactions: [],
    files: [],
    pinned: false,
    previews: [],
  }) as unknown as Message;

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

function client(self: User) {
  const workspace = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: { [maya.id]: maya, [sam.id]: sam },
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
  });
  return workspace;
}

function wrap(workspace: WorkspaceClient, children: React.ReactNode) {
  return render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
}

async function openRules(kept: MessageRules = DEFAULT_MESSAGE_RULES) {
  const workspace = client(maya);
  spyOnEndpoint(workspace.api, endpoints.messageRules).mockResolvedValue({ rules: kept });
  const save = spyOnEndpoint(workspace.api, endpoints.setMessageRules).mockImplementation(
    async (input) => ({ rules: input.body }),
  );
  wrap(workspace, <WorkspaceSettings onClose={() => {}} />);
  const user = userEvent.setup();
  const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
  await user.click(within(dialog).getByRole("tab", { name: "Message rules" }));
  await within(dialog).findByRole("textbox", { name: "Words not allowed" });
  return { dialog, save, user };
}

describe("Workspace settings, Message rules", () => {
  it("keeps the words, what they do and the other rules with Save", async () => {
    const { dialog, save, user } = await openRules();
    const words = within(dialog).getByRole("textbox", { name: "Words not allowed" });
    expect(words).toHaveAccessibleDescription(/One word or phrase per line/);
    expect(within(dialog).getByRole("radio", { name: /Don't send it/ })).toBeChecked();
    await user.type(words, "darn{Enter}  free money {Enter}{Enter}");
    await user.click(within(dialog).getByRole("radio", { name: /Send it and report it/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Only members can send links/ }));
    await user.click(
      within(dialog).getByRole("checkbox", { name: /Limit mentions in one message/ }),
    );
    const limit = within(dialog).getByRole("spinbutton", { name: "Most mentions in one message" });
    await user.clear(limit);
    await user.type(limit, "3");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledWith({
      body: {
        words: ["darn", "free money"],
        wordAction: "flag",
        linksFromMembersOnly: true,
        maxMentions: 3,
        appsFollowRules: false,
      },
    });
    expect(await within(dialog).findByText("Saved")).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("Reported messages", () => {
  it("names a message rule's report as the rule's, with the word it matched", async () => {
    const workspace = client(maya);
    const reported: ReportedMessage = {
      messageId: "M1",
      authorId: sam.id,
      message: message("Well, darn."),
      channel: general,
      reports: [{ id: "R1", reporterId: sam.id, reason: "rule", note: "darn", createdAt: 0 }],
    };
    spyOnEndpoint(workspace.api, endpoints.listReports).mockResolvedValue({ reports: [reported] });
    wrap(workspace, <ReportsDialog onClose={() => {}} />);
    const reports = await screen.findByRole("list", { name: "Reports" });
    expect(reports).toHaveTextContent("Flagged by a message rule · “darn”");
    expect(reports).not.toHaveTextContent("Sam");
  });
});

describe("an edit a message rule refuses", () => {
  it("says why in the server's words and keeps the text", async () => {
    const workspace = client(sam);
    spyOnEndpoint(workspace.api, endpoints.editMessage).mockRejectedValue(
      new ApiError(
        403,
        "word_not_allowed",
        "Your message has a word this workspace does not allow.",
      ),
    );
    const onClose = vi.fn();
    wrap(workspace, <MessageEditor message={message("Hello")} onClose={onClose} />);
    const user = userEvent.setup();
    const box = screen.getByRole("textbox", { name: "Edit message" });
    await user.type(box, ", darn{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your message has a word this workspace does not allow. Your text is still here.",
    );
    expect(box).toHaveValue("Hello, darn");
    await waitFor(() => expect(onClose).not.toHaveBeenCalled());
  });
});

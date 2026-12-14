import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import { WorkspaceClient } from "@ownbase/client-core";
import { MESSAGE_TEXT_MAX, type Channel, type User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { setReaderLocale } from "../src/lib/readerLocale.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/** Counts are written as the reader's locale writes numbers, as times and dates are. */
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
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
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
};

afterEach(() => {
  cleanup();
  setReaderLocale(undefined);
});

describe("the composer's character count", () => {
  it("follows the reader's locale", async () => {
    setReaderLocale("de-DE");
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      status: "online",
    });
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <main aria-label="Conversation">
            <Composer channelId={general.id} placeholder="Message #general" />
          </main>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const box = screen.getByRole("textbox", { name: "Message #general" });
    await waitFor(() => expect(box).toBeEnabled());
    const length = MESSAGE_TEXT_MAX - 500;
    fireEvent.change(box, { target: { value: "a".repeat(length) } });
    const german = new Intl.NumberFormat("de-DE");
    expect(
      screen.getByText(`${german.format(length)} / ${german.format(MESSAGE_TEXT_MAX)} characters`),
    ).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });
});

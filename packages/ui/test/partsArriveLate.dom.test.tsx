import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { FileMeta, ForwardReference, Message, MessageGif } from "@ownbase/protocol";
import { MessageAttachments } from "../src/components/Attachments.js";
import { ForwardSlot } from "../src/components/ForwardSlot.js";
import { GifSlot } from "../src/components/GifSlot.js";
import { PollCard } from "../src/components/Polls.js";
import { renderPart } from "./workspaceParts.js";

/**
 * A message drawn before the code of what it carries is here waits for it.
 * Drawn again once it has come, it must keep what is on screen: a fresh copy
 * would forget a PDF someone pressed and stop a sound they are playing.
 */
const meta = (id: string, name: string, mime: string): FileMeta => ({
  id,
  name,
  mime,
  size: 2048,
  width: null,
  height: null,
});
const files = [
  meta("F_PDF", "brief.pdf", "application/pdf"),
  meta("F_SOUND", "note.mp3", "audio/mpeg"),
];
const poll = {
  id: "M_POLL",
  channelId: "C_1",
  userId: "U_1",
  text: "Where for lunch?",
  poll: {
    options: [{ text: "Pizza", votes: 0, voterIds: [] }],
    multiple: false,
    anonymous: false,
    voters: 0,
    closedAt: null,
  },
} as unknown as Message;
const gif: MessageGif = {
  provider: "giphy",
  id: "GIF_1",
  source: "Waves",
  url: "https://media.giphy.com/media/x/giphy.gif",
  title: "a wave",
  width: 200,
  height: 100,
};
const forward = { channelId: "C_2", hidden: true } as ForwardReference;

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

describe("a message drawn before the code of what it carries has come", () => {
  it("keeps what is on screen when it is drawn again", async () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    clients.push(client);
    // On its way for as long as the test runs.
    vi.spyOn(client.files, "get").mockReturnValue(new Promise(() => {}));
    const message = () => (
      <main>
        <MessageAttachments files={files} onOpenImage={() => {}} />
        <PollCard message={poll} users={{}} channels={{}} />
        <GifSlot gif={gif} />
        <ForwardSlot forward={forward} users={{}} channels={{}} selfId="U_1" />
      </main>
    );
    const { rerender } = renderPart(client, message());
    const show = await screen.findByRole("button", { name: "Show PDF brief.pdf" });
    const drawn = [
      show,
      await screen.findByRole("button", { name: "Download note.mp3" }),
      await screen.findByText("Where for lunch?"),
      await screen.findByText("via Waves"),
      await screen.findByText("Forwarded from a private conversation"),
    ];
    await userEvent.click(show);
    expect(show).toHaveTextContent("loading…");

    rerender(message());
    for (const element of drawn) expect(element).toBeInTheDocument();
  });
});

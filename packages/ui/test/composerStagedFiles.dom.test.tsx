import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import { ApiError, descriptionOf, WorkspaceClient } from "@ownbase/client-core";
import { earlyUploadsOf } from "@ownbase/client-core/earlyUploads";
import { endpoints, type Channel, type User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/** Files attached in one conversation wait there while another is open. */
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const room = (id: string, name: string): Channel => ({
  id,
  type: "public",
  name,
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
});
const general = room("C_GENERAL", "general");
const design = room("C_DESIGN", "design");

const self: User = {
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

function workspace() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self,
    users: { U_SAM: self },
    channels: { [general.id]: general, [design.id]: design },
    status: "online",
  });
  const view = (channel: Channel) => (
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <main aria-label="Conversation">
          <Composer
            key="composer"
            channelId={channel.id}
            placeholder={`Message #${channel.name}`}
          />
        </main>
      </ClientContext.Provider>
    </PlatformContext.Provider>
  );
  const rendered = render(view(general));
  return { client, show: (channel: Channel) => rendered.rerender(view(channel)) };
}

const drop = (files: File[]) =>
  fireEvent.drop(screen.getByRole("main"), {
    dataTransfer: { types: ["Files"], files },
  });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("files attached before switching conversations", () => {
  it("are still attached on coming back, and only where they were attached", async () => {
    const { show } = workspace();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    drop([new File(["hello"], "notes.txt", { type: "text/plain" })]);
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();

    show(design);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #design" })).toBeEnabled(),
    );
    expect(screen.queryByText("notes.txt")).toBeNull();

    show(general);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("let go of a picture's preview while away and make a new one on return", async () => {
    let made = 0;
    URL.createObjectURL ??= () => "";
    URL.revokeObjectURL ??= () => {};
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:preview-${++made}`);
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { show } = workspace();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    drop([new File(["png"], "chart.png", { type: "image/png" })]);
    expect(await screen.findByText("chart.png")).toBeInTheDocument();
    expect(made).toBe(1);

    show(design);
    await waitFor(() => expect(screen.queryByText("chart.png")).toBeNull());
    expect(revoke).toHaveBeenCalledWith("blob:preview-1");

    show(general);
    expect(await screen.findByText("chart.png")).toBeInTheDocument();
    expect(made).toBe(2);
  });

  it("are gone once sent, so coming back finds an empty composer", async () => {
    const { client, show } = workspace();
    vi.spyOn(client, "send").mockReturnValue({ kind: "sent" } as never);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    drop([new File(["hello"], "notes.txt", { type: "text/plain" })]);
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(screen.queryByText("notes.txt")).toBeNull());

    show(design);
    show(general);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    expect(screen.queryByText("notes.txt")).toBeNull();
  });
});

describe("describing a picture before it goes", () => {
  it("keeps the words with the picture, sends them with it, and offers it only for pictures", async () => {
    URL.createObjectURL ??= () => "";
    URL.revokeObjectURL ??= () => {};
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { client } = workspace();
    const send = vi.spyOn(client, "send").mockReturnValue({ kind: "sent" } as never);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    drop([
      new File(["png"], "IMG_2034.png", { type: "image/png" }),
      new File(["hello"], "notes.txt", { type: "text/plain" }),
    ]);
    expect(await screen.findByText("IMG_2034.png")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Describe notes.txt" })).toBeNull();

    const describe = screen.getByRole("button", { name: "Describe IMG_2034.png" });
    fireEvent.click(describe);
    const field = await screen.findByRole("textbox", { name: "What IMG_2034.png shows" });
    expect(await accessibilityProblems()).toEqual([]);
    fireEvent.change(field, { target: { value: "  The launch plan on a whiteboard " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const change = await screen.findByRole("button", {
      name: "Change the description of IMG_2034.png",
    });
    fireEvent.click(change);
    expect(await screen.findByRole("textbox", { name: "What IMG_2034.png shows" })).toHaveValue(
      "The launch plan on a whiteboard",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    const files = send.mock.calls[0]![2]!.files!;
    expect(files.map((f) => [f.name, descriptionOf(f)])).toEqual([
      ["IMG_2034.png", "The launch plan on a whiteboard"],
      ["notes.txt", null],
    ]);
  });
});

describe("a file waiting to be sent", () => {
  /** The composer, with each upload answered at once and named by its order. */
  async function attaching() {
    const opened = workspace();
    const { client } = opened;
    let count = 0;
    const upload = vi
      .spyOn(client.api, "uploadFile")
      .mockImplementation(async () => ({ file: { id: `F${++count}` } }) as never);
    const call = vi.spyOn(client.api, "call").mockResolvedValue({ ok: true } as never);
    const removed = () =>
      call.mock.calls
        .filter(([endpoint]) => endpoint === endpoints.removeUpload)
        .map(([, input]) => (input as unknown as { params: { id: string } }).params.id);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    return { ...opened, upload, removed };
  }
  const notes = () => new File(["hello"], "notes.txt", { type: "text/plain" });

  it("is uploaded where it was attached, and deleted from the server when it is removed", async () => {
    const { client, show, upload, removed } = await attaching();
    const file = notes();
    drop([file]);
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    expect(upload.mock.calls[0]!.slice(0, 2)).toEqual([general.id, file]);

    // The box changing conversations draws the file once more. Were it not known
    // by then, it must still not go to the conversation being opened.
    earlyUploadsOf(client).forget(file);
    show(design);
    await waitFor(() => expect(screen.queryByText("notes.txt")).toBeNull());
    expect(upload).toHaveBeenCalledOnce();

    show(general);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(upload.mock.calls[1]![0]).toBe(general.id);
    expect(removed()).toEqual([]);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message #general" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    await waitFor(() => expect(removed()).toEqual(["F2"]));
    expect(screen.queryByText("notes.txt")).toBeNull();
  });

  it("is uploaded again with its words once it is described, and the first copy deleted", async () => {
    URL.createObjectURL ??= () => "";
    URL.revokeObjectURL ??= () => {};
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { upload, removed } = await attaching();
    drop([new File(["png"], "board.png", { type: "image/png" })]);
    fireEvent.click(await screen.findByRole("button", { name: "Describe board.png" }));
    const field = await screen.findByRole("textbox", { name: "What board.png shows" });
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    fireEvent.change(field, { target: { value: "A whiteboard" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(upload.mock.calls.map(([, file]) => descriptionOf(file))).toEqual([
      null,
      "A whiteboard",
    ]);
    expect(removed()).toEqual(["F1"]);
  });

  it("says at the file that the workspace has no room, before anything is sent", async () => {
    const { upload } = await attaching();
    upload.mockRejectedValueOnce(new ApiError(507, "storage_quota_exceeded"));
    drop([notes()]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not uploaded. The workspace has no room left for files. Ask whoever hosts it to free some space.",
    );
    expect(screen.getByRole("alert").closest("li")).toHaveTextContent("notes.txt");
    expect(await accessibilityProblems()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

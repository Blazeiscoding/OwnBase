import { cleanup, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints, type FileMeta } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { Lightbox, MessageAttachments } from "../src/components/Attachments.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/** A picture sent with a smaller copy (O22) is shown by it, and opened and saved whole. */
const photo: FileMeta = {
  id: "01HAAAAAAAAAAAAAAAAAAAAAAA",
  name: "beach.jpg",
  mime: "image/jpeg",
  size: 4_200_000,
  width: 4032,
  height: 3024,
  preview: { id: "01HBBBBBBBBBBBBBBBBBBBBBBB", width: 570, height: 760 },
};
const screenshot: FileMeta = {
  id: "01HCCCCCCCCCCCCCCCCCCCCCCC",
  name: "small.png",
  mime: "image/png",
  size: 40_000,
  width: 300,
  height: 200,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("picture previews (O22)", () => {
  it("shows a picture by its preview where there is one, and opens the picture itself", async () => {
    const { createObjectURL, revokeObjectURL } = URL;
    onTestFinished(() => void Object.assign(URL, { createObjectURL, revokeObjectURL }));
    let made = 0;
    URL.createObjectURL = vi.fn(() => `blob:test/${made++}`);
    URL.revokeObjectURL = vi.fn();
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    onTestFinished(() => client.destroy());
    const fetchFile = spyOnEndpoint(client.api, endpoints.file).mockResolvedValue(
      new Blob(["whole"]),
    );
    const fetchPreview = spyOnEndpoint(client.api, endpoints.filePreview).mockResolvedValue(
      new Blob(["small"]),
    );

    render(
      <ClientContext.Provider value={client}>
        <MessageAttachments files={[photo, screenshot]} onOpenImage={() => {}} />
      </ClientContext.Provider>,
    );
    await screen.findByRole("img", { name: "beach.jpg" });
    await screen.findByRole("img", { name: "small.png" });
    expect(fetchPreview.mock.calls.map(([{ params }]) => params.id)).toEqual([photo.id]);
    expect(fetchFile.mock.calls.map(([{ params }]) => params.id)).toEqual([screenshot.id]);
    // Its box is the preview's, which is the photo turned upright.
    const box = screen.getByRole("button", { name: "Open image beach.jpg" });
    expect(box.style.aspectRatio).toBe("225 / 300");

    cleanup();
    render(
      <ClientContext.Provider value={client}>
        <Lightbox file={photo} onClose={() => {}} />
      </ClientContext.Provider>,
    );
    await waitFor(() =>
      expect(fetchFile.mock.calls.map(([{ params }]) => params.id)).toContain(photo.id),
    );
  });

  it("reads out a picture's description in place of its file name, in a message and full size", async () => {
    const { createObjectURL, revokeObjectURL } = URL;
    onTestFinished(() => void Object.assign(URL, { createObjectURL, revokeObjectURL }));
    URL.createObjectURL = vi.fn(() => "blob:test/described");
    URL.revokeObjectURL = vi.fn();
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    onTestFinished(() => client.destroy());
    spyOnEndpoint(client.api, endpoints.file).mockResolvedValue(new Blob(["whole"]));
    const described = { ...screenshot, description: "The launch plan on a whiteboard" };

    render(
      <ClientContext.Provider value={client}>
        <MessageAttachments files={[described]} onOpenImage={() => {}} />
      </ClientContext.Provider>,
    );
    await screen.findByRole("img", { name: "The launch plan on a whiteboard" });

    cleanup();
    render(
      <ClientContext.Provider value={client}>
        <Lightbox file={described} onClose={() => {}} />
      </ClientContext.Provider>,
    );
    await screen.findByRole("img", { name: "The launch plan on a whiteboard" });
  });
});

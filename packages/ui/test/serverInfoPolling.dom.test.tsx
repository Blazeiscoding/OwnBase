import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import { ClientContext } from "../src/context.js";
import { ShareableServerProvider } from "../src/components/ShareableServer.js";
import { webPlatform } from "../src/platform.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/** The address links carry is read again now and then, but not for a page nobody sees. */
let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});

function workspace() {
  const client = new WorkspaceClient("https://chat.example.test", "test-token-not-a-credential");
  client.store.setState({ status: "online" });
  const asked = spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue({
    publicUrl: null,
  } as never);
  render(
    <ClientContext.Provider value={client}>
      <ShareableServerProvider platform={webPlatform()}>
        <p>Conversation</p>
      </ShareableServerProvider>
    </ClientContext.Provider>,
  );
  return asked;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  visibility = "visible";
});

describe("reading the server's public address", () => {
  it("does not ask while the page is hidden", async () => {
    vi.useFakeTimers();
    const asked = workspace();
    expect(asked).toHaveBeenCalledTimes(1);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      vi.advanceTimersByTime(60 * 60_000);
    });
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("asks once on coming back, though focus and visibility both say so", async () => {
    vi.useFakeTimers();
    const asked = workspace();
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(asked).toHaveBeenCalledTimes(1);
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(asked).toHaveBeenCalledTimes(2);
    // And keeps asking now and then while it is seen.
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(asked).toHaveBeenCalledTimes(3);
  });
});

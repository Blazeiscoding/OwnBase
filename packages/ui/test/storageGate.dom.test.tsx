import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceClient } from "@ownbase/client-core";
import { workspaceAddressTrustKey } from "@ownbase/client-core/addressTrust";
import type { User } from "@ownbase/protocol";
import { WorkspaceStorageGate } from "../src/components/WorkspaceStorageGate.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import type { Platform } from "../src/platform.js";

/**
 * Before the workspace has answered once, the app waits here. The desktop app
 * opens with no network, or with the server down, and then waited under
 * "Connecting to the workspace…" for as long as it took, never saying why.
 */
const clients: WorkspaceClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

const platform: Platform = {
  kind: "desktop",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

function gate() {
  const client = new WorkspaceClient("http://192.168.1.5:8543", "synthetic-test-token");
  clients.push(client);
  render(
    <WorkspaceStorageGate
      platform={platform}
      client={client}
      onLeaveWorkspace={() => {}}
      onSignedOut={() => {}}
    >
      <p>The workspace</p>
    </WorkspaceStorageGate>,
  );
  return client;
}

describe("waiting for the workspace's first answer", () => {
  it("says it is connecting while the first try is under way", () => {
    gate();
    expect(screen.getByRole("status")).toHaveTextContent("Connecting to the workspace…");
  });

  it("names the address it cannot reach once a try has failed, and that it keeps trying", () => {
    const client = gate();
    act(() => client.store.setState({ status: "reconnecting" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Can't reach the workspace at 192.168.1.5:8543. OwnBase keeps trying, and opens it once it answers.",
    );
  });

  it("says the device is offline when it is", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    gate();
    expect(screen.getByRole("status")).toHaveTextContent(
      "This device is offline. The workspace opens once the network is back.",
    );
  });
});

describe("a workspace at a new address", () => {
  it("asks before trusting it, in a window fetched when needed, and opens once trusted", async () => {
    const stored = new Map<string, unknown>([
      [
        workspaceAddressTrustKey("W1", "U1"),
        { version: 1, addresses: ["http://chat.example.com:8543"] },
      ],
    ]);
    const device: Platform = {
      ...platform,
      storage: {
        get: (async (key: string) => stored.get(key) ?? null) as Platform["storage"]["get"],
        set: async (key, value) => void stored.set(key, value),
      },
    };
    const client = new WorkspaceClient("http://192.168.1.5:8543", "synthetic-test-token");
    clients.push(client);
    client.store.setState({
      self: { id: "U1" } as User,
      workspaceId: "W1",
      status: "online",
    });
    render(
      <ConfirmProvider>
        <WorkspaceStorageGate
          platform={device}
          client={client}
          onLeaveWorkspace={() => {}}
          onSignedOut={() => {}}
        >
          <p>The workspace</p>
        </WorkspaceStorageGate>
      </ConfirmProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Confirm workspace address" });
    expect(dialog).toHaveTextContent("http://chat.example.com:8543");
    expect(dialog).toHaveTextContent("http://192.168.1.5:8543");
    expect(screen.queryByText("The workspace")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Trust address and continue" }));
    expect(await screen.findByText("The workspace")).toBeVisible();
  });
});

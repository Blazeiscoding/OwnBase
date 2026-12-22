import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { Api, ApiError } from "@ownbase/client-core";
import type { ServerInfo, User } from "@ownbase/protocol";
import { JoinScreen } from "../src/screens/JoinScreen.js";
import { hostedButStopped, resumeTarget } from "../src/lib/resume.js";
import type {
  HostingStart,
  HostingStatus,
  LastHosted,
  Platform,
  SavedServer,
  StartedWorkspace,
} from "../src/platform.js";
import { hostingStub } from "./hostingStub.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

const saved: SavedServer = {
  url: "http://localhost:8543",
  token: "test-token-not-a-credential",
  workspaceName: "Rocket Team",
  handle: "sam",
  lastUsedAt: 1,
};

const info: ServerInfo = {
  app: "ownbase",
  protocolVersion: 2,
  serverVersion: "0.0.0-test",
  workspaceName: "Rocket Team",
  userCount: 3,
  requiresInvite: false,
  accessPolicy: "account_required",
  workspaceCopies: false,
  iconVersion: null,
  requiresClaim: false,
};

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

const stopped: HostingStatus = { running: false, phase: "stopped", backgroundAvailable: true };
const remembered = { folder: "w-rocket", workspaceName: "Rocket Team", port: 8543 };

describe("finding the workspace to resume", () => {
  it("matches a saved sign-in by loopback address and port, not by name", () => {
    const target = resumeTarget([saved], stopped, remembered);
    expect(target).toEqual({ saved, workspaceName: "Rocket Team" });
    expect(
      resumeTarget([{ ...saved, url: "http://127.0.0.1:8543" }], stopped, remembered)?.saved.url,
    ).toBe("http://127.0.0.1:8543");
  });

  it("never mistakes an unreadable bridge for a stopped workspace", async () => {
    await expect(hostedButStopped(saved, undefined)).resolves.toBe(false);
    await expect(
      hostedButStopped(saved, {
        status: async () => stopped,
        lastHosted: async () => {
          throw new Error("settings locked");
        },
      }),
    ).resolves.toBe(false);
    await expect(
      hostedButStopped(saved, {
        status: async () => stopped,
        lastHosted: async () => remembered,
      }),
    ).resolves.toBe(true);
  });
});

/** The join screen over a desktop platform whose hosting answers from stubs. */
function joinWith(options: {
  hostingStatus?: HostingStatus | null;
  lastHosted?: LastHosted | null;
  start?: (opts: HostingStart) => Promise<StartedWorkspace>;
}) {
  const start =
    options.start ??
    (async () => ({ folder: "w-rocket", workspaceName: "Rocket Team", port: 8543 }));
  const startSpy = vi.fn(start);
  const onConnected = vi.fn();
  const platform: Platform = {
    kind: "desktop",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
    hosting: hostingStub({
      status: async () => options.hostingStatus ?? stopped,
      start: startSpy,
      lastHosted: async () => options.lastHosted ?? null,
    }),
  };
  render(
    <JoinScreen
      platform={platform}
      savedServers={[saved]}
      onConnected={onConnected}
      onForget={() => {}}
      onHostClick={() => {}}
      hostingStatus={options.hostingStatus ?? stopped}
      lastHosted={options.lastHosted ?? null}
    />,
  );
  return { start: startSpy, onConnected, user: userEvent.setup() };
}

afterEach(() => vi.restoreAllMocks());

describe("resuming a hosted workspace", () => {
  it("offers to host it again, and reopens it without asking for the password", async () => {
    const me = spyOnEndpoint(Api.prototype, endpoints.me).mockResolvedValue({ user: owner });
    const { start, onConnected, user } = joinWith({ lastHosted: remembered });
    const card = screen.getByRole("region", { name: "Hosted on this computer" });
    expect(card).toHaveTextContent(/Rocket Team.*isn’t running/);
    expect(await accessibilityProblems(card)).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Start hosting Rocket Team" }));
    // By its entry: a name could belong to another workspace hosted here.
    expect(start).toHaveBeenCalledWith({ folder: "w-rocket", port: 8543 });
    // Started on its remembered port, the saved sign-in still works there.
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith(saved));
    expect(me.mock.contexts[0]).toMatchObject({ baseUrl: saved.url });
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("asks for the password only when the saved sign-in stopped working", async () => {
    spyOnEndpoint(Api.prototype, endpoints.me).mockRejectedValue(new ApiError(401, "unauthorized"));
    spyOnEndpoint(Api.prototype, endpoints.serverInfo).mockResolvedValue(info);
    const { onConnected, user } = joinWith({ lastHosted: remembered });
    await user.click(screen.getByRole("button", { name: "Start hosting Rocket Team" }));
    expect(await screen.findByRole("heading", { name: "Rocket Team" })).toBeVisible();
    expect(screen.getByLabelText("Password")).toBeVisible();
    expect(onConnected).not.toHaveBeenCalled();
  });
});

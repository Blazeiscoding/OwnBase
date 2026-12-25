import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Message, ServerInfo, User, WorkspaceStatus } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { DiagnosticsDialog } from "../src/components/DiagnosticsDialog.js";
import { diagnosticsReport } from "../src/lib/diagnostics.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

const sam: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "member",
  canInvite: true,
  statusText: "Planning the launch",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

afterEach(() => vi.restoreAllMocks());

describe("the diagnostics report", () => {
  const base = {
    app: "web" as const,
    address: "http://10.0.0.5:8543",
    status: "online",
    huddle: null,
    waitingToSend: 2,
    userAgent: "Mozilla/5.0 Test",
    online: true,
    width: 390,
    height: 844,
    pixelRatio: 3,
    notifications: "granted",
    now: new Date("2026-09-26T12:00:00Z"),
  };

  it("says which versions run and how this device is connected", () => {
    const report = diagnosticsReport({
      ...base,
      server: {
        app: "ownbase",
        protocolVersion: 2,
        serverVersion: "0.4.2",
        workspaceName: "Rocket Team",
        userCount: 4,
        requiresInvite: true,
        accessPolicy: "invite_only",
        workspaceCopies: false,
        iconVersion: null,
        requiresClaim: false,
      },
    });
    expect(report.split("\n")).toEqual([
      "OwnBase diagnostics",
      "Taken: 2026-09-26T12:00:00.000Z",
      "App: browser, protocol 2, build from source",
      "Server: v0.4.2, protocol 2, build from source",
      "Address: http://10.0.0.5:8543",
      "Connection: online",
      "Waiting to send: 2",
      "Huddle: not in a call",
      "Notifications: granted",
      "Window: 390×844 at 3×",
      "Browser: Mozilla/5.0 Test",
    ]);
    // Not even the workspace's name, which the server's answer carries.
    expect(report).not.toContain("Rocket Team");
  });
});

describe("the server's status in the report, for the owner and admins (OPS-10)", () => {
  const base = {
    app: "web" as const,
    address: "http://10.0.0.5:8543",
    status: "online",
    huddle: null,
    waitingToSend: 0,
    userAgent: "Mozilla/5.0 Test",
    online: true,
    width: 390,
    height: 844,
    pixelRatio: 3,
    notifications: "granted",
    server: { error: "timed out" },
    now: new Date("2026-09-26T12:00:00Z"),
  };
  const busy: WorkspaceStatus = {
    serverVersion: "0.4.2",
    schemaVersion: 34,
    uptimeSeconds: 3 * 3600 + 5 * 60,
    database: { bytes: 48 * 1024 * 1024, walBytes: 4 * 1024 * 1024 },
    attachments: {
      bytes: 300 * 1024 * 1024,
      limitBytes: 1024 ** 3,
      removal: { waiting: 0, retrying: 0, rejected: 0, oldestQueuedAt: null },
    },
    diskFreeBytes: 12 * 1024 ** 3,
    deliveries: {
      waiting: 3,
      oldestWaitingAt: Date.parse("2026-09-26T11:48:00Z"),
      failed: 1,
    },
    sharedChannels: {
      active: 2,
      failing: 1,
      waiting: 40,
      oldestWaitingAt: Date.parse("2026-09-26T09:00:00Z"),
    },
    scheduled: { queued: 2, held: 1, failed: 0 },
    retention: {
      enabled: true,
      lastSuccessAt: Date.parse("2026-09-26T03:00:00Z"),
      failures: 2,
    },
    backups: { enabled: false },
    connections: { sockets: 5, people: 1, appSockets: 2 },
    eventLoopDelayMs: { p50: 10.2, p99: 12.5, max: 40.1 },
    backgroundFailures: [],
  };

  it("adds sizes, queues and timings after the device's own lines", () => {
    const lines = diagnosticsReport({ ...base, workspace: busy }).split("\n");
    expect(lines.slice(lines.indexOf("Workspace status"))).toEqual([
      "Workspace status",
      "Server: v0.4.2, schema 34, up 3 h 5 min",
      "Database: 48 MB, log 4.0 MB",
      "Attachments: 300 MB of 1.0 GB",
      "Attachment removal: 0 waiting, 0 retrying, 0 set aside",
      "Free disk: 12 GB",
      "App deliveries: 3 waiting (oldest for 12 min), 1 given up",
      "App connections (Socket Mode): 2 open",
      "Shared channels: 2 shared, 1 not reaching the other server; 40 changes waiting (oldest for 3 h 0 min)",
      "Scheduled messages: 2 queued, 1 held for a retry, 0 failed",
      "History removal: last done 2026-09-26T03:00:00.000Z, 2 failures since",
      "Backups: not scheduled",
      "Connections: 5 sockets for 1 person",
      "Event loop delay: p50 10.2 ms, p99 12.5 ms, max 40.1 ms",
      "Background work: all running",
    ]);
  });

  it("sends to the desktop app for backups it keeps itself", () => {
    const workspace = { ...busy, backups: { enabled: false as const, desktop: true as const } };
    expect(diagnosticsReport({ ...base, workspace }).split("\n")).toContain(
      "Backups: set in the desktop app",
    );
  });
});

describe("the diagnostics dialog", () => {
  it("shows the whole report before copying exactly that, and nothing anyone wrote", async () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    const secret: Message = {
      id: "M_SECRET",
      channelId: "C_GENERAL",
      userId: sam.id,
      text: "The launch moves to Friday",
      seq: 1,
      createdAt: 0,
    } as Message;
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      status: "online",
      workspaceName: "Rocket Team",
      drafts: { C_GENERAL: "Do not tell anyone yet" },
      timelines: {
        C_GENERAL: { items: [secret], loaded: true, hasMore: false, hasMoreNewer: false },
      } as never,
    });
    spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue({
      app: "ownbase",
      protocolVersion: 2,
      serverVersion: "0.4.2",
      workspaceName: "Rocket Team",
      userCount: 4,
      requiresInvite: true,
      accessPolicy: "invite_only",
      workspaceCopies: false,
      iconVersion: null,
      requiresClaim: false,
    });
    const platform: Platform = {
      kind: "web",
      storage: { get: async () => null, set: async () => {} },
      notify: () => {},
    };
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <DiagnosticsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Diagnostics" });
    expect(within(dialog).getByRole("button", { name: "Copy diagnostics" })).toBeDisabled();
    const report = await within(dialog).findByLabelText("Diagnostics report");
    expect(report).toHaveTextContent("Server: v0.4.2, protocol 2");
    for (const private_ of [
      "The launch moves to Friday",
      "Do not tell anyone yet",
      "Sam Rivera",
      "Planning the launch",
      "Rocket Team",
    ]) {
      expect(report).not.toHaveTextContent(private_);
    }
    expect(await accessibilityProblems(dialog)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Copy diagnostics" }));
    expect(await navigator.clipboard.readText()).toBe(report.textContent);
    expect(within(dialog).getByRole("button", { name: "Copied" })).toBeVisible();
  });

  const info: ServerInfo = {
    app: "ownbase",
    protocolVersion: 2,
    serverVersion: "0.4.2",
    workspaceName: "Rocket Team",
    userCount: 4,
    requiresInvite: true,
    accessPolicy: "invite_only",
    workspaceCopies: false,
    iconVersion: null,
    requiresClaim: false,
  };

  function open(
    self: User,
    answer: () => Promise<WorkspaceStatus> = () => new Promise(() => {}),
    /** Runs before the dialog opens and asks for anything. */
    setup?: (client: WorkspaceClient, calls: ReturnType<typeof vi.spyOn>) => void,
    /** What the platform adds, such as the desktop app's log. */
    more: Partial<Platform> = {},
  ) {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({ self, users: { [self.id]: self }, status: "online" });
    spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue(info);
    const status = spyOnEndpoint(client.api, endpoints.workspaceStatus).mockImplementation(answer);
    const calls = spyOnEndpoint(client.api, endpoints.callLog).mockResolvedValue({ entries: [] });
    setup?.(client, calls);
    const platform: Platform = {
      kind: "web",
      storage: { get: async () => null, set: async () => {} },
      notify: () => {},
      ...more,
    };
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <DiagnosticsDialog onClose={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    return { status, calls, client };
  }

  it("adds the server's status for an admin", async () => {
    open({ ...sam, role: "admin" }, async () => ({
      serverVersion: "0.4.2",
      schemaVersion: 34,
      uptimeSeconds: 90,
      database: { bytes: 2048, walBytes: 0 },
      attachments: {
        bytes: 0,
        limitBytes: null,
        removal: { waiting: 0, retrying: 0, rejected: 0, oldestQueuedAt: null },
      },
      diskFreeBytes: null,
      deliveries: { waiting: 0, oldestWaitingAt: null, failed: 0 },
      scheduled: { queued: 0, held: 0, failed: 0 },
      retention: { enabled: false, lastSuccessAt: null, failures: 0 },
      backups: { enabled: false },
      connections: { sockets: 1, people: 1, appSockets: 0 },
      eventLoopDelayMs: null,
      backgroundFailures: [],
    }));
    const report = await screen.findByLabelText("Diagnostics report");
    expect(report).toHaveTextContent("Workspace status");
    expect(report).toHaveTextContent("Server: v0.4.2, schema 34, up 1 min");
    expect(screen.getByText(/how the server is keeping up/)).toBeVisible();
  });

  it("never asks for it for a member", async () => {
    const { status, calls } = open(sam);
    expect(await screen.findByLabelText("Diagnostics report")).not.toHaveTextContent(
      "Workspace status",
    );
    expect(status).not.toHaveBeenCalled();
    expect(calls).not.toHaveBeenCalled();
    expect(screen.queryByText(/how the server is keeping up/)).toBeNull();
  });

  it("saves exactly the report shown as a text file, named for when it was taken", async () => {
    const user = userEvent.setup();
    const blobs = new Map<string, Blob>();
    // jsdom has neither; the browser's are what the dialog uses.
    const { createObjectURL, revokeObjectURL } = URL;
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    });
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:report-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    });
    URL.revokeObjectURL = vi.fn();
    const clicks: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push({ href: this.href, download: this.download });
    });
    open(sam);
    const report = await screen.findByLabelText("Diagnostics report");
    await user.click(screen.getByRole("button", { name: "Save as file" }));

    expect(clicks).toHaveLength(1);
    const [{ href, download }] = clicks as [{ href: string; download: string }];
    expect(download).toMatch(/^ownbase-diagnostics-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.txt$/);
    const date = download.slice("ownbase-diagnostics-".length).slice(0, 10);
    expect(report).toHaveTextContent(`Taken: ${date}`);
    const blob = blobs.get(href)!;
    expect(blob.type).toBe("text/plain;charset=utf-8");
    expect(await blob.text()).toBe(report.textContent);
    expect(screen.getByRole("status")).toHaveTextContent(`Saving as ${download}.`);
  });

  it("links to the bug form with the version, place and system filled, and not the report", async () => {
    open(sam);
    const report = await screen.findByLabelText("Diagnostics report");
    const link = screen.getByRole("link", { name: "Report a problem" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    const url = new URL(link.getAttribute("href")!);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://github.com/Blazeiscoding/OwnBase/issues/new",
    );
    const serverLine = report.textContent!.split("\n").find((l) => l.startsWith("Server: "));
    expect(serverLine).toMatch(/^Server: v0\.4\.2, protocol 2/);
    expect(url.searchParams.get("version")).toBe(serverLine);
    expect(url.searchParams.get("where")).toBe("In a web browser");
    expect(url.searchParams.get("system")).toBeTruthy();
    // The workspace's address and people stay out of the link.
    expect(link.getAttribute("href")).not.toContain("127.0.0.1");
    expect(link.getAttribute("href")).not.toContain("sam");
    expect(screen.getByText(/paste the copied report/i)).toBeVisible();
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);
  });
});

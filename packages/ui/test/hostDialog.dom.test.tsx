import { describe, expect, it, vi, type Mock } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { HostDialog } from "../src/components/HostDialog.js";
import { useHostingStatus } from "../src/lib/hosting.js";
import type {
  AutoBackup,
  HostedBackup,
  HostedWorkspace,
  HostedWorkspaces,
  HostingStart,
  HostingStatus,
  Platform,
  RestoreInventory,
  StartedWorkspace,
} from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import type { AccessPolicy } from "@ownbase/protocol";

type Hosting = NonNullable<Platform["hosting"]>;

/** A listed workspace as a test names it; the rest is what a plain one has. */
type Listed = Pick<
  HostedWorkspace,
  "folder" | "name" | "port" | "lastHostedAt" | "lastBackupAt" | "running" | "missing"
> &
  Partial<HostedWorkspace>;

const stopped: HostingStatus = { running: false, phase: "stopped", backgroundAvailable: true };
const publicUrl = "https://rocket-team.trycloudflare.com";
const running: HostingStatus = {
  running: true,
  phase: "running",
  workspaceName: "Rocket Team",
  port: 8543,
  lanUrls: ["192.168.1.20:8543"],
  dataDir: "C:\\Users\\sam\\AppData\\Roaming\\OwnBase\\hosted\\rocket-team",
  backgroundAvailable: true,
  accessPolicy: "invite_only",
};

/**
 * The desktop app's hosting, with a status that changes underneath the
 * dialog: as in the app, every change is pushed, and no call returns it.
 */
function fakeHosting(
  initial: HostingStatus,
  hosted?: { workspaces: Listed[]; unreadable: string[] },
) {
  let current = initial;
  const listeners = new Set<(status: HostingStatus) => void>();
  const change = (next: HostingStatus) => {
    current = next;
    listeners.forEach((listener) => listener(next));
  };
  const listed = () => ({
    unreadable: hosted?.unreadable ?? [],
    workspaces: (hosted?.workspaces ?? []).map((w): HostedWorkspace => ({
      startsOnLaunch: false,
      autoBackup: null,
      autoBackupError: null,
      restored: false,
      iconVersion: null,
      ...w,
    })),
  });
  const hosting = {
    status: vi.fn(async () => current),
    subscribe: (listener: (status: HostingStatus) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: vi.fn(async (request: HostingStart): Promise<StartedWorkspace> => {
      const folder = "folder" in request ? request.folder : "rocket-team";
      const workspaceName =
        "folder" in request
          ? listed().workspaces.find((w) => w.folder === request.folder)!.name
          : request.workspaceName;
      change({ ...running, workspaceName, folder });
      return { folder, workspaceName, port: running.port! };
    }),
    stop: vi.fn(async () => change(stopped)),
    openToAll: vi.fn(async (accessPolicy: AccessPolicy) =>
      change({
        ...current,
        openToAll: { phase: "open", url: publicUrl },
        tunnelAvailable: true,
        accessPolicy,
      }),
    ),
    endOpenToAll: vi.fn(async () => {
      const { openToAll: _closed, ...rest } = current;
      change({ ...rest, openToAllError: undefined });
    }),
    setAccessPolicy: vi.fn(async (accessPolicy: AccessPolicy) =>
      change({ ...current, accessPolicy }),
    ),
    // The main process validates and saves; here it simply takes what it is given.
    setPublicAddress: vi.fn(async (address: string) =>
      change({
        ...current,
        publicAddress: address || undefined,
        publicAddressSetting: address || undefined,
        accessPolicy: "invite_only",
        openToAllError: undefined,
      }),
    ),
    installCloudflared: vi.fn(async () => {}),
    relay: {
      get: vi.fn(async () => ({ kind: "none" as const })),
      set: vi.fn(async () => ({ kind: "none" as const })),
      test: vi.fn(async () => []),
    },
    lastHosted: vi.fn(async () => null),
    // Takes a list as a test names it, filling in the rest.
    list: vi.fn(async () => listed()) as Mock<
      () => Promise<{ workspaces: Listed[]; unreadable: string[] }>
    > &
      (() => Promise<HostedWorkspaces>),
    backup: vi.fn(async (folder: string): Promise<{ path: string; at: number } | null> => ({
      path: `/backups/${folder}-2026-09-25T10-00-00`,
      at: Date.now(),
    })),
    forget: vi.fn(async (_folder: string) => {}),
    rename: vi.fn(async (folder: string, name: string) => ({ folder, name: name.trim() })),
    openFolder: vi.fn(async (_folder: string) => {}),
    icon: vi.fn(async (_folder: string): Promise<string | null> => null),
    setStartOnLaunch: vi.fn(async (_folder: string | null) => {}),
    setReopenPublicOnLaunch: vi.fn(async (_reopen: boolean) => {}),
    dismissLaunchError: vi.fn(async () => {}),
    setPort: vi.fn(async (_folder: string, _port: number) => {}),
    setAutoBackup: vi.fn(
      async (
        _folder: string,
        schedule: { everyDays: 1 | 7; keep: number } | null,
        _chooseFolder: boolean,
      ): Promise<AutoBackup | null | undefined> =>
        schedule ? { destination: "D:\\Backups", ...schedule } : null,
    ),
    retryBackups: vi.fn(async () => {}),
    openAtLogin: null as {
      get: Mock<() => Promise<boolean>>;
      set: Mock<(open: boolean) => Promise<boolean>>;
    } | null,
    restore: vi.fn(
      async (): Promise<{
        folder: string;
        name: string;
        inventory: RestoreInventory | null;
      } | null> => ({
        folder: "w-restored",
        name: "Rocket Team",
        inventory: {
          appAddresses: [{ origin: "https://bot.example", uses: ["events"] }],
          scheduled: { waiting: 1, earliestAt: null },
          undeliveredEvents: 0,
          sessions: 2,
        },
      }),
    ),
    backups: vi.fn(async (_folder: string): Promise<HostedBackup[]> => []),
    restoreOver: vi.fn(
      async (
        folder: string,
        _backup: string | null,
      ): Promise<{
        folder: string;
        name: string;
        setAside: string | null;
        inventory: RestoreInventory | null;
      } | null> => ({ folder, name: "Rocket Team", setAside: null, inventory: null }),
    ),
  } satisfies Hosting;
  /** A change made somewhere else, such as the tray, arriving while the dialog is open. */
  const push = (next: HostingStatus) => act(() => change(next));
  return { hosting, push };
}

/** Opens one section of a running workspace's management. */
async function showSection(name: "Overview" | "Share on the internet" | "Backups" | "Advanced") {
  await userEvent.setup().click(await screen.findByRole("tab", { name }));
}

/** Holds the status the way the app does, above a dialog that may not be open yet. */
function Harness(props: {
  hosting: Hosting;
  open?: boolean;
  viewingHosted?: boolean;
  onStarted?: (started: { port: number }) => void;
  onClose?: () => void;
  onInvite?: () => void;
  initialSection?: "internet";
}) {
  const state = useHostingStatus(props.hosting);
  return (
    <>
      <output>{state.status ? "status known" : "status unknown"}</output>
      {props.open !== false && (
        <HostDialog
          hosting={props.hosting}
          state={state}
          viewingHosted={props.viewingHosted}
          onInvite={props.onInvite}
          initialSection={props.initialSection}
          onClose={props.onClose ?? (() => {})}
          onStarted={props.onStarted ?? (() => {})}
        />
      )}
    </>
  );
}

describe("hosting a workspace from the host dialog", () => {
  it("asks for a name, and starts hosting under it", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped);
    const onStarted = vi.fn();
    render(<Harness hosting={hosting} onStarted={onStarted} />);

    const name = await screen.findByRole("textbox", { name: "Workspace name" });
    const start = screen.getByRole("button", { name: "Start hosting" });
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);
    // The button stays usable and says what is missing, rather than refusing silently.
    await user.click(start);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Name the workspace first, such as Rocket Team.",
    );
    expect(name).toHaveFocus();
    expect(hosting.start).not.toHaveBeenCalled();
    await user.type(name, "  Rocket Team ");
    await user.click(start);

    expect(hosting.start).toHaveBeenCalledWith({ workspaceName: "Rocket Team" });
    await waitFor(() =>
      expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ port: 8543 })),
    );
  });

  it("lists the workspaces hosted here, and starts one by its entry rather than its name", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, {
      workspaces: [
        {
          folder: "w-2",
          name: "Team-A",
          port: 8544,
          lastHostedAt: 2,
          lastBackupAt: null,
          running: false,
          missing: false,
        },
        {
          folder: "team-a",
          name: "Team A",
          port: 8543,
          lastHostedAt: 1,
          lastBackupAt: null,
          running: false,
          missing: false,
        },
        {
          folder: "gone",
          name: "Old Club",
          port: 8545,
          lastHostedAt: 0,
          lastBackupAt: null,
          running: false,
          missing: true,
        },
      ],
      unreadable: ["broken"],
    });
    render(<Harness hosting={hosting} />);

    const list = await screen.findByRole("region", { name: "Hosted on this computer" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("Team-APort 8544"),
      // The usual port goes unsaid.
      expect.not.stringContaining("Port 8543"),
      expect.stringContaining("Old ClubIts folder is missing"),
    ]);
    expect(
      within(list).getByRole("button", { name: "Remove Old Club from the list" }),
    ).toBeEnabled();
    expect(list).toHaveTextContent("Could not read the workspace in the folder broken");
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);

    await user.click(within(list).getByRole("button", { name: "Start hosting Team A" }));
    expect(hosting.start).toHaveBeenCalledWith({ folder: "team-a" });
  });

  it("backs up a listed workspace, says where it went, and when it last was", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, {
      workspaces: [
        {
          folder: "team-a",
          name: "Team A",
          port: 8543,
          lastHostedAt: 1,
          lastBackupAt: null,
          running: false,
          missing: false,
        },
      ],
      unreadable: [],
    });
    render(<Harness hosting={hosting} />);
    const list = await screen.findByRole("region", { name: "Hosted on this computer" });
    expect(list).toHaveTextContent("Not backed up yet");
    expect(list).not.toHaveTextContent("Port 8543");

    hosting.list.mockResolvedValueOnce({
      workspaces: [
        {
          folder: "team-a",
          name: "Team A",
          port: 8543,
          lastHostedAt: 1,
          lastBackupAt: Date.now(),
          running: false,
          missing: false,
        },
      ],
      unreadable: [],
    });
    await user.click(within(list).getByRole("button", { name: "Back up Team A" }));
    expect(hosting.backup).toHaveBeenCalledWith("team-a");
    expect(
      await screen.findByText("Backed up Team A to /backups/team-a-2026-09-25T10-00-00"),
    ).toHaveAttribute("role", "status");
    await waitFor(() => expect(list).toHaveTextContent(/Backed up today, /));
  });

  it("says why a backup did not finish, and nothing when no folder was chosen", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, {
      workspaces: [
        {
          folder: "team-a",
          name: "Team A",
          port: 8543,
          lastHostedAt: 1,
          lastBackupAt: null,
          running: false,
          missing: false,
        },
      ],
      unreadable: [],
    });
    hosting.backup!.mockResolvedValueOnce(null);
    hosting.backup!.mockRejectedValueOnce(new Error("There is not enough free space there."));
    render(<Harness hosting={hosting} />);
    const button = await screen.findByRole("button", { name: "Back up Team A" });
    await user.click(button);
    expect(within(screen.getByRole("dialog")).queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The backup of Team A did not finish. There is not enough free space there.",
    );
  });

  it("restores a backup into the list without starting it, or says why it did not", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, { workspaces: [], unreadable: [] });
    hosting.restore!.mockResolvedValueOnce(null);
    hosting.restore!.mockRejectedValueOnce(
      new Error(
        "Rocket Team is already hosted on this computer, so this backup was not restored over it.",
      ),
    );
    render(<Harness hosting={hosting} />);
    const restore = await screen.findByRole("button", { name: "Restore from a backup…" });

    // No folder chosen: nothing to say.
    await user.click(restore);
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();

    await user.click(restore);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The backup was not restored. Rocket Team is already hosted on this computer",
    );

    const listReads = hosting.list.mock.calls.length;
    await user.click(restore);
    const note = await screen.findByText(/^Restored Rocket Team\. Until you put it back in use/);
    expect(note).toHaveAttribute("role", "status");
    expect(note).toHaveTextContent(
      "Once back in use, it will accept 2 earlier sign-ins, send 1 waiting scheduled message, deliver 0 waiting app events and call apps at https://bot.example.",
    );
    expect(hosting.start).not.toHaveBeenCalled();
    await waitFor(() => expect(hosting.list.mock.calls.length).toBeGreaterThan(listReads));
  });

  it("keeps the name, and says what went wrong, when hosting cannot start", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped);
    hosting.start.mockRejectedValueOnce(
      new Error(
        "Port 9000 is already in use on this computer. Choose another, or leave the port empty to use one that is free.",
      ),
    );
    const onStarted = vi.fn();
    render(<Harness hosting={hosting} onStarted={onStarted} />);

    const name = await screen.findByRole("textbox", { name: "Workspace name" });
    await user.type(name, "Rocket Team");
    await user.click(screen.getByRole("button", { name: "Start hosting" }));

    // The desktop app's own words, which say what to do about it.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Port 9000 is already in use on this computer. Choose another, or leave the port empty to use one that is free.",
    );
    expect(name).toHaveValue("Rocket Team");
    expect(screen.getByRole("button", { name: "Start hosting" })).toBeEnabled();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it("says where teammates connect, and what closing the window does, while hosting", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(running);
    render(<Harness hosting={hosting} />);

    // It opens on the overview: the workspace, live, and where to reach it.
    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(within(dialog).getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByText("Rocket Team")).toBeVisible();
    expect(within(dialog).getByText("Live")).toBeVisible();
    expect(within(dialog).getByText("192.168.1.20:8543")).toBeVisible();
    // A phone's camera opens a whole address.
    expect(
      within(dialog).getByRole("img", { name: "QR code for http://192.168.1.20:8543" }),
    ).toBeVisible();
    expect(
      within(dialog).getByText(/keeps the workspace running in the system tray/),
    ).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    const copy = within(dialog).getByRole("button", { name: "Copy" });
    expect(copy).toHaveAccessibleDescription("192.168.1.20:8543");
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("192.168.1.20:8543");
    expect(within(dialog).getByRole("button", { name: "Copied" })).toBeVisible();

    // Its folder and port are kept for later.
    expect(within(dialog).queryByText(running.dataDir!)).toBeNull();
    await showSection("Advanced");
    expect(within(dialog).getByText("8543")).toBeVisible();
    expect(within(dialog).getByText(running.dataDir!)).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
    // Stopping stays in sight from every section.
    expect(within(dialog).getByRole("button", { name: "Stop hosting" })).toBeEnabled();
  });

  it("opens, copies, secures, and closes a public Cloudflare address", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting({ ...running, tunnelAvailable: true });
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    const rule = (name: RegExp) =>
      within(within(dialog).getByRole("group", { name: "Who can join" })).getByRole("radio", {
        name,
      });
    expect(rule(/People with an invite/)).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "Get a public link" }));
    expect(hosting.openToAll).toHaveBeenCalledWith("invite_only");
    expect(await within(dialog).findByRole("link", { name: publicUrl })).toHaveAttribute(
      "href",
      publicUrl,
    );
    expect(within(dialog).getByText("Public")).toBeVisible();
    // The workspace is not on screen here, so the dialog says where to make one.
    expect(within(dialog).getByText(/This address alone will not let anyone in/)).toBeVisible();
    expect(within(dialog).getByText(/choose Invite people from its menu/)).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Get an invite link" })).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Copy address" }));
    expect(await navigator.clipboard.readText()).toBe(publicUrl);
    expect(within(dialog).getByRole("button", { name: "Copied" })).toBeVisible();

    await user.click(rule(/Anyone who creates an account/));
    expect(hosting.setAccessPolicy).toHaveBeenCalledWith("account_required");
    await waitFor(() => expect(rule(/Anyone who creates an account/)).toBeChecked());
    expect(
      within(dialog).getByText(/Anyone with this address can create an account/),
    ).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Close public link" }));
    expect(hosting.endOpenToAll).toHaveBeenCalledOnce();
    expect(await within(dialog).findByRole("button", { name: "Get a public link" })).toBeEnabled();
    expect(within(dialog).queryByRole("link", { name: publicUrl })).not.toBeInTheDocument();
  });

  it("chooses who can join with the cards Workspace settings uses, before and after opening", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting({
      ...running,
      tunnelAvailable: true,
      accessPolicy: "account_required",
    });
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");
    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    const group = () => within(dialog).getByRole("group", { name: "Who can join" });
    const rule = (name: RegExp) => within(group()).getByRole("radio", { name });
    // Before opening, invites are asked for, and guests are a choice to make.
    expect(rule(/People with an invite/)).toBeChecked();
    expect(group()).toHaveAccessibleDescription(/once the link is open/);
    await user.click(rule(/Anyone, guests included/));
    expect(rule(/Anyone, guests included/)).toBeChecked();
    expect(hosting.setAccessPolicy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Get a public link" }));
    expect(hosting.openToAll).toHaveBeenCalledWith("guest_allowed");
    await within(dialog).findByRole("link", { name: publicUrl });
    expect(rule(/Anyone, guests included/)).toBeChecked();
    expect(group()).toHaveAccessibleDescription(/A change applies right away/);
    expect(within(dialog).getByText(/join as a guest for a day/)).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    // Once open, a choice is the workspace's at once; signing guests out is asked first.
    await user.click(rule(/People with an invite/));
    const ask = await screen.findByRole("dialog", { name: "Sign every guest out?" });
    expect(hosting.setAccessPolicy).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole("button", { name: "Sign guests out" }));
    expect(hosting.setAccessPolicy).toHaveBeenCalledWith("invite_only");
    await waitFor(() => expect(rule(/People with an invite/)).toBeChecked());
    await user.click(rule(/Anyone who creates an account/));
    expect(hosting.setAccessPolicy).toHaveBeenLastCalledWith("account_required");
    await waitFor(() => expect(rule(/Anyone who creates an account/)).toBeChecked());
  });

  it("installs cloudflared with winget, then moves on to Open to all", async () => {
    const user = userEvent.setup();
    const missing: HostingStatus = {
      ...running,
      tunnelAvailable: false,
      cloudflaredInstall: { via: "winget" },
    };
    const { hosting, push } = fakeHosting(missing);
    let finish!: () => void;
    const installCloudflared = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            push({ ...running, tunnelAvailable: true });
            resolve();
          };
        }),
    );
    render(<Harness hosting={{ ...hosting, installCloudflared }} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    const install = within(dialog).getByRole("button", { name: "Install cloudflared" });
    expect(within(dialog).getByText(/installs it with winget/)).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    await user.click(install);
    expect(installCloudflared).toHaveBeenCalledTimes(1);
    // The button stays where it was, so focus does too, and pressing it again does nothing.
    expect(install).toHaveTextContent("Installing cloudflared…");
    expect(install).toHaveAttribute("aria-disabled", "true");
    expect(install).toHaveFocus();
    expect(within(dialog).getByText(/Installing with winget/)).toBeVisible();
    await user.click(install);
    expect(installCloudflared).toHaveBeenCalledTimes(1);

    act(() => finish());
    const open = await within(dialog).findByRole("button", { name: "Get a public link" });
    expect(open).toHaveFocus();
    expect(within(dialog).queryByRole("button", { name: /Install cloudflared/ })).toBeNull();
  });

  it("says why cloudflared could not be installed, and lets it be tried again", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting({
      ...running,
      tunnelAvailable: false,
      cloudflaredInstall: { via: "download" },
    });
    const installCloudflared = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new Error(
          "OwnBase could not reach Cloudflare's releases on GitHub. Check this computer's internet connection, then try again.",
        ),
      );
    render(<Harness hosting={{ ...hosting, installCloudflared }} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(within(dialog).getByText(/downloads it from Cloudflare's page on GitHub/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Install cloudflared" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "OwnBase could not reach Cloudflare's releases on GitHub.",
    );
    const again = within(dialog).getByRole("button", { name: "Install cloudflared" });
    expect(again).not.toHaveAttribute("aria-disabled");
    expect(within(dialog).getByRole("button", { name: "Check again" })).toBeVisible();
  });

  it("keeps hosting and reports an error when opening the public address fails", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting({ ...running, tunnelAvailable: true });
    hosting.openToAll.mockRejectedValueOnce(new Error("cloudflared could not reach the edge"));
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    await user.click(within(dialog).getByRole("button", { name: "Get a public link" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/public link did not open/);
    expect(screen.getByRole("dialog", { name: "Workspace is live" })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: "Get a public link" })).toBeEnabled();
    expect(hosting.stop).not.toHaveBeenCalled();
  });

  it("stops at once, since the button already says what it does", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(running);
    render(<Harness hosting={hosting} />);

    await user.click(await screen.findByRole("button", { name: "Stop hosting" }));
    expect(hosting.stop).toHaveBeenCalledOnce();
    const stopped = await screen.findByRole("dialog", { name: "Host a workspace" });
    expect(screen.queryByText(/Teammates will be disconnected/)).not.toBeInTheDocument();
    // The button left with the running view. Focus must stay inside rather
    // than falling back to the page behind the modal.
    await waitFor(() => expect(stopped).toContainElement(document.activeElement as HTMLElement));
  });
});

describe("renaming a hosted workspace and opening its folder", () => {
  const teamA = {
    folder: "team-a",
    name: "Team A",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
  };

  it("renames a listed workspace in place, and hands focus back to Rename", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, { workspaces: [teamA], unreadable: [] });
    render(<Harness hosting={hosting} />);
    const list = await screen.findByRole("region", { name: "Hosted on this computer" });

    await user.click(within(list).getByRole("button", { name: "Rename Team A" }));
    let field = within(list).getByRole("textbox", { name: "New name for Team A" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("Team A");
    // Never off: saved with the name it has, there is nothing to save, so the form closes.
    let save = within(list).getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute("aria-disabled");
    await user.click(save);
    expect(hosting.rename).not.toHaveBeenCalled();
    expect(within(list).queryByRole("textbox", { name: /New name for/ })).toBeNull();
    expect(within(list).getByRole("button", { name: "Rename Team A" })).toHaveFocus();

    // A name that is only spaces is none at all: it says so beside the field.
    await user.click(within(list).getByRole("button", { name: "Rename Team A" }));
    field = within(list).getByRole("textbox", { name: "New name for Team A" });
    save = within(list).getByRole("button", { name: "Save" });
    await user.clear(field);
    await user.type(field, "   ");
    await user.click(save);
    expect(hosting.rename).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Give the workspace a name.");
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);

    hosting.list.mockResolvedValue({
      workspaces: [{ ...teamA, name: "Blue Team" }],
      unreadable: [],
    });
    await user.clear(field);
    await user.type(field, " Blue Team {Enter}");
    expect(hosting.rename).toHaveBeenCalledWith("team-a", " Blue Team ");
    expect(await screen.findByText("Renamed Team A to Blue Team.")).toHaveAttribute(
      "role",
      "status",
    );
    const renamed = await within(list).findByRole("button", { name: "Rename Blue Team" });
    expect(renamed).toHaveFocus();
    // The folder stays what it was: starting it still names the folder.
    await user.click(within(list).getByRole("button", { name: "Start hosting Blue Team" }));
    expect(hosting.start).toHaveBeenCalledWith({ folder: "team-a" });
  });

  it("opens a workspace's folder, and says when it could not", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, { workspaces: [teamA], unreadable: [] });
    render(<Harness hosting={hosting} />);
    const open = await screen.findByRole("button", { name: "Open folder for Team A" });
    await user.click(open);
    expect(hosting.openFolder).toHaveBeenCalledWith("team-a");
    expect(screen.queryByRole("alert")).toBeNull();

    hosting.openFolder!.mockRejectedValueOnce(new Error("The folder that held Team A is missing."));
    await user.click(open);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The folder that held Team A is missing.",
    );
  });
});

describe("starting with the computer", () => {
  const teamA = {
    folder: "team-a",
    name: "Rocket Team",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
  };

  function withLaunch(initial: HostingStatus, atLogin: boolean | null = false) {
    const fake = fakeHosting(initial, {
      workspaces: [{ ...teamA, running: initial.running }],
      unreadable: [],
    });
    const { hosting } = fake;
    let login = atLogin ?? false;
    hosting.setStartOnLaunch.mockImplementation(async (folder: string | null) => {
      fake.push({ ...initial, startsOnLaunch: folder === "team-a" });
    });
    // Null where this copy of the app cannot open at sign-in.
    hosting.openAtLogin =
      atLogin === null
        ? null
        : { get: vi.fn(async () => login), set: vi.fn(async (open: boolean) => (login = open)) };
    return { hosting, push: fake.push };
  }

  it("starts the running workspace with OwnBase, and opens OwnBase at sign-in, when asked", async () => {
    const user = userEvent.setup();
    const { hosting } = withLaunch({ ...running, folder: "team-a" });
    render(<Harness hosting={hosting} />);
    await showSection("Advanced");
    const group = await screen.findByRole("group", { name: "When this computer starts" });
    const start = within(group).getByRole("checkbox", {
      name: "Start hosting Rocket Team when OwnBase opens",
    });
    const login = await within(group).findByRole("checkbox", {
      name: "Open OwnBase when you sign in to this computer",
    });
    expect(start).not.toBeChecked();
    expect(login).not.toBeChecked();
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);

    await user.click(start);
    expect(hosting.setStartOnLaunch).toHaveBeenCalledWith("team-a");
    await waitFor(() => expect(start).toBeChecked());
    await user.click(login);
    expect(hosting.openAtLogin!.set).toHaveBeenCalledWith(true);
    await waitFor(() => expect(login).toBeChecked());
    expect(group).toHaveTextContent(/With both on, Rocket Team comes back by itself/);

    await user.click(start);
    expect(hosting.setStartOnLaunch).toHaveBeenLastCalledWith(null);
    await waitFor(() => expect(start).not.toBeChecked());
  });
});

describe("what did not happen when OwnBase opened, while hosting runs", () => {
  const launched: HostingStatus = {
    ...running,
    folder: "team-a",
    tunnelAvailable: true,
    publicAddress: "https://team.example.org",
    publicAddressManaged: true,
    launchError:
      "Rocket Team started on this network, but https://team.example.org was not reopened. The address did not reach this workspace.",
    launchErrorPart: "public-address",
    launchErrorFolder: "team-a",
  };

  it("says so beside the running workspace and offers to try again", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(launched);
    render(<Harness hosting={hosting} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/was not reopened/);
    // Hosting on this network is still what the dialog shows it doing.
    expect(screen.getByText("192.168.1.20:8543")).toBeInTheDocument();

    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(hosting.openToAll).toHaveBeenCalledWith("invite_only");
  });
});

describe("a workspace restored from a backup", () => {
  const restored = {
    folder: "w-restored",
    name: "Rocket Team",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
    restored: true,
  };

  it("is only looked inside until it is put back in use on purpose", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, { workspaces: [restored], unreadable: [] });
    render(<Harness hosting={hosting} />);
    const list = await screen.findByRole("region", { name: "Hosted on this computer" });
    expect(list).toHaveTextContent("Restored, not in use yet");
    expect(within(list).queryByRole("button", { name: "Start hosting Rocket Team" })).toBeNull();

    await user.click(within(list).getByRole("button", { name: "Put Rocket Team back in use" }));
    const question = within(list).getByRole("region", { name: "Put Rocket Team back in use?" });
    expect(question).toHaveTextContent(/sends the messages it had waiting, calls its apps again/);
    await user.click(within(question).getByRole("button", { name: "Not yet" }));
    expect(within(list).queryByRole("region", { name: /back in use\?/ })).toBeNull();

    await user.click(within(list).getByRole("button", { name: "Put Rocket Team back in use" }));
    await user.click(within(list).getByRole("button", { name: /^Put back in use$/ }));
    expect(hosting.start).toHaveBeenLastCalledWith({ folder: "w-restored", activate: true });
  });

  it("says it is being looked inside, and offers no public address meanwhile", async () => {
    const { hosting } = fakeHosting({ ...running, isolated: true, workspaceName: "Rocket Team" });
    render(<Harness hosting={hosting} />);
    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(within(dialog).getByText(/You are looking inside Rocket Team/)).toHaveAttribute(
      "role",
      "status",
    );
    expect(within(dialog).queryByRole("heading", { name: "Public link" })).toBeNull();
    expect(within(dialog).queryByRole("tab", { name: "Share on the internet" })).toBeNull();
    // Only this computer reaches it, so it gives no address to share.
    expect(within(dialog).queryByText("192.168.1.20:8543")).toBeNull();
    expect(within(dialog).queryByRole("img", { name: /^QR code/ })).toBeNull();
    expect(within(dialog).getByText("Only on this computer")).toBeVisible();
  });
});

describe("starting with the computer, while nothing is running", () => {
  const teamA = {
    folder: "team-a",
    name: "Rocket Team",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
  };

  function stoppedWith(startsOnLaunch: boolean, launchError: string, atLogin: boolean) {
    const fake = fakeHosting(
      { ...stopped, launchError },
      { workspaces: [{ ...teamA, startsOnLaunch }], unreadable: [] },
    );
    const { hosting } = fake;
    let login = atLogin;
    hosting.openAtLogin = {
      get: vi.fn(async () => login),
      set: vi.fn(async (open: boolean) => (login = open)),
    };
    return hosting;
  }

  it("takes a workspace that failed to start off starting with OwnBase, and OwnBase off sign-in", async () => {
    const user = userEvent.setup();
    const hosting = stoppedWith(
      true,
      "OwnBase did not start hosting Rocket Team when it opened. Its database is unreadable.",
      true,
    );
    render(<Harness hosting={hosting} />);
    const section = await screen.findByRole("region", { name: "When this computer starts" });
    expect(section).toHaveTextContent("Rocket Team starts hosting when OwnBase opens.");
    await user.click(
      within(section).getByRole("button", { name: "Don’t start Rocket Team with OwnBase" }),
    );
    expect(hosting.setStartOnLaunch).toHaveBeenCalledWith(null);

    const login = await within(section).findByRole("checkbox", {
      name: "Open OwnBase when you sign in to this computer",
    });
    expect(login).toBeChecked();
    await user.click(login);
    expect(hosting.openAtLogin!.set).toHaveBeenCalledWith(false);
    await waitFor(() => expect(login).not.toBeChecked());
    // Still listed, and still startable.
    const list = screen.getByRole("region", { name: "Hosted on this computer" });
    expect(within(list).getByRole("button", { name: "Start hosting Rocket Team" })).toBeVisible();
  });
});

describe("who is connected, and which port", () => {
  const teamA = {
    folder: "team-a",
    name: "Team A",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
  };

  it("says how many people are connected, as that changes", async () => {
    const { hosting, push } = fakeHosting({ ...running, connected: 3 });
    render(<Harness hosting={hosting} />);
    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(dialog).toHaveTextContent("Connected now: 3 people");
    push({ ...running, connected: 1 });
    expect(dialog).toHaveTextContent("Connected now: 1 person");
    push({ ...running, connected: 0 });
    expect(dialog).toHaveTextContent("Connected now: nobody");
  });

  it("changes a listed workspace's port in place, and hands focus back", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting(stopped, { workspaces: [teamA], unreadable: [] });
    render(<Harness hosting={hosting} />);
    const list = await screen.findByRole("region", { name: "Hosted on this computer" });
    await user.click(within(list).getByRole("button", { name: "Change port for Team A" }));
    let field = within(list).getByRole("textbox", { name: "New port for Team A" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("8543");
    // Never off: saved with the port it has, there is nothing to save, so the form closes.
    const save = within(list).getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    await user.click(save);
    expect(hosting.setPort).not.toHaveBeenCalled();
    expect(within(list).queryByRole("textbox", { name: "New port for Team A" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Change port for Team A" })).toHaveFocus();

    await user.click(within(list).getByRole("button", { name: "Change port for Team A" }));
    field = within(list).getByRole("textbox", { name: "New port for Team A" });
    await user.clear(field);
    await user.type(field, "port");
    await user.click(within(list).getByRole("button", { name: "Save" }));
    expect(within(list).getByRole("alert")).toHaveTextContent("Choose a port from 1 to 65535.");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
    expect(hosting.setPort).not.toHaveBeenCalled();

    hosting.list.mockResolvedValue({ workspaces: [{ ...teamA, port: 9100 }], unreadable: [] });
    await user.clear(field);
    await user.type(field, "9100{Enter}");
    expect(hosting.setPort).toHaveBeenCalledWith("team-a", 9100);
    expect(await screen.findByText("Team A will start on port 9100.")).toHaveAttribute(
      "role",
      "status",
    );
    await waitFor(() =>
      expect(within(list).getByRole("button", { name: "Change port for Team A" })).toHaveFocus(),
    );
    expect(list).toHaveTextContent("Port 9100");
  });
});

describe("automatic backups", () => {
  const rocket = {
    folder: "team-a",
    name: "Rocket Team",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: true,
    missing: false,
  };

  function scheduled(autoBackup: AutoBackup | null, autoBackupError: string | null = null) {
    return fakeHosting(
      { ...running, folder: "team-a" },
      { workspaces: [{ ...rocket, autoBackup, autoBackupError }], unreadable: [] },
    );
  }

  it("turns them on in a folder the system asks for, and says where", async () => {
    const user = userEvent.setup();
    const { hosting } = scheduled(null);
    render(<Harness hosting={hosting} />);
    await showSection("Backups");
    const group = await screen.findByRole("group", { name: "Automatic backups" });
    expect(group).toHaveTextContent(/OwnBase can back up Rocket Team every day/);
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);

    hosting.list.mockResolvedValue({
      workspaces: [
        { ...rocket, autoBackup: { destination: "D:\\Backups", everyDays: 1, keep: 7 } },
      ],
      unreadable: [],
    });
    await user.click(within(group).getByRole("button", { name: "Back up automatically…" }));
    expect(hosting.setAutoBackup).toHaveBeenCalledWith("team-a", { everyDays: 1, keep: 7 }, true);
    expect(
      await screen.findByText("Rocket Team will be backed up every day into D:\\Backups."),
    ).toHaveAttribute("role", "status");
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Automatic backups" })).toHaveTextContent(
        "OwnBase backs up Rocket Team every day to D:\\Backups and keeps the newest 7.",
      ),
    );
  });

  it("tries a failed backup again on Try again, and shows how it went (OPS-02)", async () => {
    const user = userEvent.setup();
    const failing = { destination: "D:\\Backups", everyDays: 1 as const, keep: 7 };
    const { hosting } = scheduled(
      { ...failing, failure: { kind: "destination" } },
      "The scheduled backup of Rocket Team did not finish. The folder D:\\Backups cannot be reached.",
    );
    const done = Date.now();
    hosting.retryBackups!.mockImplementationOnce(async () => {
      hosting.list.mockResolvedValue({
        workspaces: [
          { ...rocket, autoBackup: { ...failing, lastAt: done }, autoBackupError: null },
        ],
        unreadable: [],
      });
    });
    render(<Harness hosting={hosting} />);
    await showSection("Backups");
    const group = await screen.findByRole("group", { name: "Automatic backups" });
    expect(within(group).queryByText(/Last backed up there/)).toBeNull();
    await user.click(within(group).getByRole("button", { name: "Try again" }));
    expect(hosting.retryBackups).toHaveBeenCalledOnce();
    await waitFor(() => expect(within(group).queryByRole("alert")).toBeNull());
    expect(within(group).getByText(/^Last backed up there today, /)).toBeVisible();
    expect(within(group).queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("a stable public address configured for the desktop app", () => {
  const configured = "https://chat.example.org";

  it("offers the configured address, and where to route it, instead of a temporary one", async () => {
    const { hosting } = fakeHosting({
      ...running,
      tunnelAvailable: true,
      publicAddress: configured,
    });
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(within(dialog).getByText(configured)).toBeVisible();
    expect(within(dialog).getByText("http://127.0.0.1:8543")).toBeVisible();
    expect(within(dialog).queryByText(/Create a temporary HTTPS address/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Get a public link" })).toBeEnabled();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("an address the host already has", () => {
  const funnel = "https://box.tail1234.ts.net";
  /** The address's own Save, apart from the relay's beside it. */
  const addressSave = (dialog: HTMLElement) =>
    within(within(dialog).getByLabelText("Your own address").closest("form")!).getByRole("button", {
      name: "Save",
    });

  it("takes one, trims it, and publishes it as the workspace's own", async () => {
    const user = userEvent.setup();
    const { hosting } = fakeHosting({ ...running, tunnelAvailable: true });
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    const address = within(dialog).getByLabelText("Your own address");
    const save = addressSave(dialog);
    // Never off: sent empty with none saved, it asks for one beside the field.
    expect(save).toBeEnabled();
    await user.click(save);
    expect(hosting.setPublicAddress).not.toHaveBeenCalled();
    expect(address).toHaveFocus();
    expect(address).toHaveAttribute("aria-invalid", "true");
    expect(address).toHaveAccessibleDescription(/Enter the address, such as/);

    await user.type(address, `  ${funnel}  {Enter}`);

    expect(hosting.setPublicAddress).toHaveBeenCalledWith(funnel);
    expect(await within(dialog).findByText(funnel)).toBeVisible();
    // Nothing here is Cloudflare's, so it must not tell them to route it there.
    expect(within(dialog).getByText(/Send this address to/)).toBeVisible();
    expect(within(dialog).queryByText(/In Cloudflare, route/)).not.toBeInTheDocument();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("warns that an external carrier can already expose the workspace", async () => {
    const { hosting } = fakeHosting({
      ...running,
      tunnelAvailable: true,
      publicAddress: funnel,
      publicAddressSetting: funnel,
      accessPolicy: "invite_only",
    });
    render(<Harness hosting={hosting} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    expect(within(dialog).getByText(/may already let people reach the workspace/)).toBeVisible();
    expect(within(dialog).getByText(/turn off that tunnel or proxy yourself/)).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /People with an invite/ })).toBeChecked();
  });
});

describe("a relay for calls from other networks", () => {
  it("is offered beside the running workspace, where the public link is", async () => {
    const { hosting } = fakeHosting({ ...running, tunnelAvailable: true });
    const relay = {
      get: vi.fn(async () => ({ kind: "none" as const })),
      set: vi.fn(),
      test: vi.fn(),
    };
    render(<Harness hosting={{ ...hosting, relay }} />);
    await showSection("Share on the internet");

    const dialog = await screen.findByRole("dialog", { name: "Workspace is live" });
    const card = await within(dialog).findByRole("region", { name: "Calls from other networks" });
    expect(await within(card).findByRole("radio", { name: "No relay" })).toBeChecked();
    expect(relay.get).toHaveBeenCalledTimes(1);
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("earlier copies of a stopped workspace", () => {
  const workspace = {
    folder: "rocket-team",
    name: "Rocket Team",
    port: 8543,
    lastHostedAt: 1,
    lastBackupAt: null,
    running: false,
    missing: false,
  };
  const newer: HostedBackup = {
    name: "rocket-team-2026-03-02T09-00-00",
    at: Date.UTC(2026, 2, 2, 9),
    bytes: 2 * 1024 * 1024,
    damaged: false,
  };
  const damaged: HostedBackup = {
    name: "rocket-team-2026-03-01T09-00-00",
    at: Date.UTC(2026, 2, 1, 9),
    bytes: null,
    damaged: true,
  };

  function withCopies(
    restoreOver: Hosting["restoreOver"],
    running = false,
  ): ReturnType<typeof fakeHosting> & { backups: ReturnType<typeof vi.fn> } {
    const fake = fakeHosting(stopped, {
      workspaces: [{ ...workspace, running }],
      unreadable: [],
    });
    const backups = vi.fn(async () => [newer, damaged]);
    Object.assign(fake.hosting, { backups, restoreOver });
    return { ...fake, backups };
  }

  it("lists them, asks before restoring one, and says where the data it held went", async () => {
    const user = userEvent.setup();
    const restoreOver = vi.fn(async () => ({
      folder: "rocket-team",
      name: "Rocket Team",
      setAside: "/home/sam/.config/OwnBase/hosted/rocket-team.superseded-1",
      inventory: null,
    }));
    const { hosting, backups } = withCopies(restoreOver);
    render(<Harness hosting={hosting} />);
    const list = await screen.findByRole("region", { name: "Hosted on this computer" });
    await user.click(within(list).getByRole("button", { name: "Earlier copies of Rocket Team" }));
    const panel = within(list).getByRole("region", { name: "Earlier copies of Rocket Team" });
    const copies = await within(panel).findByRole("list", { name: "Backups of Rocket Team" });
    expect(backups).toHaveBeenCalledWith("rocket-team");
    const [first, second] = within(copies).getAllByRole("listitem");
    expect(first).toHaveTextContent("2.0 MB");
    // A copy that failed its check says so, and cannot be chosen.
    expect(second).toHaveTextContent("damaged, so it cannot be restored");
    expect(within(second!).queryByRole("button")).toBeNull();
    expect(await accessibilityProblems(panel)).toEqual([]);

    await user.click(within(first!).getByRole("button", { name: /^Restore the copy from / }));
    expect(panel).toHaveTextContent(
      /over Rocket Team\? OwnBase moves what Rocket Team holds now into a folder next to it\. Nothing is deleted\. The copy does not start until you put it back in use\./,
    );
    await user.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(restoreOver).not.toHaveBeenCalled();

    await user.click(within(panel).getByRole("button", { name: /^Restore the copy from / }));
    await user.click(within(panel).getByRole("button", { name: "Restore over Rocket Team" }));
    expect(restoreOver).toHaveBeenCalledWith("rocket-team", "rocket-team-2026-03-02T09-00-00");
    expect(
      await screen.findByText((text) =>
        text.startsWith(
          "Restored an earlier copy of Rocket Team. What it held before is kept in /home/sam/.config/OwnBase/hosted/rocket-team.superseded-1.",
        ),
      ),
    ).toHaveAttribute("role", "status");
    expect(
      within(list).queryByRole("region", { name: "Earlier copies of Rocket Team" }),
    ).toBeNull();
    // The list is read again, to show the copy as restored and held.
    await waitFor(() => expect(hosting.list).toHaveBeenCalledTimes(2));
  });
});

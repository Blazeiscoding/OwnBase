import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints, currentZoneName, type Channel, type User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { Avatar } from "../src/components/Avatar.js";
import { ProfileDialog, ProfileForm } from "../src/components/ProfileDialog.js";
import { ToastProvider } from "../src/components/Toast.js";
import { AccountMenu } from "../src/components/AccountMenu.js";
import { useIdleReport } from "../src/lib/idle.js";
import { renderPart } from "./workspaceParts.js";
import { accessibilityProblems } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

vi.mock("../src/lib/iconImage.js", async (original) => ({
  ...(await original<typeof import("../src/lib/iconImage.js")>()),
  // jsdom draws no pictures: the prepared one stands in.
  prepareIcon: vi.fn(async () => new Blob(["webp"], { type: "image/webp" })),
}));

/**
 * Profiles (E9): a picture in place of initials, the local time on a profile
 * and beside a direct message, away by hand and in words, the picture and
 * time zone chosen in settings, and a device saying it is idle.
 */
const person = (id: string, displayName: string, over: Partial<User> = {}): User => ({
  id,
  handle: displayName.split(" ")[0]!.toLowerCase(),
  displayName,
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
  ...over,
});
const sam = person("U_SAM", "Sam Rivera", { timeZone: "Europe/London" });
const maya = person("U_MAYA", "Maya Chen", {
  timeZone: "Asia/Tokyo",
  avatarVersion: "a1b2c3d4e5f6a7b8",
});
const dm: Channel = {
  id: "C_DM",
  type: "dm",
  name: "",
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
  memberIds: ["U_SAM", "U_MAYA"],
};
const at = (zone: string) =>
  new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: zone }).format(
    Date.now(),
  );
/**
 * One instant for the time drawn and the time expected, half a minute from
 * either edge: read from a running clock, the two came a minute apart when it
 * turned between the drawing and the check. Only Date stands still.
 */
const stillClock = () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-15T12:34:30Z") });
};

const clients: WorkspaceClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function workspace(
  over: { self?: User; users?: User[]; presence?: Record<string, "online" | "away"> } = {},
) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  const self = over.self ?? sam;
  const users = Object.fromEntries([self, ...(over.users ?? [maya])].map((u) => [u.id, u]));
  client.store.setState({
    self,
    users,
    channels: { C_DM: dm },
    memberships: { C_DM: 0 },
    presence: over.presence ?? {},
    status: "online",
    workspaceName: "Rocket Team",
  });
  vi.spyOn(client.avatars, "load").mockResolvedValue("blob:maya");
  return { client, user: userEvent.setup() };
}
const shown = (client: WorkspaceClient, ui: React.ReactNode) =>
  render(<ClientContext.Provider value={client}>{ui}</ClientContext.Provider>);

describe("a profile picture", () => {
  it("shows in place of the initials once fetched, and the initials for someone with none", async () => {
    const { client } = workspace();
    const { container } = shown(
      client,
      <>
        <Avatar user={maya} />
        <Avatar user={sam} />
      </>,
    );
    await waitFor(() => expect(container.querySelector("img")).toHaveAttribute("src", "blob:maya"));
    expect(client.avatars.load).toHaveBeenCalledWith("U_MAYA", "a1b2c3d4e5f6a7b8");
    expect(container.querySelector("[data-drawn-text]")).toHaveAttribute("data-drawn-text", "SR");
    expect(container.querySelectorAll("img")).toHaveLength(1);
  });
});

describe("someone's profile", () => {
  beforeEach(stillClock);

  it("says they are away, and their local time and zone where it differs", async () => {
    const { client } = workspace({ presence: { U_MAYA: "away" } });
    shown(client, <ProfileDialog userId="U_MAYA" onClose={vi.fn()} onOpenDm={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Profile" });
    expect(within(dialog).getByRole("img", { name: "Away" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Away");
    expect(dialog).toHaveTextContent(`${at("Asia/Tokyo")} local time· Asia/Tokyo`);
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("away by hand", () => {
  const menu = (client: WorkspaceClient) => renderPart(client, <AccountMenu />);

  it("is set from the account menu, and set back from it", async () => {
    const { client, user } = workspace();
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({
        user: { ...sam, ...(body.away ? { away: true as const } : {}) },
      }),
    );
    menu(client);
    await user.click(screen.getByRole("button", { name: /your account$/ }));
    await user.click(screen.getByRole("menuitem", { name: "Set yourself away" }));
    expect(updateMe).toHaveBeenCalledWith({ body: { away: true } });
    await waitFor(() => expect(client.state.self?.away).toBe(true));
    await user.click(screen.getByRole("button", { name: /your account$/ }));
    await user.click(screen.getByRole("menuitem", { name: "Set yourself active" }));
    expect(updateMe).toHaveBeenLastCalledWith({ body: { away: false } });
  });
});

describe("your profile in settings", () => {
  // A minute: axe reads every one of the four hundred zones in the list, which
  // took eleven seconds in a full parallel run on Windows.
  it("takes a picture, removes it, and a time zone", { timeout: 60_000 }, async () => {
    const { client, user } = workspace({ self: { ...sam, timeZone: "Asia/Kolkata" } });
    const now = () => client.state.self!;
    const setAvatar = spyOnEndpoint(client.api, endpoints.setAvatar).mockImplementation(
      async () => ({ user: { ...now(), avatarVersion: "0011223344556677" } }),
    );
    const removeAvatar = spyOnEndpoint(client.api, endpoints.removeAvatar).mockImplementation(
      async () => {
        const { avatarVersion: _gone, ...user } = now();
        return { user };
      },
    );
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({
        user: { ...now(), timeZone: body.timeZone ?? undefined },
      }),
    );
    const { container } = shown(
      client,
      <ToastProvider>
        <ProfileForm />
      </ToastProvider>,
    );

    const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(picker, new File(["png"], "me.png", { type: "image/png" }));
    await waitFor(() => expect(setAvatar).toHaveBeenCalled());
    expect(setAvatar.mock.calls[0]![0].body.type).toBe("image/webp");
    expect(await screen.findByRole("button", { name: "Change picture" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(removeAvatar).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Upload a picture" })).toBeInTheDocument();

    const zone = screen.getByRole("combobox", { name: "Time zone" });
    expect(zone).toHaveValue("Asia/Kolkata");
    await user.selectOptions(zone, "Asia/Tokyo");
    expect(updateMe).toHaveBeenLastCalledWith({ body: { timeZone: "Asia/Tokyo" } });
    expect(await screen.findByText("Time zone saved.")).toBeInTheDocument();
    // This device's own zone, a press away.
    await user.click(screen.getByRole("button", { name: "Use it" }));
    expect(updateMe).toHaveBeenLastCalledWith({
      body: {
        timeZone: currentZoneName(Intl.DateTimeFormat().resolvedOptions().timeZone),
      },
    });
    expect(await accessibilityProblems(container)).toEqual([]);
  });

  it("takes a device that says Asia/Calcutta, as Chromium does, to be in Asia/Kolkata", async () => {
    const original = process.env.TZ;
    const before = Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = "Asia/Calcutta";
    try {
      const { client, user } = workspace({ self: { ...sam, timeZone: "Europe/London" } });
      const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
        async ({ body }) => ({
          user: { ...client.state.self!, timeZone: body.timeZone ?? undefined },
        }),
      );
      shown(client, <ProfileForm />);
      expect(screen.getByText(/This device is in Asia\/Kolkata\./)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Use it" }));
      expect(updateMe).toHaveBeenLastCalledWith({ body: { timeZone: "Asia/Kolkata" } });
      // Its zone now, by either name: nothing more to offer.
      await waitFor(() => expect(screen.queryByRole("button", { name: "Use it" })).toBeNull());
      const zone = screen.getByRole("combobox", { name: "Time zone" });
      expect(zone).toHaveValue("Asia/Kolkata");
      const offered = within(zone)
        .getAllByRole("option")
        .map((option) => option.getAttribute("value"));
      expect(offered.filter((name) => name === "Asia/Kolkata")).toHaveLength(1);
      expect(offered).not.toContain("Asia/Calcutta");
      // Each by its offset, city and name, in the order of the offset.
      expect(
        within(zone).getByRole("option", { name: /^\(UTC-0[45]:00\) New York · / }),
      ).toBeInTheDocument();
      expect(
        within(zone).getByRole("option", { name: "(UTC+09:00) Tokyo · Japan Standard Time" }),
      ).toBeInTheDocument();
      const labels = within(zone)
        .getAllByRole("option")
        .map((option) => option.textContent ?? "");
      expect(labels.findIndex((l) => l.includes("New York"))).toBeLessThan(
        labels.findIndex((l) => l.includes("Tokyo")),
      );

      // A few letters of a city narrow the list; the zone it is set to stays.
      await user.type(screen.getByRole("searchbox", { name: "Find a time zone" }), "toky");
      expect(
        within(zone)
          .getAllByRole("option")
          .map((option) => option.getAttribute("value")),
      ).toEqual(["Asia/Kolkata", "Asia/Tokyo"]);
      await user.clear(screen.getByRole("searchbox", { name: "Find a time zone" }));
      await user.type(screen.getByRole("searchbox", { name: "Find a time zone" }), "zzzz");
      expect(screen.getByText('No time zone matches "zzzz".')).toBeInTheDocument();
    } finally {
      process.env.TZ = original ?? before;
    }
  });
});

describe("this device going idle", () => {
  function Reporter({ client }: { client: WorkspaceClient }) {
    useIdleReport(client, 60_000);
    return null;
  }

  it("is said after its quiet time, and back as soon as it is used", async () => {
    vi.useFakeTimers();
    const { client } = workspace();
    const setIdle = vi.spyOn(client, "setIdle");
    render(<Reporter client={client} />);
    act(() => void vi.advanceTimersByTime(59_000));
    expect(setIdle).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_500));
    expect(setIdle).toHaveBeenLastCalledWith(true);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })));
    expect(setIdle).toHaveBeenLastCalledWith(false);
    // Use keeps putting it off.
    act(() => void vi.advanceTimersByTime(40_000));
    act(() => void window.dispatchEvent(new PointerEvent("pointerdown")));
    act(() => void vi.advanceTimersByTime(40_000));
    expect(setIdle).toHaveBeenCalledTimes(2);
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CredentialProtector } from "../src/main/credentials.js";
import { createHostingService, type FolderDialog } from "../src/main/hostingService.js";
import { createProtector } from "../src/main/protector.js";
import type { SettingsStorage } from "../src/main/settings.js";
import { encrypt, fakeSafeStorage, openProtector } from "./fakePasswordStore.js";

const serverPackage = vi.hoisted(() => ({ loaded: false }));
vi.mock("@ownbase/server", async (original) => {
  serverPackage.loaded = true;
  const real = await original<typeof import("@ownbase/server")>();
  return {
    ...real,
    // Never announced on the network of whoever runs the tests.
    createWorkspaceServer: ((options) =>
      real.createWorkspaceServer({
        ...options,
        mdns: false,
      })) satisfies typeof real.createWorkspaceServer,
  };
});

function memorySettings(): SettingsStorage {
  const values = new Map<string, unknown>();
  return {
    get: async (key, options) =>
      values.has(key) ? values.get(key) : options?.distinguishMissing ? undefined : null,
    set: async (key, value) => void values.set(key, value),
    update: async (key, change) => {
      const next = change(values.get(key) ?? null);
      values.set(key, next);
      return next;
    },
    drain: async () => {},
  };
}

function service(
  options: {
    chosen?: string | null;
    background?: boolean;
    root?: string;
    settings?: SettingsStorage;
    credentials?: CredentialProtector;
  } = {},
) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), "ownbase-hosting-service-"));
  const dialogs: FolderDialog[] = [];
  const onChange = vi.fn();
  const hosting = createHostingService({
    settings: options.settings ?? memorySettings(),
    credentials: options.credentials ?? openProtector,
    dataRoot: join(root, "hosted"),
    cloudflaredFolder: join(root, "cloudflared"),
    webDistPath: join(root, "web"),
    // No cloudflared anywhere, and none to install.
    env: { PATH: "" },
    platform: "linux",
    inWorker: () => Promise.reject(new Error("no worker in this test")),
    freeBytes: async () => 1e12,
    openPath: async () => "",
    chooseFolder: async (dialog) => {
      dialogs.push(dialog);
      return options.chosen ?? null;
    },
    backgroundAvailable: () => options.background ?? true,
    loginItem: null,
    onChange,
  });
  return { hosting, dialogs, onChange };
}

const event = {};

describe("the hosting service", () => {
  it("gives the whole status, what only the app knows included", async () => {
    const { hosting } = service({ background: false });
    expect(await hosting.handlers["hosting:status"](event)).toMatchObject({
      running: false,
      phase: "stopped",
      backgroundAvailable: false,
      tunnelAvailable: false,
    });
  });

  it("loads the server only when hosting starts, the workspace chosen to start with OwnBase included", async () => {
    const root = mkdtempSync(join(tmpdir(), "ownbase-hosting-service-"));
    const settings = memorySettings();
    const { hosting: first } = service({ root, settings });
    await first.handlers["hosting:list"](event);
    expect(serverPackage.loaded).toBe(false);

    await first.handlers["hosting:start"](event, { workspaceName: "Rocket Team", port: 0 });
    const { folder } = (await first.list()).workspaces[0]!;
    await first.handlers["hosting:setStartOnLaunch"](event, folder);
    await first.shutdown();

    // The next launch.
    const { hosting: next } = service({ root, settings });
    await next.startForLaunch();
    expect(next.status()).toMatchObject({ running: true, workspaceName: "Rocket Team" });
    await next.shutdown();
  });

  it("while OwnBase quits, answers only what reads or stops, and refuses the rest", async () => {
    const { hosting } = service();
    hosting.setQuitting(true);
    for (const call of [
      (): unknown => hosting.handlers["hosting:start"](event, { workspaceName: "Rocket Team" }),
      () => hosting.handlers["hosting:setPort"](event, "rocket-team", 9000),
      () => hosting.handlers["hosting:restore"](event),
      () => hosting.handlers["hosting:installCloudflared"](event),
    ])
      await expect(Promise.resolve().then(call)).rejects.toThrow(/OwnBase is quitting/);

    await expect(hosting.handlers["hosting:list"](event)).resolves.toEqual({
      workspaces: [],
      unreadable: [],
    });
    await expect(hosting.handlers["hosting:stop"](event)).resolves.toBeUndefined();
    hosting.setQuitting(false);
    await expect(hosting.handlers["hosting:setPort"](event, "rocket-team", 9000)).rejects.toThrow(
      /not in the list/,
    );
  });

  it("asks the system for each folder the way that step needs, and does nothing when none is chosen", async () => {
    const { hosting, dialogs } = service({ chosen: null });
    expect(await hosting.handlers["hosting:backup"](event, "rocket-team")).toBeNull();
    expect(await hosting.handlers["hosting:restore"](event)).toBeNull();
    expect(await hosting.handlers["hosting:restoreOver"](event, "rocket-team", null)).toBeNull();
    expect(
      await hosting.handlers["hosting:setAutoBackup"](
        event,
        "rocket-team",
        { everyDays: 1, keep: 7 },
        true,
      ),
    ).toBeUndefined();
    expect(dialogs.map((dialog) => [dialog.buttonLabel, dialog.create])).toEqual([
      ["Back up here", true],
      ["Restore", false],
      ["Restore", false],
      ["Back up here", true],
    ]);
  });
});

/** The relay's secret as an earlier version saved it, which only Electron's older calls read on KDE. */
describe("a call relay to be saved again", () => {
  const relay = { kind: "cloudflare", keyId: "4c1b5e7f9a" };
  const stored = {
    kind: "ownbase.call-relay",
    version: 1,
    relay: "cloudflare",
    keyId: "4c1b5e7f9a",
    secret: encrypt("cf-turn-api-token", 9).toString("base64"),
  };
  const secretOf = async (settings: SettingsStorage) =>
    ((await settings.get("callRelay")) as typeof stored).secret;

  it("is, at launch, though nothing hosts or asks about it", async () => {
    const settings = memorySettings();
    await settings.set("callRelay", stored);
    const { hosting } = service({
      settings,
      credentials: createProtector(fakeSafeStorage().storage, "linux"),
    });
    await hosting.renewRelay();
    expect(await secretOf(settings)).toBe(encrypt("cf-turn-api-token", 5).toString("base64"));

    // Where only the newer calls are left.
    const { hosting: next } = service({
      settings,
      credentials: createProtector(fakeSafeStorage({ older: null }).storage, "linux"),
    });
    expect(await next.handlers["hosting:relay:get"](event)).toEqual(relay);
  });

  it("asks the password store nothing where there is no relay", async () => {
    const isAvailable = vi.fn(async () => true);
    const { hosting } = service({ credentials: { ...openProtector, isAvailable } });
    await hosting.renewRelay();
    expect(isAvailable).not.toHaveBeenCalled();
  });

  it("still works, and stays as it was, when it cannot be", async () => {
    const settings = memorySettings();
    await settings.set("callRelay", stored);
    const { hosting } = service({
      settings,
      credentials: createProtector(fakeSafeStorage({ version: "v10" }).storage, "linux"),
    });
    expect(await hosting.handlers["hosting:relay:get"](event)).toEqual(relay);
    expect(await settings.get("callRelay")).toEqual(stored);
  });

  it("leaves one saved in Manage hosting meanwhile alone", async () => {
    const settings = memorySettings();
    await settings.set("callRelay", stored);
    const { storage } = fakeSafeStorage();
    const encryptNow = storage.encryptStringAsync;
    const chosen = { ...stored, keyId: "another" };
    storage.encryptStringAsync = async (value) => {
      await settings.set("callRelay", chosen);
      return encryptNow(value);
    };
    const { hosting } = service({ settings, credentials: createProtector(storage, "linux") });
    await hosting.renewRelay();
    expect(await settings.get("callRelay")).toEqual(chosen);
  });
});

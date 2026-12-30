import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dismissWelcome } from "./support/auth.js";

/** The packaged app: the unpacked folder on Windows and Linux, the universal app on a Mac. */
const PACKAGED =
  process.platform === "darwin"
    ? resolve("apps/desktop/release/mac-universal/OwnBase.app/Contents/MacOS/OwnBase")
    : process.platform === "linux"
      ? resolve("apps/desktop/release/linux-unpacked/ownbase")
      : resolve("apps/desktop/release/win-unpacked/OwnBase.exe");

/**
 * Chromium's fake microphone and camera, with OWNBASE_SYSTEM_MICROPHONE=0 so
 * Windows' real ones stay out. Passed as arguments, not OWNBASE_TEST_MEDIA:
 * the Release workflow runs these tests too, and a release ignores that.
 */
const FAKE_MEDIA = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];

/**
 * What every scenario starts the app with. Two run side by side, and their
 * windows open at one place on one screen. Windows tells Chromium that the
 * window behind is covered, which would then stop drawing, so it is not asked.
 */
const ARGS = [...FAKE_MEDIA, "--disable-features=CalculateNativeWinOcclusion"];

let launched: { app: ElectronApplication; data: string } | undefined;

/** A call to the main process through the window's bridge, as the app's own page makes it. */
async function call<T = any>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const reply = await page.evaluate(
    ([name, values]) => (window as any).ownbase.invoke(name, ...values),
    [channel, args] as [string, unknown[]],
  );
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.value as T;
}

/**
 * Hosts a new workspace from the Find your workspace page. On `port`, typed
 * in as a person would, it is there again after a restart and no other
 * scenario's app is on it; left out, the app takes its usual 8543, which only
 * one scenario may do.
 */
async function hostWorkspace(page: Page, name: string, port?: number) {
  await page.getByRole("button", { name: "Host a workspace on this computer" }).click();
  await page.getByPlaceholder("e.g. Rocket Team").fill(name);
  if (port !== undefined) {
    await page.getByText("Choose a port", { exact: true }).click();
    await page.getByLabel("Port", { exact: true }).fill(String(port));
  }
  await page.getByRole("button", { name: "Start hosting", exact: true }).click();
}

/** The port this worker's scenarios host on, one after another. */
const ownPort = () => 8600 + test.info().parallelIndex;

/**
 * The app's first window, shown when the tests run on CI. Under OWNBASE_TEST
 * the app keeps its windows hidden, so a run at a desk does not cover the
 * screen. Chromium draws a hidden window about once a second, and Playwright
 * waits for two frames alike before each click, so on CI every click took one
 * to two seconds: the eight Windows scenarios took 163 seconds, and take 53
 * to 72 with the window shown.
 */
async function firstWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  if (process.env.CI)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
  return page;
}

test.afterEach(async ({}, info) => {
  if (!launched) return;
  const { app, data } = launched;
  launched = undefined;
  const passed = info.status === info.expectedStatus;
  if (passed) {
    await app.close();
  } else {
    // Stopped part-way, the app may still be hosting, and closing it would wait
    // on a quit confirmation nobody is there to answer, left open on the screen
    // of whoever ran the test. End it instead, and on Windows end the whole
    // tree: Playwright starts the app through cmd.exe and hands back that shell,
    // so killing only the process it returns leaves the app running.
    const pid = app.process().pid;
    if (process.platform === "win32" && pid)
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else app.process().kill("SIGKILL");
  }
  try {
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    // A cleanup error must not hide the failure that brought us here.
    if (passed) throw error;
  }
});

test("packaged Windows app boots with sandbox, hosts a workspace, serves the web client, and keeps hosting only while asked to", async ({}, info) => {
  const data = mkdtempSync(join(tmpdir(), "ownbase-desktop-"));
  // A terminal inside an Electron-based tool can pass this down, and it turns
  // the app into plain Node: launch then fails with "bad option".
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
  const app = await electron.launch({
    executablePath: PACKAGED,
    args: ARGS,
    env: {
      ...inherited,
      OWNBASE_TEST: "1",
      OWNBASE_SYSTEM_MICROPHONE: "0",
      OWNBASE_USER_DATA_DIR: data,
    },
  });
  launched = { app, data };

  const page = await firstWindow(app);
  expect(await app.evaluate(({ app }) => app.getName())).toBe("OwnBase");
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(data);
  await expect(page).toHaveTitle("OwnBase");
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => typeof (window as any).ownbase.invoke)).toBe("function");
  // What the window was really created with. Electron has this method but
  // leaves it out of its types, so the one property read is named here.
  type CreatedWith = { getLastWebPreferences(): { sandbox?: boolean } };
  expect(
    await app.evaluate(
      ({ BrowserWindow }) =>
        (
          BrowserWindow.getAllWindows()[0]!.webContents as unknown as CreatedWith
        ).getLastWebPreferences().sandbox,
    ),
  ).toBe(true);
  // A test cannot click the tray, but its menu is rebuilt on every change, so
  // each menu it is given can be read as it is given, and the last one clicked.
  await app.evaluate(({ Tray }) => {
    const menus: { label: string; enabled: boolean }[][] = [];
    (globalThis as any).trayMenus = menus;
    const setContextMenu = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) {
      if (menu) {
        (globalThis as any).trayMenu = menu;
        menus.push(
          menu.items
            .filter((item) => item.type !== "separator")
            .map((item) => ({ label: item.label, enabled: item.enabled })),
        );
      }
      return setContextMenu.call(this, menu);
    };
  });
  const trayMenu = () => app.evaluate(() => (globalThis as any).trayMenus.at(-1));
  await hostWorkspace(page, "Desktop Test");
  await page.getByLabel("Username", { exact: true }).fill("desktopowner");
  await page.getByLabel("Display name", { exact: true }).fill("Desktop Owner");
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
  await expect(page.locator("textarea")).toBeVisible();
  await dismissWelcome(page);
  const status = await call(page, "hosting:status");
  // The app grants its own notifications, so it has nothing to ask about;
  // refused, every notification it tried to show failed without a word.
  expect(await page.evaluate(() => Notification.permission)).toBe("granted");
  await expect(page.getByRole("region", { name: "Notifications" })).toHaveCount(0);
  await expect.poll(trayMenu).toEqual([
    { label: "Open OwnBase", enabled: true },
    { label: `Hosting Desktop Test · port ${status.port} · 1 connected`, enabled: false },
    { label: "Stop hosting", enabled: true },
    { label: "Stop hosting and quit", enabled: true },
  ]);
  const web = await fetch(`http://127.0.0.1:${status.port}/`);
  expect(web.status).toBe(200);
  expect(await web.text()).toContain('<div id="root">');
  await page.getByRole("button", { name: "Start a huddle", exact: true }).click();
  // The fake devices are two microphones, so a first huddle asks which first.
  const check = page.getByRole("dialog", { name: "Choose your microphone and camera" });
  await expect(check.getByText(/^Listening to/)).toBeVisible();
  await check.getByRole("button", { name: "Join huddle", exact: true }).click();
  await expect(page.getByText("Huddle in #general", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await page.screenshot({ path: info.outputPath("desktop.png") });
  const metrics = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({ type: m.type, workingSetKB: m.memory.workingSetSize })),
  );
  await info.attach("process-memory", {
    body: JSON.stringify(metrics, null, 2),
    contentType: "application/json",
  });
  console.log("Desktop process memory (KiB):", metrics);

  // Manage hosting from inside the workspace being hosted.
  const manage = page.getByRole("button", { name: "Manage hosting", exact: true });
  await manage.click();
  const live = page.getByRole("dialog", { name: "Workspace is live" });
  // Its overview: the workspace, where teammates reach it, and a code for phones.
  await expect(live.getByText("Desktop Test", { exact: true })).toBeVisible();
  await expect(live.getByRole("img", { name: /^QR code for http:\/\// })).toBeVisible();
  // Already on screen, so there is nothing to open; inviting is what is next.
  await expect(live.getByRole("button", { name: "Open it", exact: true })).toHaveCount(0);
  await live.getByRole("button", { name: "Invite people", exact: true }).click();
  await expect(live).toBeHidden();
  const invite = page.getByRole("dialog", { name: "Invite people", exact: true });
  await expect(invite.locator("code").filter({ hasText: "/#/join/" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(invite).toBeHidden();

  await manage.click();
  await live.getByRole("tab", { name: "Advanced", exact: true }).click();
  await expect(live.getByText(String(status.port), { exact: true })).toBeVisible();

  // Back it up while it runs, into a folder chosen in the system's own dialog.
  const backups = mkdtempSync(join(tmpdir(), "ownbase-desktop-backup-"));
  try {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder],
      })) as unknown as typeof dialog.showOpenDialog;
    }, backups);
    await live.getByRole("tab", { name: "Backups", exact: true }).click();
    await live.getByRole("button", { name: "Back up now", exact: true }).click();
    await expect(live.getByText(/^Backed up Desktop Test to /)).toBeVisible();
    const made = readdirSync(backups);
    expect(made).toEqual([expect.stringMatching(/^desktop-test-/)]);
    const manifest = JSON.parse(readFileSync(join(backups, made[0]!, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ format: 1, workspaceName: "Desktop Test" });
  } finally {
    rmSync(backups, { recursive: true, force: true });
  }
  await page.keyboard.press("Escape");
  await expect(live).toBeHidden();
  await expect(page.locator("textarea")).toBeVisible();

  // Closing the window while hosting keeps the app, and the workspace, running.
  // A window closes asynchronously, so give it long enough to have closed.
  const closedWhileHosting = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    return new Promise<boolean>((resolve) => {
      win.once("closed", () => resolve(true));
      setTimeout(() => resolve(false), 1_000);
      win.close();
    });
  });
  expect(closedWhileHosting).toBe(false);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect((await fetch(`http://127.0.0.1:${status.port}/api/health`)).status).toBe(200);

  // A teammate writes while the window is closed to the tray. The message
  // notifies, and clicking the notification brings the window back at it.
  // A test cannot click a system notification, so the renderer's is recorded.
  await page.evaluate(() => {
    const shown: Array<{ onclick: ((event: Event) => void) | null }> = [];
    (window as any).shownNotifications = shown;
    (window as any).Notification = class {
      static permission = "granted";
      onclick: ((event: Event) => void) | null = null;
      constructor() {
        shown.push(this);
      }
      close() {}
    };
  });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const focus = win.focus.bind(win);
    (globalThis as any).reveals = 0;
    win.focus = () => {
      (globalThis as any).reveals++;
      focus();
    };
  });
  const hosted = `http://127.0.0.1:${status.port}`;
  const teammate = await (
    await fetch(`${hosted}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: "teammate",
        displayName: "Teammate",
        password: "password123",
      }),
    })
  ).json();
  const auth = { authorization: `Bearer ${teammate.token}`, "content-type": "application/json" };
  const { users } = await (await fetch(`${hosted}/api/users`, { headers: auth })).json();
  const owner = users.find((u: { handle: string }) => u.handle === "desktopowner");
  const dm = await (
    await fetch(`${hosted}/api/channels`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ type: "dm", memberIds: [owner.id] }),
    })
  ).json();
  const posted = await (
    await fetch(`${hosted}/api/channels/${dm.channel.id}/messages`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "desktop notification check" }),
    })
  ).json();
  await expect.poll(() => page.evaluate(() => (window as any).shownNotifications.length)).toBe(1);
  await page.evaluate(() => (window as any).shownNotifications[0].onclick(new Event("click")));
  await expect.poll(() => app.evaluate(() => (globalThis as any).reveals)).toBeGreaterThan(0);
  await expect(page.locator(`[data-mid="${posted.message.id}"]`)).toContainText(
    "desktop notification check",
  );

  // The tray's Stop hosting already says what it does, so it stops the server
  // without asking. The next test stops through Manage hosting's.
  await app.evaluate(({ dialog }) => {
    const shown: string[] = [];
    (globalThis as any).messageBoxes = shown;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      shown.push((args.at(-1) as { message: string }).message);
      return { response: 0, checkboxChecked: false };
    }) as unknown as typeof dialog.showMessageBox;
  });
  await app.evaluate(() =>
    (globalThis as any).trayMenu.items
      .find((item: { label: string }) => item.label === "Stop hosting")
      .click(),
  );
  await expect(manage).toBeHidden();
  await expect
    .poll(() =>
      fetch(`http://127.0.0.1:${status.port}/api/health`).then(
        () => "up",
        () => "down",
      ),
    )
    .toBe("down");
  await expect.poll(trayMenu).toEqual([
    { label: "Open OwnBase", enabled: true },
    { label: "Not hosting", enabled: false },
    { label: "Stop hosting", enabled: false },
    { label: "Quit OwnBase", enabled: true },
  ]);
  expect(await app.evaluate(() => (globalThis as any).messageBoxes)).toEqual([]);
  expect(errors).toEqual([]);

  // With nothing hosted, closing the last window quits.
  const closed = app.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => {
    setTimeout(() => BrowserWindow.getAllWindows()[0]!.close(), 0);
  });
  await closed;
});

test("restarting offers to host the last workspace again instead of reconnecting", async () => {
  const data = mkdtempSync(join(tmpdir(), "ownbase-desktop-resume-"));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
  const env = {
    ...inherited,
    OWNBASE_TEST: "1",
    OWNBASE_SYSTEM_MICROPHONE: "0",
    OWNBASE_USER_DATA_DIR: data,
  };
  const executablePath = PACKAGED;
  let app = await electron.launch({ executablePath, env, args: ARGS });
  const killTree = () => {
    const pid = app.process().pid;
    if (process.platform === "win32" && pid)
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else app.process().kill("SIGKILL");
  };
  try {
    let page = await firstWindow(app);
    await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
    await hostWorkspace(page, "Resume Test", ownPort());
    await page.getByLabel("Username", { exact: true }).fill("resumeowner");
    await page.getByLabel("Display name", { exact: true }).fill("Resume Owner");
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
    await expect(page.locator("textarea")).toBeVisible();
    await dismissWelcome(page);

    // Stop hosting, which does not ask first, then quit with nothing hosted:
    // a plain window close quits.
    await page.getByRole("button", { name: "Manage hosting", exact: true }).click();
    const live = page.getByRole("dialog", { name: "Workspace is live" });
    await live.getByRole("button", { name: "Stop hosting", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Host a workspace" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Manage hosting", exact: true })).toBeHidden();
    const firstQuit = app.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => {
      setTimeout(() => BrowserWindow.getAllWindows()[0]!.close(), 0);
    });
    await firstQuit;

    // Relaunch with the same profile: no reconnecting to a stopped server.
    app = await electron.launch({ executablePath, env, args: ARGS });
    page = await firstWindow(app);
    await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
    const resume = page.getByRole("region", { name: "Hosted on this computer" });
    await expect(resume).toBeVisible();
    await resume.getByRole("button", { name: "Start hosting Resume Test" }).click();
    // The saved sign-in still works, so the workspace opens with no password asked.
    await expect(page.locator("textarea")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
    const resumed = await call(page, "hosting:status");
    expect(resumed).toMatchObject({ running: true });

    // A name that differs only by punctuation is a separate workspace. Earlier
    // versions put both in one folder and renamed the first.
    const named = async (port: number) =>
      (await (await fetch(`http://127.0.0.1:${port}/api/server-info`)).json()).workspaceName;
    // On a port of its own: on the one Resume Test just left, the window,
    // still reconnecting to Resume Test, could reach it, be refused, and sign
    // out, depending only on when its next try fell.
    await call(page, "hosting:stop");
    const other = await call(page, "hosting:start", { workspaceName: "Resume-Test", port: 0 });
    expect(other.folder).not.toBe(resumed.folder);
    expect(other.port).not.toBe(resumed.port);
    expect(await named(other.port)).toBe("Resume-Test");

    // Back the new one up while it runs, through the system's folder dialog.
    const backups = mkdtempSync(join(tmpdir(), "ownbase-desktop-restore-"));
    const pick = (folder: string) =>
      app.evaluate(({ dialog }, chosen) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [chosen],
        })) as unknown as typeof dialog.showOpenDialog;
      }, folder);
    await pick(backups);
    const backedUp = await call(page, "hosting:backup", other.folder);
    expect(backedUp.path).toContain("resume-test-");
    await call(page, "hosting:stop");
    const listed = await call(page, "hosting:list");
    expect(listed.workspaces.map((w: { name: string }) => w.name)).toEqual([
      "Resume-Test",
      "Resume Test",
    ]);
    const back = await call(page, "hosting:start", { folder: resumed.folder });
    expect(back.port).toBe(resumed.port);
    expect(await named(back.port)).toBe("Resume Test");

    // Its folder lost, Resume-Test comes back from the backup into the same
    // place in the list, without starting.
    rmSync(join(data, "hosted", other.folder), { recursive: true, force: true });
    await pick(backedUp.path);
    expect(await call(page, "hosting:restore")).toEqual({
      folder: other.folder,
      name: "Resume-Test",
      // What the backup would set off once put back in use, for the host to see first.
      inventory: expect.objectContaining({ sessions: expect.any(Number) }),
    });
    const afterRestore = await call(page, "hosting:list");
    expect(
      afterRestore.workspaces.find((w: { folder: string }) => w.folder === other.folder),
    ).toMatchObject({ missing: false, running: false, restored: true });
    rmSync(backups, { recursive: true, force: true });
    await expect(page.locator("textarea")).toBeVisible();

    // Renamed while stopped, the new name goes into its database and its
    // folder stays where it is.
    expect(await call(page, "hosting:rename", other.folder, " Resume Renamed ")).toEqual({
      folder: other.folder,
      name: "Resume Renamed",
    });
    const afterRename = await call(page, "hosting:list");
    expect(
      afterRename.workspaces.find((w: { folder: string }) => w.folder === other.folder),
    ).toMatchObject({ name: "Resume Renamed", missing: false });
    // Open folder shows the folder the list names, whatever the window asks.
    await app.evaluate(({ shell }) => {
      (globalThis as any).opened = [];
      shell.openPath = (async (path: string) => {
        (globalThis as any).opened.push(path);
        return "";
      }) as typeof shell.openPath;
    });
    await call(page, "hosting:openFolder", other.folder);
    await expect(call(page, "hosting:openFolder", "../..")).rejects.toThrow(/not in the list/);
    expect(await app.evaluate(() => (globalThis as any).opened)).toEqual([
      join(data, "hosted", other.folder),
    ]);

    // Renamed while it runs, from the host dialog: the open client and the
    // server both take the new name at once.
    await page.getByRole("button", { name: "Manage hosting", exact: true }).click();
    const renaming = page.getByRole("dialog", { name: "Workspace is live" });
    await renaming.getByRole("button", { name: "Rename Resume Test" }).click();
    const newName = renaming.getByRole("textbox", { name: "New name for Resume Test" });
    await newName.fill("Resume Live");
    await newName.press("Enter");
    await expect(renaming.getByText("Renamed Resume Test to Resume Live.")).toBeVisible();
    expect(await named(back.port)).toBe("Resume Live");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Resume Live");

    // Leave nothing hosted behind: stop, then a plain close quits.
    await page.getByRole("button", { name: "Manage hosting", exact: true }).click();
    const liveAgain = page.getByRole("dialog", { name: "Workspace is live" });
    await liveAgain.getByRole("button", { name: "Stop hosting", exact: true }).click();
    // Closed while still stopping, the window would go to the tray instead.
    await expect(page.getByRole("dialog", { name: "Host a workspace" })).toBeVisible();
    const secondQuit = app.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => {
      setTimeout(() => BrowserWindow.getAllWindows()[0]!.close(), 0);
    });
    await secondQuit;
  } finally {
    try {
      killTree();
    } catch {
      // Already quit: the directory removes below regardless.
    }
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** The packaged app, launched with fresh data of its own for one test. */
async function launchApp(prefix: string) {
  const data = mkdtempSync(join(tmpdir(), prefix));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
  const env = {
    ...inherited,
    OWNBASE_TEST: "1",
    OWNBASE_SYSTEM_MICROPHONE: "0",
    OWNBASE_USER_DATA_DIR: data,
  };
  const app = await electron.launch({
    executablePath: PACKAGED,
    args: ARGS,
    env,
    // On Linux, Playwright adds --no-sandbox unless told otherwise; the app
    // is tested as people start it, with Chromium's sandbox.
    chromiumSandbox: true,
  });
  launched = { app, data };
  const page = await firstWindow(app);
  await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
  return { app, page, data, env };
}

for (const closing of ["app quit", "tray quit", "stopped-hosting window close"] as const) {
  test(`the last visible composer edit survives ${closing} and profile restart (N03)`, async () => {
    const first = await launchApp("ownbase-desktop-final-draft-");
    let app = first.app;
    let page = first.page;
    // The tray's menu is rebuilt as hosting starts; the last one is kept to click.
    await app.evaluate(({ Tray }) => {
      const setContextMenu = Tray.prototype.setContextMenu;
      Tray.prototype.setContextMenu = function (menu) {
        (globalThis as any).trayMenu = menu;
        return setContextMenu.call(this, menu);
      };
    });
    await hostWorkspace(page, "Final Draft Test", ownPort());
    await page.getByLabel("Username", { exact: true }).fill("draftowner");
    await page.getByLabel("Display name", { exact: true }).fill("Draft Owner");
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
    await expect(page.locator("textarea")).toBeVisible();
    await dismissWelcome(page);
    // Only the hosting question is answered, in the window's own dialog below.
    // A saving failure asks there too and, unanswered, keeps the window open
    // and makes this ordinary-close regression fail. The tray's quit already
    // says it stops hosting, so it does not ask. The native boxes, used only
    // when the page cannot ask, answer the same way.
    await app.evaluate(({ dialog }, closing) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as { title?: string };
        return {
          response:
            (options.title === "Stop hosting and quit?" && closing === "app quit") ||
            options.title === "Some of your writing is not saved"
              ? 1
              : 0,
          checkboxChecked: false,
        };
      }) as unknown as typeof dialog.showMessageBox;
    }, closing);
    if (closing === "stopped-hosting window close") await call(page, "hosting:stop");
    const marker = `the last keystroke before ${closing}`;
    // Neither the 250 ms composer debounce nor the 600 ms storage debounce is
    // awaited: the native close must capture and save the actual visible text.
    await page.locator("textarea").fill(marker);
    expect(readFileSync(join(first.data, "settings.json"), "utf8")).not.toContain(marker);
    const exited = app.waitForEvent("close");
    await app.evaluate(({ app, BrowserWindow }, closing) => {
      setTimeout(() => {
        if (closing === "app quit") app.quit();
        else if (closing === "tray quit")
          (globalThis as any).trayMenu.items
            .find((item: { label: string }) => item.label === "Stop hosting and quit")
            .click();
        else BrowserWindow.getAllWindows()[0]!.close();
      }, 0);
    }, closing);
    if (closing === "app quit")
      await page
        .getByRole("dialog", { name: "Quit OwnBase and stop the hosted workspace?" })
        .getByRole("button", { name: "Stop hosting and quit" })
        .click();
    await exited;
    expect(
      JSON.stringify(JSON.parse(readFileSync(join(first.data, "settings.json"), "utf8"))),
    ).toContain(marker);

    app = await electron.launch({
      executablePath: PACKAGED,
      args: ARGS,
      env: first.env,
    });
    launched = { app, data: first.data };
    page = await firstWindow(app);
    await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Start hosting Final Draft Test" }).click();
    await expect(page.locator("textarea")).toHaveValue(marker);
    await call(page, "hosting:stop");
  });
}

test("a window that loads the app's preload elsewhere is refused, and told nothing (REV-14, F09)", async () => {
  const { app, page } = await launchApp("ownbase-desktop-foreign-");
  // A second window with the app's own preload, showing another page: how a
  // stray or opened window would look to the main process.
  await app.evaluate(async ({ app, BrowserWindow }) => {
    const foreign = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: `${app.getAppPath()}/out/preload/index.cjs`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await foreign.loadURL("about:blank");
  });
  await expect.poll(() => app.windows().length).toBe(2);
  const foreign = app.windows().find((window) => window !== page)!;
  const refused = await foreign.evaluate(async () => {
    const outcome = async (reply: Promise<{ ok: boolean; error?: { message: string } }>) => {
      const answered = await reply;
      return answered.ok ? "accepted" : answered.error!.message;
    };
    const bridge = (window as any).ownbase;
    return {
      read: await outcome(bridge.invoke("storage:get", "servers")),
      write: await outcome(bridge.invoke("storage:set", "foreign", "written")),
      hosting: await outcome(bridge.invoke("hosting:status")),
    };
  });
  expect(refused).toEqual({
    read: expect.stringMatching(/did not come from the OwnBase window/),
    write: expect.stringMatching(/did not come from the OwnBase window/),
    hosting: expect.stringMatching(/did not come from the OwnBase window/),
  });

  // It listens for what the main process tells the app's own window, and hears none of it.
  await foreign.evaluate(() => {
    const heard: unknown[] = [];
    (window as any).heard = heard;
    const bridge = (window as any).ownbase;
    for (const event of ["hosting:changed", "deeplink", "lan:servers"])
      bridge.on(event, (payload: unknown) => heard.push({ event, payload }));
  });
  const hosted = await call(page, "hosting:start", { workspaceName: "Foreign-Test", port: 0 });
  await expect.poll(async () => (await call(page, "hosting:status")).phase).toBe("running");
  await call(page, "hosting:stop");
  expect(hosted.port).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  expect(await foreign.evaluate(() => (window as any).heard)).toEqual([]);
});

test("a video plays from its workspace's address, and media from any other address is never asked for", async () => {
  // The page's policy lets media load over http and https. What keeps that to
  // the videos someone pressed is the main process (VideoAddresses in
  // windowSecurity.ts), so this fails if it is missing, or put on too late.
  const { app, page } = await launchApp("ownbase-desktop-video-");
  await hostWorkspace(page, "Video Test", ownPort());
  await page.getByLabel("Username", { exact: true }).fill("videoowner");
  await page.getByLabel("Display name", { exact: true }).fill("Video Owner");
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
  await expect(page.locator("textarea")).toBeVisible();
  await dismissWelcome(page);

  // Elsewhere: it says what it was asked for, and sends a video on to another address.
  const asked: string[] = [];
  const elsewhere = createServer((request, response) => {
    asked.push(request.url!);
    if (request.url === "/page") {
      response.setHeader("content-type", "text/html");
      response.end(`<video src="/other-window" onerror="document.title = 'refused'"></video>`);
    } else response.writeHead(302, { location: "/after-redirect" }).end();
  });
  await new Promise<void>((done) => elsewhere.listen(0, "127.0.0.1", done));
  try {
    const origin = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;

    // Markup in the app's own page, each kind settled before what was asked is read.
    const settled = await page.evaluate(async (from) => {
      const kinds = [
        `<video src="${from}/video"></video>`,
        `<audio src="${from}/audio"></audio>`,
        `<video><source src="${from}/source" type="video/webm"></video>`,
        // Subtitles load only for a video that has something to play.
        `<video crossorigin="anonymous" src="blob:none"><track default src="${from}/track"></video>`,
        `<link rel="preload" as="track" crossorigin href="${from}/preload">`,
      ];
      const over = kinds.map((markup) => {
        const box = document.body.appendChild(document.createElement("div"));
        box.innerHTML = markup;
        const loads = box.querySelector("source, track") ?? box.firstElementChild!;
        return new Promise<string>((done) => {
          for (const end of ["error", "load"])
            loads.addEventListener(end, () => {
              done(`${loads.localName} ${end}`);
              box.remove();
            });
        });
      });
      return Promise.all(over);
    }, origin);
    expect(settled).toEqual([
      "video error",
      "audio error",
      "source error",
      "track error",
      "link error",
    ]);
    expect(asked).toEqual([]);

    // An address handed over is asked for, and where it redirects to is not.
    const handed = `/api/files/01J?media=${"a".repeat(64)}`;
    const play = await call<string>(page, "video:allow", origin + handed);
    await page.evaluate(
      (src) =>
        new Promise<void>((done) => {
          const video = document.createElement("video");
          video.onerror = () => done();
          video.src = src;
        }),
      play,
    );
    expect([...new Set(asked)]).toEqual([handed]);

    // Nor does a window with a session of its own play one, from its first request on.
    asked.length = 0;
    const title = await app.evaluate(async ({ BrowserWindow }, address) => {
      const other = new BrowserWindow({
        show: false,
        webPreferences: { partition: "elsewhere", sandbox: true },
      });
      const refused = new Promise<string>((done) =>
        other.webContents.on("page-title-updated", (_event, to) => to === "refused" && done(to)),
      );
      await other.loadURL(address);
      const said = await refused;
      other.destroy();
      return said;
    }, `${origin}/page`);
    expect(title).toBe("refused");
    expect(asked).not.toContain("/other-window");
  } finally {
    elsewhere.close();
  }

  // A video in a message plays from the workspace itself, not from memory.
  await page.locator('input[type="file"]').first().setInputFiles("tests/fixtures/clip.webm");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Play video clip.webm" }).click();
  const video = page.getByLabel("Video clip.webm");
  await expect(video).toHaveAttribute("src", /^http:.*\/api\/files\/[^/]+\?media=[a-f0-9]{64}$/);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0);
  await call(page, "hosting:stop");
});

test("a window that keeps crashing comes back where it was, Try again included (F08)", async () => {
  const { app, page } = await launchApp("ownbase-desktop-place-");
  await hostWorkspace(page, "Place Test", ownPort());
  await page.getByLabel("Username", { exact: true }).fill("placeowner");
  await page.getByLabel("Display name", { exact: true }).fill("Place Owner");
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
  await expect(page.locator("textarea")).toBeVisible();
  await dismissWelcome(page);
  const saved = page.getByRole("navigation").getByRole("button", { name: "Saved", exact: true });
  await saved.click();
  await expect(saved).toHaveAttribute("aria-current", "true");

  // The fourth crash in a minute asks; this answers Try again, and keeps count.
  await app.evaluate(({ dialog, BrowserWindow }) => {
    const seen = { asked: [] as string[][], loads: 0 };
    (globalThis as any).placeTest = seen;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      seen.asked.push((args.at(-1) as { buttons: string[] }).buttons);
      return { response: 0, checkboxChecked: false };
    }) as unknown as typeof dialog.showMessageBox;
    BrowserWindow.getAllWindows()[0]!.webContents.on("did-finish-load", () => void seen.loads++);
  });
  // The page reports where it is a moment after it gets there.
  await page.waitForTimeout(1_000);
  // Read through the main process: a crashed page's handle stays stale.
  const place = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      return contents
        ?.executeJavaScript(
          `(() => {
            const saved = [...document.querySelectorAll("nav button")].find(
              (button) => button.textContent.trim() === "Saved",
            );
            return saved && document.querySelector("textarea") ? saved.getAttribute("aria-current") : null;
          })()`,
        )
        .catch(() => null);
    });
  const loads = () => app.evaluate(() => (globalThis as any).placeTest.loads as number);
  for (let crash = 1; crash <= 4; crash++) {
    const before = await loads();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer(),
    );
    await expect.poll(loads, { timeout: 20_000 }).toBeGreaterThan(before);
    await expect.poll(place, { timeout: 20_000 }).toBe("true");
  }
  // Three came back by themselves; the fourth asked, and Try again kept the place.
  expect(await app.evaluate(() => (globalThis as any).placeTest.asked)).toEqual([
    ["Try again", "Open from the start", "Quit OwnBase"],
  ]);
  await app.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(
      "window.ownbase.invoke('hosting:stop')",
    );
  });
});

test("a workspace chosen to start with OwnBase starts when it opens, and at sign-in waits in the tray", async () => {
  const data = mkdtempSync(join(tmpdir(), "ownbase-desktop-launch-"));
  const scheduledBackups = mkdtempSync(join(tmpdir(), "ownbase-desktop-scheduled-"));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
  const env = {
    ...inherited,
    OWNBASE_TEST: "1",
    OWNBASE_SYSTEM_MICROPHONE: "0",
    OWNBASE_USER_DATA_DIR: data,
  };
  const executablePath = PACKAGED;
  let app = await electron.launch({ executablePath, env, args: ARGS });
  const killTree = () => {
    const pid = app.process().pid;
    if (process.platform === "win32" && pid)
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else app.process().kill("SIGKILL");
  };
  const named = async (port: number) =>
    (await (await fetch(`http://127.0.0.1:${port}/api/server-info`)).json()).workspaceName;
  /**
   * Quits while hosting, answering the stop-hosting question as a person
   * would: in the window's own dialog, or, with no window to ask in, the
   * native box that stands in for it.
   */
  const quitHosting = async (window?: Page) => {
    const closed = app.waitForEvent("close");
    await app.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({
        response: 1,
        checkboxChecked: false,
      })) as unknown as typeof dialog.showMessageBox;
      setTimeout(() => electronApp.quit(), 0);
    });
    if (window)
      await window
        .getByRole("dialog", { name: "Quit OwnBase and stop the hosted workspace?" })
        .getByRole("button", { name: "Stop hosting and quit" })
        .click();
    await closed;
  };
  try {
    let page = await firstWindow(app);
    await expect(page.getByText("Find your workspace", { exact: true })).toBeVisible();
    await hostWorkspace(page, "Launch Test", ownPort());
    await page.getByLabel("Username", { exact: true }).fill("launchowner");
    await page.getByLabel("Display name", { exact: true }).fill("Launch Owner");
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
    await expect(page.locator("textarea")).toBeVisible();
    await dismissWelcome(page);
    const hosted = await call(page, "hosting:status");

    // Both choices, made in the host dialog.
    await page.getByRole("button", { name: "Manage hosting", exact: true }).click();
    const live = page.getByRole("dialog", { name: "Workspace is live" });
    // The owner's own window is connected to it.
    await expect(live).toContainText("Connected now: 1 person");
    await live.getByRole("tab", { name: "Advanced", exact: true }).click();
    const choices = live.getByRole("group", { name: "When this computer starts" });
    const withApp = choices.getByRole("checkbox", {
      name: "Start hosting Launch Test when OwnBase opens",
    });
    await withApp.check();
    await expect(withApp).toBeChecked();
    const atSignIn = choices.getByRole("checkbox", {
      name: "Open OwnBase when you sign in to this computer",
    });
    await atSignIn.check();
    await expect(atSignIn).toBeChecked();
    expect(await call(page, "hosting:openAtLogin:get")).toBe(true);

    // Backed up by itself into a folder the system asked for: the first
    // backup is made at once.
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [chosen],
      })) as unknown as typeof dialog.showOpenDialog;
    }, scheduledBackups);
    await live.getByRole("tab", { name: "Backups", exact: true }).click();
    const automatic = live.getByRole("group", { name: "Automatic backups" });
    await automatic.getByRole("button", { name: "Back up automatically…" }).click();
    await expect(
      live.getByText(`Launch Test will be backed up every day into ${scheduledBackups}.`),
    ).toBeVisible();
    await expect
      .poll(
        () =>
          // A backup is staged in a `.ownbase-backup-…` folder that is renamed
          // into place, so it can vanish between the two reads: count only
          // finished ones.
          readdirSync(scheduledBackups).filter(
            (name) =>
              !name.startsWith(".ownbase-backup-") &&
              readdirSync(join(scheduledBackups, name)).includes("manifest.json"),
          ).length,
      )
      .toBe(1);
    // The manifest appears before verification finishes. Wait for the host to
    // record the completed scheduled backup, not merely its staged files.
    await expect
      .poll(async () =>
        (await call(page, "hosting:list")).workspaces.find(
          (workspace: { folder: string }) => workspace.folder === hosted.folder,
        ),
      )
      .toMatchObject({
        lastBackupAt: expect.any(Number),
        autoBackup: { lastAt: expect.any(Number) },
        autoBackupError: null,
      });
    await expect(automatic).toContainText(
      /OwnBase backs up Launch Test every day to .+ and keeps the newest 7\./,
    );
    // Keep an enabled backup destination present until the app has quit;
    // verification, pruning and later launches may still need the folder.

    // Waking from sleep announces the workspace again, and it keeps answering
    // and can still be found on the network, here by this app's own browser.
    await app.evaluate(({ powerMonitor }) => powerMonitor.emit("resume"));
    expect(await named(hosted.port)).toBe("Launch Test");
    await expect
      .poll(
        async () =>
          ((await call(page, "lan:snapshot")) as { name: string }[]).some(
            (server) => server.name === "Launch Test",
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await quitHosting(page);

    // Opened by the OS at sign-in: hosting starts, and no window opens.
    app = await electron.launch({ executablePath, env, args: ["--hidden", ...ARGS] });
    await expect.poll(() => named(hosted.port).catch(() => null)).toBe("Launch Test");
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
    await quitHosting();

    // Opened by a person: the window opens, and hosting starts with it.
    app = await electron.launch({ executablePath, env, args: ARGS });
    page = await firstWindow(app);
    await expect.poll(() => named(hosted.port).catch(() => null)).toBe("Launch Test");
    await expect(page.locator("textarea")).toBeVisible();
    await call(page, "hosting:setStartOnLaunch", null);
    const list = await call(page, "hosting:list");
    expect(list.workspaces[0]).toMatchObject({ name: "Launch Test", startsOnLaunch: false });
    await quitHosting(page);
  } finally {
    try {
      killTree();
    } catch {
      // Already quit: the directory removes below regardless.
    }
    for (const directory of [data, scheduledBackups]) {
      try {
        rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        // A fixture still held open must not hide why the test failed.
      }
    }
  }
});

// The release's Mac and Linux jobs run only these, on the app each built. The
// rest of the file is Windows behaviour: the tray, closing to it, quitting.
async function bootHostAndHuddle(prefix: string, name: string, shot: string) {
  const { app, page } = await launchApp(prefix);
  expect(await app.evaluate(({ app }) => app.getName())).toBe("OwnBase");
  await expect(page).toHaveTitle("OwnBase");
  type CreatedWith = { getLastWebPreferences(): { sandbox?: boolean } };
  expect(
    await app.evaluate(
      ({ BrowserWindow }) =>
        (
          BrowserWindow.getAllWindows()[0]!.webContents as unknown as CreatedWith
        ).getLastWebPreferences().sandbox,
    ),
  ).toBe(true);

  // The server runs inside the app, on Node's built-in SQLite.
  await hostWorkspace(page, `${name} Test`);
  await page.getByLabel("Username", { exact: true }).fill(`${name.toLowerCase()}owner`);
  await page.getByLabel("Display name", { exact: true }).fill(`${name} Owner`);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
  await expect(page.locator("textarea")).toBeVisible();
  await dismissWelcome(page);
  const status = await call(page, "hosting:status");
  const web = await fetch(`http://127.0.0.1:${status.port}/`);
  expect(web.status).toBe(200);
  expect(await web.text()).toContain('<div id="root">');

  // A huddle opens the microphone, which macOS only allows an app that says why.
  await page.getByRole("button", { name: "Start a huddle", exact: true }).click();
  const check = page.getByRole("dialog", { name: "Choose your microphone and camera" });
  await expect(check.getByText(/^Listening to/)).toBeVisible();
  await check.getByRole("button", { name: "Join huddle", exact: true }).click();
  await expect(page.getByText("Huddle in #general", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await page.screenshot({ path: shot });
  await call(page, "hosting:stop");
  return { app, page };
}

test("packaged Mac app boots with sandbox, hosts a workspace, serves the web client, and joins a huddle", async ({}, info) => {
  test.skip(process.platform !== "darwin", "the Mac app is built and tested on macOS");
  // GitHub's Intel Macs vary: usually 12 to 30 seconds, once 57, and once past
  // the usual minute, which stopped a release (run 52281886740). An app that
  // hangs still fails, only later.
  test.setTimeout(180_000);
  await bootHostAndHuddle("ownbase-desktop-mac-", "Mac", info.outputPath("mac.png"));
});

test("packaged Linux app boots with sandbox, hosts a workspace, serves the web client, and joins a huddle", async ({}, info) => {
  test.skip(process.platform !== "linux", "the Linux app is built and tested on Linux");
  const { app } = await bootHostAndHuddle(
    "ownbase-desktop-linux-",
    "Linux",
    info.outputPath("linux.png"),
  );
  // Chromium's own sandbox, not only the page's: started without it, the
  // app would still say sandbox above, while every renderer ran unconfined.
  expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch("no-sandbox"))).toBe(false);
  // Electron reports `sandboxed` on Windows and macOS only. On Linux a
  // sandboxed renderer runs under a seccomp-bpf filter, which the kernel
  // shows as mode 2; without the sandbox it is 0.
  const renderers = await app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .filter((metric) => metric.type === "Tab")
      .map((metric) => metric.pid),
  );
  expect(renderers.length).toBeGreaterThan(0);
  for (const pid of renderers)
    expect(readFileSync(`/proc/${pid}/status`, "utf8")).toMatch(/^Seccomp:\s+2$/m);
});

import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNREAD, freePort } from "../support/server.js";
import { base, eachScenarioHasAWorkspace } from "../support/workspace.js";
import {
  openAuthCard,
  reachAuthCard,
  register,
  signIn,
  takesTyping,
  totp,
} from "../support/auth.js";

// Signing in and getting in: the served workspace, deactivation, guests,
// invite links and two-step sign-in.

eachScenarioHasAWorkspace();

test(
  "a browser served by a workspace offers that workspace without being asked",
  { tag: "@unowned" },
  async ({ page }) => {
    await page.goto(base);
    // The page came from the workspace, so there is nothing to look up: it goes
    // straight to signing in, named, with no address to type.
    await expect(page.getByRole("heading", { name: "Product Test" })).toBeVisible();
    await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("192.168.1.42:8543 or chat.yourteam.dev")).toHaveCount(0);

    // The way back to the full list is still there for a second workspace.
    await page.getByRole("button", { name: "All workspaces", exact: true }).click();
    await expect(page.getByPlaceholder("192.168.1.42:8543 or chat.yourteam.dev")).toBeVisible();
    await expect(page.getByText("serving this page")).toBeVisible();
  },
);

test("a reload signs in on the socket the page opened before the app ran, and signing out leaves none", async ({
  page,
}) => {
  await signIn(page, "alice");
  const sockets: { hello: boolean }[] = [];
  page.on("websocket", (ws) => {
    const socket = { hello: false };
    sockets.push(socket);
    ws.on("framesent", ({ payload }) => {
      if (String(payload).includes('"hello"')) socket.hello = true;
    });
  });
  // The app's own file waits for a socket, so only the page can have opened it.
  await page.route("**/assets/index-*.js", async (route) => {
    await expect.poll(() => sockets.length).toBe(1);
    await route.continue();
  });
  await page.reload();
  await takesTyping(page.locator("textarea"));
  expect(sockets).toEqual([{ hello: true }]);
  await page.unroute("**/assets/index-*.js");

  await page.getByRole("button", { name: /, your account$/ }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Sign out of this workspace?", exact: true })
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  expect(sockets).toHaveLength(1);
});

test("deactivating someone signs them out of the app they already have open", async ({
  browser,
}) => {
  const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const leaverContext = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const ownerPage = await ownerContext.newPage();
  const leaverPage = await leaverContext.newPage();
  try {
    // Alice registered first, so she owns this workspace.
    await signIn(ownerPage, "alice");
    await register(leaverPage, "frank");
    await expect(leaverPage.locator("textarea")).toBeVisible();

    await ownerPage.getByRole("button", { name: /, workspace menu$/ }).click();
    await ownerPage.getByRole("menuitem", { name: "People", exact: true }).click();
    const dialog = ownerPage.getByRole("dialog", { name: "People" });
    await expect(dialog).toBeVisible();

    // The owner's own row offers nothing: you cannot lock yourself out.
    const ownerRow = dialog.locator("li").filter({ hasText: "@alice" });
    await expect(ownerRow.getByRole("button")).toHaveCount(0);

    const leaverRow = dialog.locator("li").filter({ hasText: "@frank" });
    await leaverRow.getByRole("button", { name: "Actions for frank", exact: true }).click();
    await ownerPage.getByRole("menuitem", { name: "Deactivate", exact: true }).click();
    // It signs someone out everywhere, so it asks first.
    await ownerPage
      .getByRole("dialog", { name: /^Deactivate / })
      .getByRole("button", { name: "Deactivate", exact: true })
      .click();
    await expect(dialog.getByText("frank is deactivated and signed out everywhere.")).toBeVisible();
    // Deactivated accounts drop out of the list, and are still reachable behind
    // a toggle, because reactivating is the other half of this.
    await expect(leaverRow).toHaveCount(0);
    await dialog.getByRole("button", { name: /Show 1 deactivated account/ }).click();
    await expect(
      dialog.locator("li").filter({ hasText: "@frank" }).getByText("Deactivated"),
    ).toBeVisible();

    // And the workspace remembers who did it.
    await dialog.getByRole("button", { name: "Show recent changes", exact: true }).click();
    await expect(
      dialog.getByRole("region", { name: "Recent changes" }).getByText("You deactivated frank"),
    ).toBeVisible();

    // Frank's open app does not keep working: it drops back to the join
    // screen, which may go straight to this workspace's sign-in.
    await expect(
      leaverPage
        .getByPlaceholder("192.168.1.42:8543 or chat.yourteam.dev")
        .or(leaverPage.getByLabel("Username", { exact: true }))
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(leaverPage.locator("textarea")).toHaveCount(0);
    // It says why rather than leaving a blank form.
    await expect(leaverPage.getByText(/^You were signed out of /)).toBeVisible();

    // And signing back in from that same screen is refused, saying why.
    await openAuthCard(leaverPage);
    await expect(leaverPage.getByLabel("Username", { exact: true })).toBeVisible();
    const signInTab = leaverPage.getByRole("tab", { name: "Sign in", exact: true }).first();
    if (await signInTab.isVisible().catch(() => false)) await signInTab.click();
    await leaverPage.getByLabel("Username", { exact: true }).fill("frank");
    await leaverPage.getByLabel("Password", { exact: true }).fill("password123");
    await leaverPage.getByRole("button", { name: "Sign in", exact: true }).last().click();
    await expect(leaverPage.getByRole("alert")).toHaveText(
      "This account is deactivated. Ask an admin of the workspace to reactivate it.",
    );
    await expect(leaverPage.locator("textarea")).toHaveCount(0);
    await expect(leaverPage.getByLabel("Username", { exact: true })).toBeVisible();
  } finally {
    await ownerContext.close().catch(() => {});
    await leaverContext.close().catch(() => {});
  }
});

test("a visitor joins with only a name where guests are allowed, and can keep it as an account", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const guestData = mkdtempSync(join(tmpdir(), "ownbase-e2e-guest-"));
  const guestServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      guestData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Guest Team",
      "--no-rate-limits",
      "--access-policy",
      "guest_allowed",
    ],
    UNREAD,
  );
  const context = await browser.newContext();
  try {
    await expect
      .poll(async () => {
        try {
          return (await fetch(`${origin}/api/health`)).status;
        } catch {
          return 0;
        }
      })
      .toBe(200);
    const owner = (await (
      await fetch(`${origin}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "olivia", displayName: "Olivia", password: "password123" }),
      })
    ).json()) as { token: string; user: { id: string } };
    const call = async (path: string, body?: unknown) =>
      (
        await fetch(`${origin}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            authorization: `Bearer ${owner.token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      ).json();
    const { channels } = await call("/api/channels");
    const general = channels.find((c: { name: string }) => c.name === "general");
    await call("/api/channels", { type: "private", name: "leadership" });
    const messages = async () =>
      (
        (await call(`/api/channels/${general.id}/messages`)).messages as {
          text: string;
          userId: string;
        }[]
      ).map((m) => `${m.userId}:${m.text}`);

    const page = await context.newPage();
    // Anything the app asks for that a guest is refused: the app should not ask.
    const refused: string[] = [];
    page.on("response", async (response) => {
      if (response.status() !== 403) return;
      const body = await response.text().catch(() => "");
      if (body.includes("guest_not_allowed")) refused.push(response.url());
    });
    await page.goto(origin);

    // No username, password or invite: a display name, and Join as guest.
    const guestTab = page.getByRole("tab", { name: "Join as guest", exact: true });
    await expect(guestTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
    await page.getByLabel("Display name", { exact: true }).fill("Visiting Vic");
    await page.screenshot({ path: test.info().outputPath("guest-join.png") });
    await page.getByRole("button", { name: "Join as guest", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message #general", exact: true });
    await expect(composer).toBeVisible();
    const nav = page.getByRole("navigation").first();
    await expect(nav.getByText("Guest", { exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "New channel", exact: true })).toHaveCount(0);
    await expect(nav.getByText("leadership")).toHaveCount(0);
    // Nothing asks a guest to stay before they have said anything (UX-44).
    const offer = nav.getByRole("region", { name: "You're a guest for a day", exact: true });
    await expect(offer).toHaveCount(0);
    const sidebarWidth = () => nav.evaluate((el) => el.getBoundingClientRect().width);
    const widthBefore = await sidebarWidth();

    await composer.fill("hello from a guest");
    await composer.press("Enter");
    await expect.poll(messages).toContainEqual(expect.stringMatching(/:hello from a guest$/));
    await expect(offer).toBeVisible();
    await expect(offer).toContainText("your name and your messages");
    await expect(composer).toBeFocused();
    // The sidebar is as wide as what it holds; the offer's words must not widen it.
    expect(await sidebarWidth()).toBe(widthBefore);
    // A phone on its side: the drawer scrolls as one column, with the offer
    // after the last channel and the account panel after the offer.
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(offer).toBeAttached();
    const edges = (locator: Locator) =>
      locator.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      });
    const lastRow = await edges(nav.locator(".channel-item").last());
    const offerBox = await edges(offer);
    expect(offerBox.top).toBeGreaterThanOrEqual(lastRow.bottom);
    expect((await edges(nav.locator(".user-panel"))).top).toBeGreaterThanOrEqual(offerBox.bottom);
    await page.setViewportSize(wide);
    await expect(composer).toBeVisible();
    const [guestMessage] = (await messages()).filter((m) => m.endsWith(":hello from a guest"));
    const guest = guestMessage!.split(":")[0]!;
    // Everyone else sees who wrote it, marked as a guest.
    await expect(
      page
        .getByRole("article")
        .filter({ hasText: "hello from a guest" })
        .getByText("Guest", { exact: true }),
    ).toBeVisible();

    await page.screenshot({ path: test.info().outputPath("guest-workspace.png") });
    // A reload resumes the same guest, still offered to stay until they answer.
    await page.reload();
    await expect(composer).toBeVisible();
    await expect(nav.getByText("Guest", { exact: true })).toBeVisible();
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(offer).toHaveCount(0);
    // Put away for good: the guest's message is on screen again, and no offer.
    await page.reload();
    await expect(
      page.getByRole("article").filter({ hasText: "hello from a guest" }).first(),
    ).toBeVisible();
    await expect(offer).toHaveCount(0);

    // Keeping the identity as an account: same person, now a member.
    await nav.getByRole("button", { name: /, workspace menu$/ }).click();
    await page.getByRole("menuitem", { name: "Create an account", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create an account", exact: true });
    // The button works before anything is typed: sent empty, the form says
    // what is missing beside each field and puts the cursor in the first.
    await dialog.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(dialog.getByLabel("Username", { exact: true })).toBeFocused();
    await expect(dialog.getByLabel("Username", { exact: true })).toHaveAccessibleDescription(
      /^Choose a username\./,
    );
    await expect(dialog.getByLabel("Password", { exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await dialog.getByLabel("Username", { exact: true }).fill("vic");
    await dialog.getByLabel("Password", { exact: true }).fill("password123");
    await dialog.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(nav.getByRole("button", { name: "New channel", exact: true })).toBeVisible();
    await expect(nav.getByText("Guest", { exact: true })).toHaveCount(0);
    await composer.fill("now with an account");
    await composer.press("Enter");
    await expect.poll(messages).toContain(`${guest}:now with an account`);
    expect(refused).toEqual([]);
  } finally {
    await context.close().catch(() => {});
    if (guestServer.exitCode === null) {
      const exited = new Promise((resolve) => guestServer.once("exit", resolve));
      guestServer.kill();
      await exited;
    }
    rmSync(guestData, { recursive: true, force: true });
  }
});

test("an invite link lets someone into an invite-only workspace from a browser, and a message link opens its message", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // A workspace of its own, invite-only, so the code the link carries is what
  // lets the new person in.
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const inviteData = mkdtempSync(join(tmpdir(), "ownbase-e2e-invite-"));
  const inviteServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      inviteData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Rocket Team",
      "--invite-only",
      "--no-rate-limits",
    ],
    UNREAD,
  );
  const contexts: BrowserContext[] = [];
  try {
    await expect
      .poll(async () => {
        try {
          return (await fetch(`${origin}/api/health`)).status;
        } catch {
          return 0;
        }
      })
      .toBe(200);

    // The owner, created from this machine, which needs no claim code.
    const registered = await (
      await fetch(`${origin}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "hana", displayName: "Hana", password: "password123" }),
      })
    ).json();
    const auth = {
      authorization: `Bearer ${registered.token}`,
      "content-type": "application/json",
    };
    const { channels } = await (await fetch(`${origin}/api/channels`, { headers: auth })).json();
    const general = channels.find((c: { name: string }) => c.name === "general");
    const post = async (text: string) => {
      const response = await fetch(`${origin}/api/channels/${general.id}/messages`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ text }),
      });
      expect(response.status).toBe(201);
      return (await response.json()).message as { id: string };
    };
    // A message far enough back that opening it means going to find it.
    const plan = await post("The launch plan lives in the design doc");
    for (let i = 0; i < 80; i++) await post(`standup note ${i}`);
    const latest = await post("Latest update before the invite");
    const messageLink = (id: string) => `${origin}/#/c/${general.id}/m/${id}`;

    const host = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    contexts.push(host);
    const hostPage = await host.newPage();
    await hostPage.goto(origin);
    await hostPage.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      {
        url: origin,
        token: registered.token,
        workspaceName: "Rocket Team",
        handle: "hana",
        lastUsedAt: Date.now(),
      },
    );
    await hostPage.reload();
    await expect(
      hostPage.getByText("Latest update before the invite", { exact: true }),
    ).toBeVisible();

    // The link is a browser's, built on the address this browser uses. That
    // address is this computer's own, and the dialog says so.
    await hostPage.getByRole("button", { name: /, workspace menu$/ }).click();
    await hostPage.getByRole("menuitem", { name: "Invite people", exact: true }).click();
    const dialog = hostPage.getByRole("dialog", { name: "Invite people" });
    const link = dialog.locator("code").filter({ hasText: "/#/join/" });
    await expect(link).toBeVisible();
    const code = (await link.textContent())!.trim().split("/#/join/")[1]!;
    const inviteLink = `${origin}/#/join/${code}`;
    await expect(dialog.getByText(inviteLink, { exact: true })).toBeVisible();
    await expect(
      dialog.getByText(`ownbase://join?host=127.0.0.1:${port}&code=${code}`, { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText(/reaches only this computer/)).toBeVisible();
    await dialog.getByRole("button", { name: "Copy link", exact: true }).click();
    expect(await hostPage.evaluate(() => navigator.clipboard.readText())).toBe(inviteLink);

    // A browser gives no Clipboard API to a page served over plain http from
    // another computer, which is how a workspace on a network is usually
    // reached. Copying still works there, from inside the dialog too.
    await hostPage.evaluate(() => {
      const api = Object.getOwnPropertyDescriptor(Clipboard.prototype, "writeText")!;
      Object.defineProperty(Clipboard.prototype, "writeText", { ...api, value: undefined });
      (window as unknown as { restoreClipboard: () => void }).restoreClipboard = () =>
        Object.defineProperty(Clipboard.prototype, "writeText", api);
    });
    await dialog.getByRole("button", { name: "Copy desktop link", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    expect(await hostPage.evaluate(() => navigator.clipboard.readText())).toBe(
      `ownbase://join?host=127.0.0.1:${port}&code=${code}`,
    );
    await hostPage.evaluate(() =>
      (window as unknown as { restoreClipboard: () => void }).restoreClipboard(),
    );
    await hostPage.keyboard.press("Escape");

    // Someone who has never been here opens it: the account form, code filled in.
    const guest = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    contexts.push(guest);
    const guestPage = await guest.newPage();
    await guestPage.goto(inviteLink);
    await expect(guestPage.getByRole("heading", { name: "Rocket Team" })).toBeVisible();
    await expect(guestPage.getByLabel("Invite code", { exact: true })).toHaveValue(code);
    // Read once, and gone from the address, so a reload or the history does not hold it.
    await expect(guestPage).toHaveURL(`${origin}/`);
    await guestPage.getByLabel("Username", { exact: true }).fill("ivy");
    await guestPage.getByLabel("Display name", { exact: true }).fill("Ivy");
    await guestPage.getByLabel("Password", { exact: true }).fill("password123");
    await guestPage.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
    await expect(guestPage.locator("textarea")).toBeVisible();
    await expect(
      guestPage.getByText("Latest update before the invite", { exact: true }),
    ).toBeVisible();

    // Copying a message's link gives the browser form of it.
    const latestRow = hostPage.locator(`[data-mid="${latest.id}"]`);
    await latestRow.hover();
    await latestRow.getByRole("button", { name: "More actions", exact: true }).click();
    await hostPage.getByRole("menuitem", { name: "Copy link to message", exact: true }).click();
    expect(await hostPage.evaluate(() => navigator.clipboard.readText())).toBe(
      messageLink(latest.id),
    );

    // Pasted into the address bar of the page already open, a message link
    // goes to the message, however far back it is.
    const planText = guestPage.getByText("The launch plan lives in the design doc", {
      exact: true,
    });
    await expect(planText).toHaveCount(0);
    await guestPage.goto(messageLink(plan.id));
    await expect(planText).toBeInViewport();
    // The link is taken out of the address, which names the conversation instead.
    await expect(guestPage).toHaveURL(`${origin}/#/c/${general.id}`);

    // Opened by someone signed out, it waits for them to sign in.
    const later = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    contexts.push(later);
    const laterPage = await later.newPage();
    await laterPage.goto(messageLink(plan.id));
    await laterPage.getByLabel("Username", { exact: true }).fill("ivy");
    await laterPage.getByLabel("Password", { exact: true }).fill("password123");
    await laterPage.getByLabel("Password", { exact: true }).press("Enter");
    await expect(
      laterPage.getByText("The launch plan lives in the design doc", { exact: true }),
    ).toBeInViewport();

    // A link to a message, sent in a message, opens it in place rather than
    // in another tab of the app.
    const planForHost = hostPage.getByText("The launch plan lives in the design doc", {
      exact: true,
    });
    await expect(planForHost).toHaveCount(0);
    await post(`${messageLink(plan.id)} is where the plan is`);
    const sent = hostPage.getByRole("link", { name: messageLink(plan.id), exact: true });
    await expect(sent).toBeInViewport({ ratio: 1 });
    const pagesBefore = host.pages().length;
    // At the start of the link: hovering the message raises its toolbar over
    // the far end of a line this long.
    await sent.click({ position: { x: 6, y: 6 } });
    await expect(planForHost).toBeInViewport();
    expect(host.pages()).toHaveLength(pagesBefore);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (inviteServer.exitCode === null) {
      const exited = new Promise((resolve) => inviteServer.once("exit", resolve));
      inviteServer.kill();
      await exited;
    }
    rmSync(inviteData, { recursive: true, force: true });
  }
});

test("two-step sign-in asks for the app's code, takes a recovery code once, and an admin can turn it off (E11)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const contexts: BrowserContext[] = [];
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    contexts.push(context);
    return context.newPage();
  };
  /** The password, then the card's second step; stops where a code is asked for. */
  const password = async (page: Page, handle: string) => {
    await reachAuthCard(page);
    const signInTab = page.getByRole("tab", { name: "Sign in", exact: true }).first();
    if (await signInTab.isVisible().catch(() => false)) await signInTab.click();
    await page.getByLabel("Username", { exact: true }).fill(handle);
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  };
  try {
    // Bobby turns it on in Account settings, under Security.
    const laptop = await open();
    await signIn(laptop, "bobby");
    await laptop.getByRole("button", { name: /, your account$/ }).click();
    await laptop.getByRole("menuitem", { name: "Account settings", exact: true }).click();
    const settings = laptop.getByRole("dialog", { name: "Account settings", exact: true });
    await settings.getByRole("tab", { name: "Security", exact: true }).click();
    const section = settings.getByRole("region", { name: "Two-step sign-in", exact: true });
    await section.getByRole("button", { name: "Set up two-step sign-in", exact: true }).click();
    await section.getByLabel("Current password", { exact: true }).fill("password123");
    await section.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      section.getByRole("img", { name: "QR code for your authenticator app", exact: true }),
    ).toBeVisible();
    // Typed by hand, as someone whose phone cannot scan would.
    const key = (await section.getByText(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/).textContent())!.replace(
      / /g,
      "",
    );
    const step = () => Math.floor(Date.now() / 30_000);
    await section.getByLabel("Code from the app", { exact: true }).fill(totp(key, step()));
    await section.getByRole("button", { name: "Turn on", exact: true }).click();
    const list = section.getByRole("list", { name: "Recovery codes", exact: true });
    await expect(list.getByRole("listitem")).toHaveCount(10);
    const codes = await list.getByRole("listitem").allTextContents();
    await section.getByRole("button", { name: "Done", exact: true }).click();
    await expect(section.getByText("10 recovery codes left.", { exact: true })).toBeVisible();

    // Another browser asks for the code after the password. The one that
    // turned it on is spent, so the app's next one is given.
    const phone = await open();
    await password(phone, "bobby");
    const code = phone.getByLabel("Code", { exact: true });
    await expect(code).toBeFocused();
    await code.fill("000000");
    await phone.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(phone.getByRole("alert")).toContainText("That code is not right.");
    await code.fill(totp(key, step() + 1));
    await phone.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(phone.locator("textarea")).toBeVisible();

    // A recovery code in place of the app, once, and said so before going in.
    const borrowed = await open();
    await password(borrowed, "bobby");
    await borrowed
      .getByRole("button", { name: "Use a recovery code instead", exact: true })
      .click();
    await borrowed.getByLabel("Recovery code", { exact: true }).fill(codes[0]!.toUpperCase());
    await borrowed.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(borrowed.getByRole("status")).toContainText(
      "You signed in with a recovery code. You have 9 left",
    );
    await borrowed.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(borrowed.locator("textarea")).toBeVisible();
    const again = await open();
    await password(again, "bobby");
    await again.getByRole("button", { name: "Use a recovery code instead", exact: true }).click();
    await again.getByLabel("Recovery code", { exact: true }).fill(codes[0]!);
    await again.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(again.getByRole("alert")).toContainText(
      "That recovery code is not right, or has been used.",
    );

    // Alice, who owns the workspace, turns it off for him from People.
    const owner = await open();
    await signIn(owner, "alice");
    await owner.getByRole("button", { name: /, workspace menu$/ }).click();
    await owner.getByRole("menuitem", { name: "People", exact: true }).click();
    const people = owner.getByRole("dialog", { name: "People" });
    await people
      .locator("li")
      .filter({ hasText: "@bobby" })
      .getByRole("button", { name: "Actions for bobby", exact: true })
      .click();
    await owner.getByRole("menuitem", { name: "Reset two-step sign-in", exact: true }).click();
    await people.getByRole("button", { name: "Turn off two-step sign-in", exact: true }).click();
    await expect(people.getByText("bobby's two-step sign-in is off.")).toBeVisible();

    // His password alone signs him in now, and his signed-in browsers stay so.
    const after = await open();
    await signIn(after, "bobby");
    await expect(phone.locator("textarea")).toBeVisible();
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
});

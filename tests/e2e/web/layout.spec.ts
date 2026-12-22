import { test, expect, type Locator } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNREAD } from "../support/server.js";
import { base, eachScenarioHasAWorkspace } from "../support/workspace.js";
import { signIn } from "../support/auth.js";
import { makesTouches } from "../support/media.js";
import { atRest, expectInsideViewport, expectMainCovered } from "../support/screen.js";

// The layout at each window size, dialogs that keep their parts in sight, and
// a phone's touch and bottom bar.

eachScenarioHasAWorkspace();

test("the layout holds at phone, tablet, laptop and short-window sizes", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const port = 18549;
  const origin = `http://127.0.0.1:${port}`;
  const layoutData = mkdtempSync(join(tmpdir(), "ownbase-e2e-layout-"));
  const layoutServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      layoutData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Layout Team",
      "--no-rate-limits",
    ],
    UNREAD,
  );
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
    const { token } = await (
      await fetch(`${origin}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "hana", displayName: "Hana", password: "password123" }),
      })
    ).json();
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const { channels } = await (await fetch(`${origin}/api/channels`, { headers: auth })).json();
    const general = channels.find((c: { name: string }) => c.name === "general");
    let root = "";
    for (let i = 1; i <= 30; i++) {
      const { message } = await (
        await fetch(`${origin}/api/channels/${general.id}/messages`, {
          method: "POST",
          headers: auth,
          body: JSON.stringify({
            text:
              i === 30
                ? "The newest message, long enough to wrap on a phone: " +
                  "a-very-long-unbroken-address-that-must-not-push-the-page-sideways.example.com"
                : `Line ${i}`,
          }),
        })
      ).json();
      if (i === 29) root = message.id;
    }
    await fetch(`${origin}/api/channels/${general.id}/messages`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "A reply", threadRootId: root }),
    });

    // Pixel baselines would compare this browser's fonts with CI's, so the
    // layout is measured instead; screenshots are kept for a person to look at.
    for (const size of [
      { name: "phone", width: 390, height: 844 },
      { name: "tablet", width: 768, height: 1024 },
      { name: "small laptop", width: 900, height: 700 },
      { name: "laptop", width: 1024, height: 768 },
      { name: "short", width: 1280, height: 600 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
      });
      const page = await context.newPage();
      await page.goto(origin);
      await page.evaluate(
        (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
        { url: origin, token, workspaceName: "Layout Team", handle: "hana", lastUsedAt: 1 },
      );
      await page.goto(`${origin}/#/c/${general.id}`);
      await page.reload();
      const composer = page.locator("textarea");
      await expect(composer).toBeVisible();
      const newest = page.getByText("The newest message", { exact: false });
      await expect(newest).toBeInViewport();

      const box = async (locator: import("@playwright/test").Locator) => {
        await atRest(page);
        return (await locator.boundingBox())!;
      };
      const header = await box(page.locator(".channel-header"));
      const timeline = await box(page.locator('[aria-label="Message history"]'));
      const composerShell = await box(page.locator(".composer-shell"));
      const where = `${size.name} ${size.width}×${size.height}`;
      // Nothing makes the page scroll sideways, not even a long address.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        where,
      ).toBe(true);
      // Header, timeline and composer stack in order, inside the window.
      expect(header.y, where).toBeGreaterThanOrEqual(0);
      expect(header.y + header.height, where).toBeLessThanOrEqual(timeline.y + 1);
      expect(timeline.y + timeline.height, where).toBeLessThanOrEqual(composerShell.y + 1);
      expect(composerShell.y + composerShell.height, where).toBeLessThanOrEqual(size.height + 1);
      expect(timeline.height, where).toBeGreaterThan(size.height / 4);
      // The newest message sits above the composer, not under it.
      const newestBox = await box(newest);
      expect(newestBox.y + newestBox.height, where).toBeLessThanOrEqual(composerShell.y + 1);

      const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
      const openNavigation = page.getByRole("button", { name: "Open navigation", exact: true });
      const drawer = size.width <= 760 || size.height <= 480;
      if (drawer) {
        await expect(navigation, where).toBeHidden();
        await expect(openNavigation, where).toBeVisible();
      } else {
        await expect(navigation, where).toBeVisible();
        await expect(openNavigation, where).toBeHidden();
        // Discord's rail of workspaces (72 px) beside the channels column (240 px).
        expect((await box(navigation)).width, where).toBe(312);
      }
      await page.screenshot({ path: info.outputPath(`layout-${size.name}.png`) });

      // A thread sits beside the conversation where there is room, and
      // covers it as a sheet on a phone.
      const rootRow = page.locator(`[data-mid="${root}"]`);
      await page.getByRole("button", { name: "1 reply", exact: true }).click();
      const thread = page.getByRole("complementary", { name: "Thread", exact: true });
      await expect(thread).toBeVisible();
      const threadBox = await box(thread);
      if (size.width <= 760) {
        expect(threadBox.width, where).toBe(size.width);
        await expectMainCovered(page, where);
      } else if (size.width < 1024) {
        // Between a phone and a laptop it is a sheet over the conversation,
        // which would otherwise be squeezed to a sliver beside it, set in from
        // the window's edge like the conversation's own card.
        expect(threadBox.x + threadBox.width, where).toBeCloseTo(size.width - 8, 0);
        expect(threadBox.width, where).toBe(420);
        await expectMainCovered(page, where);
      } else {
        expect(threadBox.x + threadBox.width, where).toBeLessThanOrEqual(size.width + 1);
        const narrowed = await box(page.locator('[aria-label="Message history"]'));
        expect(narrowed.x + narrowed.width, where).toBeLessThanOrEqual(threadBox.x + 1);
        expect(narrowed.width, where).toBeGreaterThan(280);
        await expect(rootRow, where).toBeVisible();
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        where,
      ).toBe(true);
      await page.screenshot({ path: info.outputPath(`layout-${size.name}-thread.png`) });
      await context.close();
    }
  } finally {
    if (layoutServer.exitCode === null) {
      const exited = new Promise((resolve) => layoutServer.once("exit", resolve));
      layoutServer.kill();
      await exited;
    }
    rmSync(layoutData, { recursive: true, force: true });
  }
});

test("a dialog keeps its name, its sections and its buttons in sight, and scrolls only what is read", async ({
  page,
}) => {
  // Enough people that choosing who to message is a list to scroll.
  for (let i = 1; i <= 12; i++) {
    const registered = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: `guest${i}`,
        displayName: `Person ${String(i).padStart(2, "0")}`,
        password: "password123",
      }),
    });
    expect(registered.status).toBe(201);
  }
  // A short window, where every section of the settings is longer than the dialog.
  await page.setViewportSize({ width: 1280, height: 620 });
  await signIn(page, "alice");
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  /**
   * Loaded, and done arriving. A dialog says it is loading in a smaller one
   * first, and grows a little as it appears.
   */
  const settled = async (dialog: Locator, loaded: Locator) => {
    await expect(loaded).toBeVisible();
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  };
  const scrolled = (locator: Locator) => locator.evaluate((el) => el.scrollTop);

  await page.getByRole("button", { name: /, your account$/ }).click();
  await page.getByRole("menuitem", { name: "Account settings" }).click();
  const settings = page.getByRole("dialog", { name: "Account settings", exact: true });
  const voice = settings.getByRole("tab", { name: "Voice & video", exact: true });
  await settled(settings, voice);
  await voice.click();
  const section = settings.getByRole("tabpanel", { name: "Voice & video", exact: true });
  const content = section.locator(".dialog-scroll");
  const title = section.getByRole("heading", { name: "Voice & video", exact: true });
  const name = settings.getByRole("heading", { name: "Account settings" });
  const sections = settings.getByRole("tablist");
  // The section's name steps in from the side as it opens.
  await atRest(page);
  const before = {
    dialog: await box(settings),
    name: await box(name),
    title: await box(title),
    sections: await box(sections),
  };
  expect(before.dialog.y + before.dialog.height).toBeLessThanOrEqual(620);

  // The wheel over the section scrolls what is under its name. Nothing else moves.
  await content.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => scrolled(content)).toBeGreaterThan(200);
  expect(await scrolled(settings)).toBe(0);
  expect(await box(settings)).toEqual(before.dialog);
  expect(await box(name)).toEqual(before.name);
  expect(await box(title)).toEqual(before.title);
  expect(await box(sections)).toEqual(before.sections);
  await expect(settings.getByRole("button", { name: "Close" })).toBeInViewport();
  await expect(settings.getByRole("tab", { name: "Profile", exact: true })).toBeInViewport();

  // Page Down reaches the section from its tab, which is beside what scrolls.
  await content.evaluate((el) => (el.scrollTop = 0));
  await voice.focus();
  await page.keyboard.press("PageDown");
  await expect.poll(() => scrolled(content)).toBeGreaterThan(100);

  // Another section opens at its start, in a dialog that has not changed size.
  await settings.getByRole("tab", { name: "Notifications", exact: true }).click();
  const notifications = settings.getByRole("tabpanel", { name: "Notifications", exact: true });
  await expect(notifications.getByRole("heading", { name: "Pause notifications" })).toBeVisible();
  expect(await scrolled(notifications.locator(".dialog-scroll"))).toBe(0);
  expect(await box(settings)).toEqual(before.dialog);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Who a message is to stays above the people, and the button that starts it below them.
  await page.getByRole("button", { name: "New message", exact: true }).first().click();
  const message = page.getByRole("dialog", { name: "New message", exact: true });
  const to = message.getByLabel("To", { exact: true });
  await settled(message, to);
  const people = message.getByRole("list", { name: "People" });
  const list = message.locator(".dialog-scroll");
  expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
  const start = message.getByRole("button", { name: "Start conversation", exact: true });
  const fixed = { dialog: await box(message), to: await box(to), start: await box(start) };
  expect(fixed.start.y + fixed.start.height).toBeLessThanOrEqual(620);
  await people.hover();
  await page.mouse.wheel(0, 2000);
  await expect(message.getByText("Person 12", { exact: true })).toBeInViewport();
  expect(await box(message)).toEqual(fixed.dialog);
  expect(await box(to)).toEqual(fixed.to);
  expect(await box(start)).toEqual(fixed.start);
});

test("on a touchscreen each message offers its actions in a menu, and any emoji as a reaction @smoke", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const port = 18547;
  const origin = `http://127.0.0.1:${port}`;
  const touchData = mkdtempSync(join(tmpdir(), "ownbase-e2e-touch-"));
  const touchServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      touchData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Touch Team",
      "--no-rate-limits",
    ],
    UNREAD,
  );
  // A phone: no hover, and taps rather than a pointer.
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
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
    const { token } = await (
      await fetch(`${origin}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "hana", displayName: "Hana", password: "password123" }),
      })
    ).json();
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const { channels } = await (await fetch(`${origin}/api/channels`, { headers: auth })).json();
    const general = channels.find((c: { name: string }) => c.name === "general");
    const { message } = await (
      await fetch(`${origin}/api/channels/${general.id}/messages`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ text: "Launch is on Friday" }),
      })
    ).json();

    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      { url: origin, token, workspaceName: "Touch Team", handle: "hana", lastUsedAt: 1 },
    );
    await page.reload();
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    const row = page.locator(`[data-mid="${message.id}"]`);
    await expect(row).toBeVisible();

    // A tap on the message no longer raises the hover toolbar over the one above.
    await row.getByText("Launch is on Friday", { exact: true }).tap();
    await expect(row.getByRole("button", { name: "Reply in thread", exact: true })).toBeHidden();
    const more = row.getByRole("button", { name: "Actions for message from Hana", exact: true });
    await expect(more).toBeVisible();
    const box = (await more.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(36);
    expect(box.height).toBeGreaterThanOrEqual(36);
    // The text keeps clear of the button.
    const text = (await row.getByText("Launch is on Friday", { exact: true }).boundingBox())!;
    expect(text.x + text.width).toBeLessThanOrEqual(box.x);

    await more.tap();
    const menu = page.getByRole("menu", { name: "Actions for message from Hana" });
    await expect(menu).toBeVisible();
    await expectInsideViewport(page, menu);
    await page.screenshot({ path: test.info().outputPath("touch-menu.png") });
    await menu.getByRole("menuitem", { name: "Add a reaction…", exact: true }).tap();
    const picker = page.getByRole("dialog", { name: "Add a reaction" });
    await expect(picker).toBeVisible();
    // Opening the picker does not raise the keyboard over the emoji.
    await expect(picker.getByRole("combobox", { name: "Search emoji" })).not.toBeFocused();
    // 🎉 is in the first row, Frequently used, before anyone has picked anything.
    await picker.getByRole("option", { name: "Party Popper", exact: true }).first().tap();
    await expect(picker).toHaveCount(0);
    await expect(row.getByRole("button", { name: /🎉\s*1/ })).toBeVisible();

    // Holding the message opens the same actions as a sheet along the bottom,
    // with a row of reactions a thumb reaches in one more tap.
    if (await makesTouches(page)) {
      await row.getByText("Launch is on Friday", { exact: true }).evaluate(async (text) => {
        const at = text.getBoundingClientRect();
        const touch = new Touch({
          identifier: 1,
          target: text,
          clientX: at.left + 4,
          clientY: at.top + 4,
        });
        text.dispatchEvent(
          new TouchEvent("touchstart", {
            bubbles: true,
            touches: [touch],
            changedTouches: [touch],
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 600));
        text.dispatchEvent(
          new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [touch] }),
        );
      });
      await expect(menu).toBeVisible();
      await expectInsideViewport(page, menu);
      const sheet = (await menu.boundingBox())!;
      expect(sheet.y + sheet.height).toBeGreaterThan(844 - 120);
      await page.getByRole("button", { name: "React with 👍", exact: true }).tap();
      await expect(menu).toHaveCount(0);
      await expect(row.getByRole("button", { name: /👍\s*1/ })).toBeVisible();
    }

    await more.tap();
    await menu.getByRole("menuitem", { name: "Reply in thread", exact: true }).tap();
    await expect(page.getByRole("complementary", { name: "Thread", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await context.close().catch(() => {});
    if (touchServer.exitCode === null) {
      const exited = new Promise((resolve) => touchServer.once("exit", resolve));
      touchServer.kill();
      await exited;
    }
    rmSync(touchData, { recursive: true, force: true });
  }
});

test("on a phone the bottom bar reaches Activity and a DM without the drawer, below the composer (UX-70) @smoke", async ({
  browser,
}) => {
  const login = async (handle: string) =>
    (await (
      await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle, password: "password123" }),
      })
    ).json()) as { token: string; user: { id: string } };
  const alice = await login("alice");
  const bobby = await login("bobby");
  const call = async (token: string, path: string, body: unknown) =>
    (
      await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const { channels } = await (
    await fetch(`${base}/api/channels`, { headers: { authorization: `Bearer ${alice.token}` } })
  ).json();
  const general = channels.find((c: { name: string }) => c.name === "general");
  const { channel: design } = await call(alice.token, "/api/channels", {
    type: "public",
    name: "design",
  });
  // While Alice reads #design, Bobby writes to her directly and names her in #general.
  const { channel: dm } = await call(bobby.token, "/api/channels", {
    type: "dm",
    memberIds: [alice.user.id],
  });
  await call(bobby.token, `/api/channels/${dm.id}/messages`, { text: "Lunch at one?" });
  await call(bobby.token, `/api/channels/${general.id}/messages`, {
    text: `Can you look at the venue <@${alice.user.id}>`,
  });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      {
        url: base,
        token: alice.token,
        workspaceName: "Product Test",
        handle: "alice",
        lastUsedAt: 1,
      },
    );
    await page.goto(`${base}/#/c/${design.id}`);
    await page.reload();
    await expect(page.locator("textarea")).toBeVisible();

    const bar = page.getByRole("navigation", { name: "Main navigation" });
    const item = (name: string) => bar.getByRole("button", { name, exact: true });
    const drawer = page.getByRole("navigation", { name: "Workspace navigation" });
    await expect(bar).toBeVisible();
    await expect(drawer).toBeHidden();
    // What waits elsewhere is on the bar, in words too.
    await expect(item("Activity")).toHaveAccessibleDescription("1 mention");
    await expect(item("DMs")).toHaveAccessibleDescription("1 unread conversation");
    await expect(item("Home")).toHaveAttribute("aria-current", "page");

    // The bar is under the composer, never over it, and each place is a
    // thumb's size.
    await atRest(page);
    const barBox = (await bar.boundingBox())!;
    const composerBox = (await page.locator("main .composer-shell").boundingBox())!;
    expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(barBox.y + 1);
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(844 + 1);
    for (const button of await bar.getByRole("button").all()) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }

    // Activity, without opening the drawer.
    await item("Activity").tap();
    const activity = page.getByRole("complementary", { name: "Activity", exact: true });
    await expect(activity.getByText(/Can you look at the venue/)).toBeVisible();
    await expect(item("Activity")).toHaveAttribute("aria-current", "page");
    await expect(drawer).toBeHidden();
    // It covers the conversation and stops above the bar, which stays in reach.
    await atRest(page);
    const activityBox = (await activity.boundingBox())!;
    expect(activityBox.y + activityBox.height).toBeLessThanOrEqual(barBox.y + 1);

    // The DMs, and from them the conversation with Bobby.
    await item("DMs").tap();
    const dms = page.getByRole("complementary", { name: "Direct messages", exact: true });
    await expect(page).toHaveURL(`${base}/#/c/${design.id}/p/dms`);
    await dms.getByRole("button", { name: /bobby/ }).tap();
    await expect(page).toHaveURL(`${base}/#/c/${dm.id}`);
    await expect(dms).toHaveCount(0);
    await expect(drawer).toBeHidden();
    await expect(item("Home")).toHaveAttribute("aria-current", "page");
    const lunch = page.getByRole("article").filter({ hasText: "Lunch at one?" });
    await expect(lunch).toBeInViewport({ ratio: 1 });
    // Read now, so it no longer waits.
    await expect(item("DMs")).not.toHaveAccessibleDescription(/./);
    // The last message is above the composer, and the composer above the bar.
    await atRest(page);
    const lunchBox = (await lunch.boundingBox())!;
    const dmComposer = (await page.locator("main .composer-shell").boundingBox())!;
    expect(lunchBox.y + lunchBox.height).toBeLessThanOrEqual(dmComposer.y + 1);
    expect(dmComposer.y + dmComposer.height).toBeLessThanOrEqual(barBox.y + 1);
    // Back is the DMs again.
    await page.goBack();
    await expect(page).toHaveURL(`${base}/#/c/${design.id}/p/dms`);
    await expect(item("DMs")).toHaveAttribute("aria-current", "page");

    // Home goes back to the conversation; from there it opens the drawer,
    // with every channel.
    await item("Home").tap();
    await expect(dms).toHaveCount(0);
    await item("Home").tap();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: /^#\s*general\b/ })).toBeVisible();
    await expectMainCovered(page);
    // Opening it puts focus on Jump to…; Escape from there closes it and
    // gives focus back to Home.
    await expect(drawer.getByRole("button", { name: /^Jump to…/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(item("Home")).toBeFocused();

    // A swipe in from the left edge opens it too.
    if (await makesTouches(page)) {
      await page.locator("main").evaluate(async (main) => {
        const at = (x: number) =>
          new Touch({ identifier: 1, target: main, clientX: x, clientY: 400 });
        const send = (type: string, touch: Touch | null, last: Touch) =>
          main.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              touches: touch ? [touch] : [],
              changedTouches: [last],
            }),
          );
        send("touchstart", at(14), at(14));
        send("touchmove", at(50), at(50));
        send("touchmove", at(110), at(110));
        send("touchend", null, at(110));
      });
      await expect(drawer).toBeVisible();
    }
  } finally {
    await context.close().catch(() => {});
  }
});

test("on a phone a tap on Send leaves the keyboard up for the next message", async ({
  browser,
}) => {
  const { token } = (await (
    await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "alice", password: "password123" }),
    })
  ).json()) as { token: string };
  const { channels } = await (
    await fetch(`${base}/api/channels`, { headers: { authorization: `Bearer ${token}` } })
  ).json();
  const general = channels.find((c: { name: string }) => c.name === "general");

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      { url: base, token, workspaceName: "Product Test", handle: "alice", lastUsedAt: 1 },
    );
    await page.goto(`${base}/#/c/${general.id}`);
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message #general" });
    await box.tap();
    await expect(box).toBeFocused();
    // A phone puts its keyboard away once the box loses focus or turns read
    // only, even for a moment, and does not bring it back by itself.
    await box.evaluate((field) => {
      const down: string[] = [];
      Object.assign(window, { keyboardDown: down });
      field.addEventListener("blur", () => down.push("blur"));
      new MutationObserver(() => {
        if (field.hasAttribute("readonly")) down.push("readonly");
      }).observe(field, { attributes: true, attributeFilter: ["readonly"] });
    });

    for (const words of ["Venue is booked", "Tickets go out Monday"]) {
      await box.fill(words);
      await page.getByRole("button", { name: "Send message" }).tap();
      await expect(page.locator("[data-mid]").getByText(words, { exact: true })).toBeVisible();
      await expect(box).toHaveValue("");
    }
    await expect(box).toBeFocused();
    expect(
      await page.evaluate(() => (window as unknown as { keyboardDown: string[] }).keyboardDown),
    ).toEqual([]);
  } finally {
    await context.close().catch(() => {});
  }
});

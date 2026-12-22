import { test, expect, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base, eachScenarioHasAWorkspace } from "../support/workspace.js";
import { register, signIn } from "../support/auth.js";
import { deviceValues, deviceValue, savedToken, launchProfile } from "../support/device.js";

// What a browser keeps on its device: sends and drafts that outlast a crash or
// a second tab, and storage that fails.

eachScenarioHasAWorkspace();

/**
 * An init script that keeps from a page what other tabs save, however it would
 * hear: a broadcast, a storage event, or reading again when its window gains
 * focus. Two tabs type "at once" only while neither has heard of the other's
 * save; on a busy machine the first save could arrive before the second tab
 * was typed in, whose words then rightly replace a draft it knew. With
 * `later`, a page without broadcasts hears until it gets a "go-deaf" event.
 */
const deafToOtherTabs = (later?: "later") => {
  let deaf = !later;
  window.addEventListener("go-deaf", () => (deaf = true));
  if (deaf) BroadcastChannel.prototype.addEventListener = () => {};
  // Added before the app's own listeners, so these run first.
  for (const type of ["storage", "focus"])
    window.addEventListener(type, (event) => {
      if (deaf) event.stopImmediatePropagation();
    });
};

test("a send the composer let go of, and the drafts saved, outlast the browser being killed (F01)", async () => {
  const profile = mkdtempSync(join(tmpdir(), "ownbase-profile-"));
  let running: Awaited<ReturnType<typeof launchProfile>> | null = null;
  try {
    running = await launchProfile(profile);
    const first = await running.open();
    await register(first, "crashed");
    const token = await savedToken(first);
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const created = await fetch(`${base}/api/channels`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ type: "public", name: "later" }),
    });
    expect(created.status).toBe(201);
    const later = ((await created.json()) as { channel: { id: string } }).channel;
    const composer = (page: Page, channel: string) =>
      page.getByRole("textbox", { name: `Message #${channel}`, exact: true });

    // Two tabs change one draft at once; both texts are stored.
    const second = await running.open();
    await second.addInitScript(deafToOtherTabs);
    await second.goto(base);
    await composer(first, "general").fill("Words from the first tab");
    await composer(second, "general").fill("Words from the second tab");
    const both = /Words from the (first|second) tab\n\nWords from the (first|second) tab/;
    await expect(composer(first, "general")).toHaveValue(both);
    await expect(composer(second, "general")).toHaveValue(both);

    // A send made with no connection: the composer lets go of its words only
    // once the device has stored the send.
    await second.close();
    await first
      .getByRole("navigation")
      .getByRole("button", { name: /^#\s*later\b/ })
      .click();
    await running.context.setOffline(true);
    await composer(first, "later").fill("Sent with no connection, then the browser died");
    await composer(first, "later").press("Enter");
    await expect(composer(first, "later")).toHaveValue("");
    // Killed at once: no page is told it is closing, and nothing else is written.
    await running.kill();
    await running.browser.close().catch(() => {});
    running = null;

    running = await launchProfile(profile);
    const reopened = await running.open();
    await reopened.goto(base);
    // The app opens the last conversation by itself first.
    await expect(reopened.getByRole("textbox", { name: /^Message #/ })).toBeVisible();
    await reopened
      .getByRole("navigation")
      .getByRole("button", { name: /^#\s*general\b/ })
      .click();
    await expect(composer(reopened, "general")).toHaveValue(both);
    // The send goes out now that there is a connection, and only once.
    const sent = async () => {
      const response = await fetch(`${base}/api/channels/${later.id}/messages`, { headers: auth });
      const { messages } = (await response.json()) as { messages: { text: string }[] };
      return messages.filter((m) => m.text === "Sent with no connection, then the browser died")
        .length;
    };
    await expect.poll(sent, { timeout: 20_000 }).toBe(1);
    await reopened
      .getByRole("navigation")
      .getByRole("button", { name: /^#\s*later\b/ })
      .click();
    await expect(
      reopened
        .getByRole("article")
        .filter({ hasText: "Sent with no connection, then the browser died" }),
    ).toHaveCount(1);
    await reopened.waitForTimeout(1_500);
    expect(await sent()).toBe(1);
  } finally {
    await running?.kill().catch(() => {});
    await running?.browser.close().catch(() => {});
    rmSync(profile, { recursive: true, force: true });
  }
});

test("unsent words outlast two tabs typing at once, and a tab closed straight after typing (F01)", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  try {
    const composer = (page: Page) =>
      page.getByRole("textbox", { name: "Message #general", exact: true });
    const first = await context.newPage();
    await register(first, "twotabs");
    await expect(composer(first)).toBeVisible();
    // Kept in IndexedDB, which takes every tab's change in turn; nothing is
    // kept in localStorage but changes written down for a moment.
    await expect
      .poll(async () => Object.keys((await deviceValues(first)).indexed ?? {}))
      .toContain("servers");
    expect((await deviceValues(first)).legacy).toEqual({});

    const second = await context.newPage();
    await second.addInitScript(deafToOtherTabs);
    await second.goto(base);
    await expect(composer(second)).toBeVisible();
    // Each change is made from the empty draft, so neither tab's words may be
    // lost to the other's.
    await composer(first).fill("Words from the first tab");
    await composer(second).fill("Words from the second tab");
    const both = /Words from the (first|second) tab\n\nWords from the (first|second) tab/;
    await expect(composer(first)).toHaveValue(both);
    await expect(composer(second)).toHaveValue(both);
    // The tab whose change was made second says so.
    const told = "This draft changed in another window too. OwnBase kept both versions in it.";
    await expect
      .poll(
        async () => (await first.getByText(told).count()) + (await second.getByText(told).count()),
      )
      .toBe(1);
    await second.close();

    // Typed, and the tab closed at once, inside the pauses before the
    // composer hands its text on and before a draft is written.
    await composer(first).fill("Written as the tab closed");
    await first.close();

    const reopened = await context.newPage();
    await reopened.goto(base);
    await expect(composer(reopened)).toHaveValue("Written as the tab closed");
  } finally {
    await context.close();
  }
});

test("database failure keeps saved work private and retries without an empty fallback (N02)", async ({
  context,
  page,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { value: undefined, configurable: true });
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (sessionStorage.getItem("fixture-storage-refused") === "yes")
        throw new DOMException("Storage temporarily refused", "UnknownError");
      return open(name, version);
    };
  });
  await signIn(page, "alice");
  const composer = (tab: Page) =>
    tab.getByRole("textbox", { name: "Message #general", exact: true });
  const notifications = async (tab: Page) => {
    await tab.getByRole("button", { name: /, your account$/ }).click();
    await tab.getByRole("menuitem", { name: "Account settings" }).click();
    const settings = tab.getByRole("dialog", { name: "Account settings" });
    await settings.getByRole("tab", { name: "Notifications", exact: true }).click();
    return settings.getByRole("group", { name: "What notifications show" });
  };
  const firstChoices = await notifications(page);
  await firstChoices.getByRole("radio", { name: /^Nothing about it/ }).click();
  await expect(firstChoices.getByRole("radio", { name: /^Nothing about it/ })).toBeChecked();
  const second = await context.newPage();
  await second.addInitScript(deafToOtherTabs, "later" as const);
  await second.goto(base);
  const secondChoices = await notifications(second);
  await expect(secondChoices.getByRole("radio", { name: /^Nothing about it/ })).toBeChecked();
  await firstChoices.getByRole("radio", { name: /^Only who sent it/ }).click();
  await expect(secondChoices.getByRole("radio", { name: /^Only who sent it/ })).toBeChecked();
  await secondChoices.getByRole("radio", { name: /^Nothing about it/ }).click();
  await expect(firstChoices.getByRole("radio", { name: /^Nothing about it/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await second.keyboard.press("Escape");
  await second.evaluate(() => window.dispatchEvent(new Event("go-deaf")));
  await composer(page).fill("First window's saved words");
  await composer(second).fill("Second window's saved words");
  const both =
    /(?:First window's saved words\n\nSecond window's saved words|Second window's saved words\n\nFirst window's saved words)/;
  await expect(composer(page)).toHaveValue(both);
  await expect(composer(second)).toHaveValue(both);
  const servers = await deviceValue<unknown>(page, "servers");
  const privateChoices = await deviceValue<unknown>(page, "notification-previews");
  await second.close();
  await page.evaluate((saved) => {
    // A legacy sign-in copy isolated the original privacy regression. It may
    // not authorize treating the unreadable canonical store as empty.
    localStorage.setItem("ownbase:servers", JSON.stringify(saved));
    sessionStorage.setItem("fixture-storage-refused", "yes");
  }, servers);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "OwnBase could not open your saved sign-ins" }),
  ).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("ownbase:notification-previews")),
  ).toBeNull();
  await page.evaluate(() => sessionStorage.removeItem("fixture-storage-refused"));
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(composer(page)).toHaveValue(both);
  const recoveredChoices = await notifications(page);
  await expect(recoveredChoices.getByRole("radio", { name: /^Nothing about it/ })).toBeChecked();
  expect(await deviceValue(page, "notification-previews")).toEqual(privateChoices);
  expect((await deviceValues(page)).legacy).toEqual({});
});

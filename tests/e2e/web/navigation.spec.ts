import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNREAD, solidPng } from "../support/server.js";
import { base, eachScenarioHasAWorkspace } from "../support/workspace.js";
import { register, signIn, takesTyping } from "../support/auth.js";
import {
  atRest,
  expectInsideViewport,
  expectMainCovered,
  expectTooltipInsideViewport,
  notice,
  expectApart,
  isInert,
  pressUntilFocused,
} from "../support/screen.js";
import { deviceValues, savedToken } from "../support/device.js";

// Moving around: the live timeline, Back and Forward, Jump to and a keyboard
// alone.

eachScenarioHasAWorkspace();

test("OwnBase keeps a capped live timeline pinned and supports keyboard and narrow-window chat", async ({
  page,
}, info) => {
  // The longest scenario: 33 to 40 seconds on a quiet runner, 56 on a busy
  // one, where the usual minute ran out.
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // A blocked resource is reported to the console rather than thrown, so it
  // would slip past the page-error check above on its own.
  page.on("console", (m) => {
    if (m.text().includes("Content Security Policy")) errors.push(m.text());
  });
  await page.goto(base);
  await expect(page).toHaveTitle("OwnBase");
  await page.screenshot({ path: info.outputPath("ownbase-welcome.png") });
  await register(page, "smoothness");
  const token = await savedToken(page);
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const response = await fetch(`${base}/api/channels`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ type: "public", name: "design-studio" }),
  });
  expect(response.ok).toBe(true);
  const { channel } = await response.json();
  await page.getByRole("navigation").getByRole("button", { name: "design-studio" }).click();
  // Other scenarios share the server, so the count is compared, not known.
  const membersToggle = page.getByRole("button", { name: /^Members, \d+$/ });
  const memberCount = async () =>
    Number((await membersToggle.getAttribute("aria-label"))?.match(/\d+/)?.[0]);
  await expect(membersToggle).toBeVisible();
  const membersBefore = await memberCount();
  for (const name of ["announcements", "engineering", "game-night"]) {
    expect(
      (
        await fetch(`${base}/api/channels`, {
          method: "POST",
          headers: auth,
          body: JSON.stringify({ type: "public", name }),
        })
      ).ok,
    ).toBe(true);
  }
  const teammate = await (
    await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "maya", displayName: "Maya Chen", password: "password123" }),
    })
  ).json();
  expect(teammate.token).toBeTruthy();
  expect(
    (
      await fetch(`${base}/api/channels/${channel.id}/join`, {
        method: "POST",
        headers: { authorization: `Bearer ${teammate.token}` },
      })
    ).ok,
  ).toBe(true);
  const messages = [
    {
      token,
      text: "Welcome to #design-studio 👋\nA little space for big ideas. Share what you’re working on, ask for feedback, and make yourself at home.",
    },
    {
      token: teammate.token,
      text: "The new direction is ready for a first look.\n• Clearer navigation\n• More room for the conversation\n• A calmer palette that feels good all day",
    },
    {
      token,
      text: "Love where this is heading. Let’s jump into a huddle after lunch and walk through it together. 🎧",
    },
  ];
  for (const message of messages) {
    expect(
      (
        await fetch(`${base}/api/channels/${channel.id}/messages`, {
          method: "POST",
          headers: { ...auth, authorization: `Bearer ${message.token}` },
          body: JSON.stringify({ text: message.text }),
        })
      ).ok,
    ).toBe(true);
  }
  await expect(page.getByText(messages[2]!.text, { exact: true })).toBeVisible();
  // The header counts Maya, who joined after it opened, without a reload (UX-23).
  await expect.poll(memberCount).toBeGreaterThan(membersBefore);
  // Its last control sits at the window's edge, and its hint stays inside.
  const options = page.getByRole("button", { name: "Conversation options", exact: true });
  await expectTooltipInsideViewport(page, options, "More");
  await membersToggle.focus();
  const membersTooltip = page.getByRole("tooltip").filter({ hasText: "Members" });
  await expect(membersTooltip).toBeVisible();
  const membersCenterDifference = async () => {
    const [buttonBox, tooltipBox] = await Promise.all([
      membersToggle.boundingBox(),
      membersTooltip.boundingBox(),
    ]);
    if (!buttonBox || !tooltipBox) return Infinity;
    return Math.abs(buttonBox.x + buttonBox.width / 2 - (tooltipBox.x + tooltipBox.width / 2));
  };
  // A same-sized trigger can move without notifying ResizeObserver. The open
  // hint still follows its live geometry.
  await membersToggle.evaluate((element) => {
    (element as HTMLElement).style.transform = "translateX(-24px)";
  });
  await expect.poll(membersCenterDifference).toBeLessThan(2);
  await membersToggle.evaluate((element) => {
    (element as HTMLElement).style.transform = "";
  });
  await expect.poll(membersCenterDifference).toBeLessThan(2);
  await page.keyboard.press("Enter");
  await expect(membersToggle).toHaveAttribute("aria-pressed", "true");
  // Opening the side panel shrinks the main column without resizing the
  // window. The open tooltip must follow the focused button across that reflow.
  await expect.poll(membersCenterDifference).toBeLessThan(2);
  await page.keyboard.press("Escape");
  await expect(membersTooltip).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(membersToggle).toHaveAttribute("aria-pressed", "false");
  await page.screenshot({ path: info.outputPath("ownbase-conversation.png") });
  const latestArticle = page.getByRole("article").last();
  await latestArticle.hover();
  const reply = page.getByRole("button", { name: "Reply in thread", exact: true }).last();
  await expect(reply).toBeVisible();
  await reply.hover();
  const hoveredTooltip = page.getByRole("tooltip").filter({ hasText: "Reply in thread" });
  await expect(hoveredTooltip).toBeVisible();
  const hoveredBox = await hoveredTooltip.boundingBox();
  expect(hoveredBox).not.toBeNull();
  await page.mouse.move(
    hoveredBox!.x + hoveredBox!.width / 2,
    hoveredBox!.y + hoveredBox!.height / 2,
    { steps: 5 },
  );
  await page.waitForTimeout(350);
  await expect(hoveredTooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(hoveredTooltip).toHaveCount(0);

  await latestArticle.focus();
  await expect(reply).toBeVisible();
  await reply.focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "Reply in thread" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  // A refused pin comes back undone, and the notice is the only thing that
  // says so. It stays in the window and above a dialog, outside the page the
  // modal layer makes inert, and its action works with the dialog still open.
  let refusePins = true;
  await page.route("**/api/messages/*/pin", (route) =>
    refusePins ? route.abort("connectionfailed") : route.fallback(),
  );
  await latestArticle.hover();
  await latestArticle.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Pin to channel", exact: true }).click();
  const refusedPin = notice(page, "Could not pin that message.");
  await expect(refusedPin).toBeVisible();
  await expectInsideViewport(page, refusedPin);
  // A failure stays until it is dealt with, so it must not sit on the
  // composer someone is about to type in.
  const composerField = page.getByRole("textbox", { name: "Message #design-studio", exact: true });
  await expectApart(refusedPin, composerField);
  await expect(latestArticle.getByText("Pinned to this channel", { exact: true })).toHaveCount(0);
  // The shortcut sheet is bundled with the app, so opening it here leaves the
  // first opening of search, further on, to prove that download.
  await page.keyboard.press("Control+/");
  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
  await expect(shortcuts).toBeVisible();
  await expect(refusedPin).toBeVisible();
  expect(await isInert(refusedPin)).toBe(false);
  await page.screenshot({ path: info.outputPath("notice-over-dialog.png") });
  refusePins = false;
  await refusedPin.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(refusedPin).toHaveCount(0);
  // Pressing the notice is not a press outside the dialog.
  await expect(shortcuts).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shortcuts).toHaveCount(0);
  await expect(latestArticle.getByText("Pinned to this channel", { exact: true })).toBeVisible();
  await page.unroute("**/api/messages/*/pin");
  // The pin shows under the header as a slim line that opens the list (UX-23).
  const pinnedLine = page.getByRole("button", { name: /^1 pinned: Love where this is heading/ });
  await expect(pinnedLine).toBeVisible();
  await pinnedLine.click();
  const pinnedPanel = page.getByRole("complementary", { name: "Pinned", exact: true });
  await expect(pinnedPanel.getByText(/Love where this is heading/)).toBeVisible();
  await expect(pinnedLine).toHaveAttribute("aria-pressed", "true");
  await pinnedLine.click();
  await expect(pinnedPanel).toHaveCount(0);

  await page.getByRole("textbox", { name: "Message #design-studio", exact: true }).focus();
  for (let i = 0; i < 315; i++) {
    const posted = await fetch(`${base}/api/channels/${channel.id}/messages`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: `Live update ${i} — keeping everyone on the same page.` }),
    });
    expect(posted.ok).toBe(true);
  }
  await expect(page.locator("[data-mid]")).toHaveCount(300);
  const history = page.getByLabel("Message history", { exact: true });
  await expect
    .poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(4);
  await expect(
    page.getByText("Live update 314 — keeping everyone on the same page.", { exact: true }),
  ).toBeInViewport();

  // A side panel narrows the timeline and rewraps what is in it. Someone
  // reading the newest message should still see it, not find it under the
  // composer.
  const longUpdate = Array(6)
    .fill("a longer note that wraps onto more lines once the timeline narrows")
    .join(", ");
  expect(
    (
      await fetch(`${base}/api/channels/${channel.id}/messages`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ text: longUpdate }),
      })
    ).ok,
  ).toBe(true);
  await expect(page.getByText(longUpdate, { exact: true })).toBeInViewport();
  // People read with the pointer resting on a message. Showing a compact
  // row's time on hover must not make that row taller: a time that wrapped to
  // two lines did, and the timeline then lost its place at the bottom when
  // the side panel below narrowed it. The pointer stays there until then.
  const restingRow = page.locator("[data-mid]").filter({ hasText: "Live update 300 —" });
  const unhovered = await restingRow.boundingBox();
  await restingRow.hover();
  await expect(restingRow.getByText(/\d:\d\d/)).toBeVisible();
  const hovered = await restingRow.boundingBox();
  expect(unhovered).not.toBeNull();
  expect(hovered).not.toBeNull();
  expect(Math.abs(hovered!.height - unhovered!.height)).toBeLessThan(0.5);
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Saved", exact: true })).toBeVisible();
  await expect
    .poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(4);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Saved", exact: true })).toHaveCount(0);

  // Observe input-to-next-frame timing in the built production client. Report
  // timings rather than imposing a machine-dependent "60 fps" CI promise.
  await page.evaluate(() => {
    (window as any).inputFrames = [];
    document.querySelector("textarea")!.addEventListener("input", () => {
      const start = performance.now();
      requestAnimationFrame(() => (window as any).inputFrames.push(performance.now() - start));
    });
  });
  const composer = page.getByRole("textbox", { name: "Message #design-studio", exact: true });
  await takesTyping(composer);
  await composer.pressSequentially("A calmer space for our next big idea.", { delay: 12 });
  // Allow the debounced draft write, then verify a dialog round trip keeps it.
  await expect
    .poll(async () =>
      Object.entries((await deviceValues(page)).indexed ?? {}).some(
        ([key, raw]) =>
          key.startsWith("local:v1:") && key.endsWith(":drafts") && raw.includes("calmer space"),
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  const savedPanel = page.getByRole("complementary", { name: "Saved", exact: true });
  await expect(savedPanel).toBeVisible();
  await composer.focus();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to", exact: true });
  await expect(dialog).toBeVisible();
  // Workspace shortcuts must not replace a foreground form, and Escape must
  // leave the background side panel open when it dismisses that form.
  await page.keyboard.press("Control+f");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Search messages" })).toHaveCount(0);
  // The box is the last thing to Tab to; the matches are chosen with the arrow keys.
  await dialog.getByRole("combobox", { name: "Channel or person" }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();
  await expect(savedPanel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(savedPanel).toHaveCount(0);
  await expect(composer).toHaveValue("A calmer space for our next big idea.");
  await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(composer).toHaveValue("A calmer space for our next big idea.");

  // Search, scheduled messages and channel details are downloaded the first
  // time they open, so each has to arrive, past the content security policy,
  // and work.
  // From the header's search field, search opens on this conversation, ready
  // to type in, and follows the typing with no Enter.
  const headerSearch = page.getByRole("button", { name: "Search #design-studio", exact: true });
  await headerSearch.click();
  const search = page.getByRole("dialog", { name: "Search messages", exact: true });
  const searchBox = search.getByRole("textbox", { name: "Search messages", exact: true });
  await expect(searchBox).toBeFocused();
  // The conversation is a filter like any other, one click to take away (UX-51).
  await expect(
    search.getByRole("button", { name: "Remove filter: In #design-studio", exact: true }),
  ).toBeVisible();
  await searchBox.pressSequentially("zebracrossingquartz");
  // A search that finds nothing says so where the dialog says what it is
  // doing, names the conversation it looked in, and offers to look everywhere.
  await expect(search.getByRole("status").filter({ hasText: "matched" })).toHaveText(
    "Nothing in #design-studio matched.",
  );
  await expect(
    search.getByRole("button", { name: "Search all conversations", exact: true }),
  ).toBeVisible();
  // It follows further typing without being asked again, a word found from
  // its start.
  await searchBox.fill("welc");
  await expect(search.getByRole("status").filter({ hasText: "result" })).toContainText("“welc”");
  await expect(search.getByText(/A little space for big ideas/)).toBeVisible();
  // A modifier typed in the field becomes a chip once a space follows it, and
  // what it finds starts close under the field, not under a panel of filters.
  await searchBox.fill("");
  await searchBox.pressSequentially("from:@maya direction");
  const fromMaya = search.getByRole("button", {
    name: "Remove filter: From Maya Chen",
    exact: true,
  });
  await expect(fromMaya).toBeVisible();
  await expect(searchBox).toHaveValue("direction");
  const found = search.getByRole("listitem").filter({ hasText: "The new direction is ready" });
  await expect(found).toBeVisible();
  const fieldBox = (await searchBox.boundingBox())!;
  const foundBox = (await found.boundingBox())!;
  expect(foundBox.y - (fieldBox.y + fieldBox.height)).toBeLessThan(150);
  await fromMaya.click();
  await expect(fromMaya).toHaveCount(0);
  await expect(searchBox).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  // Scheduled messages are yours, so they are in the menu on your name. Chosen
  // there, the panel takes focus, and closing it hands focus back to the menu.
  const accountMenu = page.getByRole("button", { name: /, your account$/ });
  await accountMenu.click();
  await page.getByRole("menuitem", { name: "Scheduled messages", exact: true }).click();
  const scheduled = page.getByRole("complementary", { name: "Scheduled messages", exact: true });
  const scheduledHeading = scheduled.getByRole("heading", { name: "Scheduled", exact: true });
  await expect(scheduledHeading).toBeVisible();
  await expect(scheduledHeading).toBeFocused();
  await scheduled.getByRole("button", { name: "Close scheduled messages", exact: true }).click();
  await expect(scheduled).toHaveCount(0);
  await expect(accountMenu).toBeFocused();
  await page.getByRole("heading", { name: "#design-studio", exact: true }).click();
  const details = page.getByRole("dialog", { name: "#design-studio", exact: true });
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(composer).toHaveValue("A calmer space for our next big idea.");

  // Completing a mention rewrites the field, and typing straight after has
  // to carry on from where the completion left off.
  await composer.fill("");
  await composer.pressSequentially("Hi @may", { delay: 10 });
  await page.keyboard.press("Tab");
  const completed = await composer.inputValue();
  expect(completed).toBe("Hi @Maya Chen ");
  await composer.pressSequentially("ready?", { delay: 5 });
  expect(await composer.inputValue()).toBe(`${completed}ready?`);

  // Formatting is where the caret has to land in the middle rather than at the
  // end: bolding a word should leave the word selected, ready to keep typing
  // over, not drop the caret past the closing marker.
  await composer.fill("hello world");
  await composer.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 5));
  await page.keyboard.press("Control+b");
  await expect(composer).toHaveValue("*hello* world");
  const selection = await composer.evaluate((el) => {
    const box = el as HTMLTextAreaElement;
    return [box.selectionStart, box.selectionEnd];
  });
  expect(selection).toEqual([1, 6]);
  await composer.fill("A calmer space for our next big idea.");

  // The switcher takes Enter too, and an input method's Enter is not a
  // request to go anywhere.
  await page.keyboard.press("Control+k");
  const switcher = page.getByRole("dialog", { name: "Jump to", exact: true });
  await expect(switcher).toBeVisible();
  await switcher
    .getByRole("combobox")
    .dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(switcher).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();

  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(composer).toBeEmpty();
  await expect(
    page.getByText("A calmer space for our next big idea.", { exact: true }),
  ).toBeInViewport();
  await page.screenshot({ path: info.outputPath("ownbase-workspace.png") });
  const timings = await page.evaluate(() =>
    ((window as any).inputFrames as number[]).sort((a, b) => a - b),
  );
  expect(timings.length).toBeGreaterThan(20);
  await info.attach("input-to-frame-ms", {
    body: JSON.stringify(
      {
        samples: timings.length,
        p50: timings[Math.floor(timings.length * 0.5)],
        p95: timings[Math.floor(timings.length * 0.95)],
        max: timings.at(-1),
      },
      null,
      2,
    ),
    contentType: "application/json",
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  // A phone's header keeps the same controls, with one face beside the count
  // and the search field as its icon.
  await expectTooltipInsideViewport(page, options, "More");
  const extraFaces = await membersToggle.locator(".header-secondary").all();
  expect(extraFaces.length).toBeGreaterThan(0);
  for (const face of extraFaces) await expect(face).toBeHidden();
  await expect(headerSearch).toBeVisible();
  await expect(headerSearch.locator(".header-secondary")).toBeHidden();
  // At phone width a notice still fits the window.
  await page.route("**/api/messages/*/save", (route) => route.abort("connectionfailed"));
  const newest = page.getByRole("article").last();
  await newest.hover();
  await newest.getByRole("button", { name: "Save for later", exact: true }).click();
  const refusedSave = notice(page, "Could not save that for later.");
  await expect(refusedSave).toBeVisible();
  await expectInsideViewport(page, refusedSave);
  await expectApart(refusedSave, composerField);
  await page.screenshot({ path: info.outputPath("notice-phone.png") });
  await refusedSave.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(refusedSave).toHaveCount(0);
  await page.unroute("**/api/messages/*/save");
  const drawerNav = page.getByRole("navigation", { name: "Workspace navigation" });
  await expect(drawerNav).not.toBeVisible();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await expect(drawerNav).toBeVisible();
  await expectMainCovered(page);
  // Opening the drawer puts focus on Jump to…, and the drawer lands under the
  // pointer that opened it, on the rail of workspaces, whose hint shows. The
  // Escape is still the drawer's: it closes, and the hint goes with it.
  const jumpTo = drawerNav.getByRole("button", { name: /^Jump to…/ });
  await expect(jumpTo).toBeFocused();
  await drawerNav.getByRole("group", { name: "Workspaces" }).getByRole("button").first().hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(jumpTo).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawerNav).not.toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeFocused();
  // The drawer is a step in history, not a place: a phone's Back closes it,
  // and the address stays as it was.
  const conversation = page.url();
  expect(conversation).toMatch(/#\/c\/[^/]+$/);
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Workspace navigation" })).toBeVisible();
  expect(page.url()).toBe(conversation);
  await page.goBack();
  await expect(page.getByRole("navigation", { name: "Workspace navigation" })).not.toBeVisible();
  await expect(page).toHaveURL(conversation);
  // Going somewhere from the drawer takes the drawer's step, so Back returns
  // to the conversation as it was, not to the open drawer.
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page).toHaveURL(`${conversation}/p/saved`);
  await page.goBack();
  await expect(page).toHaveURL(conversation);
  await expect(page.getByRole("navigation", { name: "Workspace navigation" })).not.toBeVisible();
  await expect(page.getByRole("complementary", { name: "Saved", exact: true })).toHaveCount(0);
  // On a phone the formatting buttons fold behind one, leaving the row to the message.
  const bold = page.getByRole("button", { name: "Bold", exact: true });
  const formatting = page.getByRole("button", { name: "Formatting", exact: true });
  await expect(bold).toBeHidden();
  await formatting.click();
  await expect(bold).toBeVisible();
  await expect(formatting).toHaveAttribute("aria-expanded", "true");
  await formatting.click();
  await expect(bold).toBeHidden();
  // A panel covers the conversation there, so it takes focus even from its
  // toggle, and what it covers is out of reach until it closes.
  await membersToggle.click();
  await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeFocused();
  await expectMainCovered(page);
  await page.getByRole("button", { name: "Close Members", exact: true }).click();
  await expect(page.locator("main [inert]")).toHaveCount(0);
  await expect(membersToggle).toBeFocused();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Workspace navigation" })).not.toBeVisible();
  // Opened from the navigation rather than a toggle, the panel takes focus.
  await expect(page.getByRole("heading", { name: "Saved", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  // The drawer that opened it is closed by now, so focus goes to the button
  // that opens the drawer rather than dropping to the page.
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeFocused();
  await composer.fill("Sent from a small window");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  // The composer keeps the words until the device has the send (GL-02), so
  // look for the message itself, then for the composer to let them go.
  await expect(
    page.getByRole("article").filter({ hasText: "Sent from a small window" }),
  ).toBeInViewport();
  await expect(composer).toHaveValue("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // An image wider than a phone's column scales down instead of running off it.
  const upload = new FormData();
  // Copied into a plain Uint8Array: a Buffer may sit on shared memory, which a Blob does not take.
  const png = new Uint8Array(solidPng(640, 360));
  upload.append("file", new Blob([png], { type: "image/png" }), "wide-mock.png");
  const uploaded = await (
    await fetch(`${base}/api/channels/${channel.id}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: upload,
    })
  ).json();
  expect(
    (
      await fetch(`${base}/api/channels/${channel.id}/messages`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ text: "The wide mock", fileIds: [uploaded.file.id] }),
      })
    ).ok,
  ).toBe(true);
  const preview = page.getByRole("button", { name: "Open image wide-mock.png", exact: true });
  await expect(preview).toBeInViewport();
  const previewBox = await preview.boundingBox();
  expect(previewBox!.x + previewBox!.width).toBeLessThanOrEqual(390);
  expect(await history.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("ownbase-narrow.png") });
  // A picture loads a little before it scrolls into view, and is let go of far away.
  const picture = preview.getByRole("img");
  await expect(picture).toBeVisible();
  const scrollToBelowView = (pixels: number) =>
    preview.evaluate((el, pixels) => {
      const view = el.closest('[aria-label="Message history"]')!;
      view.scrollTop +=
        el.getBoundingClientRect().top - view.getBoundingClientRect().bottom - pixels;
    }, pixels);
  await scrollToBelowView(600);
  await expect(picture).toHaveCount(0);
  await scrollToBelowView(100);
  await expect(picture).toHaveCount(1);
  await expect(preview).not.toBeInViewport();
  await history.evaluate((el) => (el.scrollTop = el.scrollHeight));

  // A phone on its side is wide enough for the sidebar but too short for it:
  // it becomes the same drawer, and the header gives some height back.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("navigation")).not.toBeVisible();
  expect((await page.locator(".channel-header").boundingBox())!.height).toBeLessThanOrEqual(53);
  await expect(composerField).toBeInViewport();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await expect(page.getByRole("navigation")).toBeVisible();
  await page.screenshot({ path: info.outputPath("ownbase-short-landscape.png") });
  // The drawer scrolls as one column, so its channels come into view with it.
  const channelRow = page
    .getByRole("navigation")
    .getByRole("button", { name: /^#\s*design-studio\b/ });
  // By however far the row sits below the window: what comes before it in the
  // drawer, such as an owner's first steps, varies with who is signed in.
  await channelRow.evaluate((row) =>
    row.closest("nav")!.scrollBy(0, row.getBoundingClientRect().bottom - innerHeight + 40),
  );
  await expect(channelRow).toBeInViewport();
  await page.screenshot({ path: info.outputPath("ownbase-short-landscape-scrolled.png") });
  await channelRow.click();
  await expect(page.getByRole("navigation")).not.toBeVisible();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  // Grown out of that, the drawer closes and the sidebar sits beside the chat again.
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByRole("button", { name: "Close navigation", exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeHidden();
  expect(errors).toEqual([]);
});

test("Back, Forward and a reload return to the conversation, thread and panel someone was in @smoke", async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const port = 18546;
  const origin = `http://127.0.0.1:${port}`;
  const routeData = mkdtempSync(join(tmpdir(), "ownbase-e2e-routes-"));
  const routeServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      routeData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Route Team",
      "--no-rate-limits",
    ],
    UNREAD,
  );
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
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
    const account = async (handle: string) =>
      (
        await (
          await fetch(`${origin}/api/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
          })
        ).json()
      ).token as string;
    const as = (token: string) => ({
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    });
    const owner = await account("hana");
    const other = await account("omar");
    const call = async (token: string, path: string, body: unknown) =>
      (
        await fetch(`${origin}${path}`, {
          method: "POST",
          headers: as(token),
          body: JSON.stringify(body),
        })
      ).json();
    const { channels } = await (
      await fetch(`${origin}/api/channels`, { headers: as(owner) })
    ).json();
    const general = channels.find((c: { name: string }) => c.name === "general");
    const { channel: design } = await call(owner, "/api/channels", {
      type: "public",
      name: "design",
    });
    // Private to omar, so hana has no way in.
    const { channel: leads } = await call(other, "/api/channels", {
      type: "private",
      name: "leads",
    });
    const { message: root } = await call(owner, `/api/channels/${design.id}/messages`, {
      text: "Which icon set are we using?",
    });
    await call(owner, `/api/channels/${design.id}/messages`, {
      text: "The line set, I think",
      threadRootId: root.id,
    });

    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      { url: origin, token: owner, workspaceName: "Route Team", handle: "hana", lastUsedAt: 1 },
    );
    await page.reload();
    await expect(page.locator("textarea")).toBeVisible();
    // Arriving names where the app landed, without adding a step to go Back through.
    await expect(page).toHaveURL(`${origin}/#/c/${general.id}`);

    // The owner gets a short list of first steps. #design and omar already
    // exist, so two are done, and this server takes no backups by itself, so
    // the next is how to turn them on; the rest are one press away. Put away,
    // it stays away after a reload.
    const gettingStarted = page.getByRole("region", { name: "Getting started" });
    await expect(gettingStarted).toContainText("3 of 5 left");
    await expect(gettingStarted.getByRole("listitem")).toHaveCount(1);
    await expect(
      gettingStarted.getByRole("link", { name: "How to: Turn on backups", exact: true }),
    ).toBeVisible();
    await gettingStarted.getByRole("button", { name: "Show all steps", exact: true }).click();
    await expect(gettingStarted.getByRole("listitem")).toHaveCount(5);
    await expect(gettingStarted.getByText("Create a channel", { exact: false })).toContainText(
      "done",
    );
    await gettingStarted.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(gettingStarted).toHaveCount(0);
    await page.reload();
    await expect(page.locator("textarea")).toBeVisible();
    await expect(gettingStarted).toHaveCount(0);

    const nav = page.getByRole("navigation", { name: "Workspace navigation" });
    const thread = page.getByRole("complementary", { name: "Thread", exact: true });
    const reply = thread.getByRole("textbox", { name: "Reply…", exact: true });
    await nav.getByRole("button", { name: /^#\s*design\b/ }).click();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}`);
    const rootRow = page.locator(`[data-mid="${root.id}"]`);
    await rootRow.hover();
    await rootRow.getByRole("button", { name: "Reply in thread", exact: true }).click();
    await expect(thread).toBeVisible();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}/t/${root.id}`);
    await reply.fill("Half a reply, not sent yet");

    await nav.getByRole("button", { name: /^#\s*general\b/ }).click();
    await expect(thread).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/#/c/${general.id}`);

    // Back reopens the thread, with the unsent reply still in it.
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}/t/${root.id}`);
    await expect(thread.getByText("The line set, I think", { exact: true })).toBeVisible();
    await expect(reply).toHaveValue("Half a reply, not sent yet");
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}`);
    await expect(thread).toHaveCount(0);
    await expect(page.locator(".channel-header h2")).toHaveText("#design");
    await page.goForward();
    await expect(thread).toBeVisible();

    // A reload keeps the conversation, the thread and the draft.
    await page.reload();
    await expect(page.locator(".channel-header h2")).toHaveText("#design");
    await expect(thread.getByText("The line set, I think", { exact: true })).toBeVisible();
    await expect(reply).toHaveValue("Half a reply, not sent yet");

    // A side panel is a place too: Back closes it, and a reload keeps it open.
    const saved = page.getByRole("complementary", { name: "Saved", exact: true });
    await nav.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(saved).toBeVisible();
    await expect(thread).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}/p/saved`);
    await page.goBack();
    await expect(saved).toHaveCount(0);
    await expect(thread).toBeVisible();
    await page.goForward();
    await expect(saved).toBeVisible();
    await page.reload();
    await expect(saved).toBeVisible();
    await expect(page.locator(".channel-header h2")).toHaveText("#design");

    // A settings dialog is a place too. Opening it adds a step, moving
    // between its sections rewrites that step, and closing it goes Back
    // through it, so Back afterwards does not open it again.
    const here = `${origin}/#/c/${design.id}/p/saved`;
    await expect(page).toHaveURL(here);
    const steps = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: /, your account$/ }).click();
    await page.getByRole("menuitem", { name: "Account settings" }).click();
    const settings = page.getByRole("dialog", { name: "Account settings" });
    await expect(settings).toBeVisible();
    await expect(page).toHaveURL(`${here}/d/account`);
    await settings.getByRole("tab", { name: "Security" }).click();
    await expect(page).toHaveURL(`${here}/d/account/security`);
    // A setting found by searching takes the address to its section the same way (UX-60).
    await settings.getByRole("searchbox", { name: "Search settings" }).fill("dark mode");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${here}/d/account/appearance`);
    await expect(settings.getByRole("radio", { name: /^Match this device/ })).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(steps + 1);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(page).toHaveURL(here);
    await expect(saved).toBeVisible();
    // Back from here leaves the Saved panel, as it did before the dialog.
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}/t/${root.id}`);
    await page.goForward();
    await expect(page).toHaveURL(here);

    // An address can name a dialog and its section, and a reload keeps it.
    await page.goto(`${origin}/#/c/${design.id}/d/account/devices`);
    await expect(settings.getByRole("tab", { name: "Devices" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.reload();
    await expect(settings.getByRole("tab", { name: "Devices" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(settings.getByRole("region", { name: "Signed-in devices" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}`);

    // People is for administrators, whatever the address says.
    // A context of its own, so the owner's saved sign-in stays as it was.
    const memberContext = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const member = await memberContext.newPage();
    await member.goto(origin);
    await member.evaluate(
      (server) => localStorage.setItem("ownbase:servers", JSON.stringify([server])),
      { url: origin, token: other, workspaceName: "Route Team", handle: "omar", lastUsedAt: 2 },
    );
    await member.goto(`${origin}/#/c/${general.id}/d/people`);
    await member.reload();
    await expect(member.locator("textarea")).toBeVisible();
    await expect(member).toHaveURL(`${origin}/#/c/${general.id}`);
    await expect(member.getByRole("dialog", { name: "People" })).toHaveCount(0);
    await memberContext.close();

    // Opened again with nothing in the address, the app goes back to the
    // conversation this account last had open, not to #general.
    const again = await context.newPage();
    await again.goto(origin);
    await expect(again.locator(".channel-header h2")).toHaveText("#design");
    await expect(again).toHaveURL(`${origin}/#/c/${design.id}`);
    // Back leaves the app rather than stopping in #general on the way.
    // Firefox keeps no history entry for a new tab's first blank page, so
    // there Back has nowhere to go and the conversation stays.
    await again.goBack();
    await expect(again).toHaveURL(
      browserName === "firefox" ? `${origin}/#/c/${design.id}` : "about:blank",
    );
    await again.close();
    // Once that conversation is archived, the next start lands in #general.
    await fetch(`${origin}/api/channels/${design.id}`, {
      method: "PATCH",
      headers: as(owner),
      body: JSON.stringify({ archived: true }),
    });
    const later = await context.newPage();
    await later.goto(origin);
    await expect(later.locator(".channel-header h2")).toHaveText("#general");
    await later.close();
    await fetch(`${origin}/api/channels/${design.id}`, {
      method: "PATCH",
      headers: as(owner),
      body: JSON.stringify({ archived: false }),
    });

    // An address for a conversation this account cannot see says so, lands in
    // #general, and does not leave that address in the history to go Back to.
    await page.goto(`${origin}/#/c/${leads.id}`);
    await expect(page.getByRole("alert")).toContainText("That conversation is not available");
    await expect(page).toHaveURL(`${origin}/#/c/${general.id}`);
    await expect(page.locator(".channel-header h2")).toHaveText("#general");
    // Back returns to where the dialog steps above left off.
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}`);

    // A theme chosen in Account settings recolours the page at once, and a
    // reload keeps it.
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    // Each theme's window colour, as the theme picker's swatches show it.
    const deep = (theme: "onyx" | "white") =>
      page.evaluate((name) => {
        const probe = document.createElement("i");
        probe.style.color = `var(--${name}-deep)`;
        document.body.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      }, theme);
    const [onyx, white] = [await deep("onyx"), await deep("white")];
    expect(onyx).not.toBe(white);
    // Nothing chosen yet follows the device, which is light here: White's
    // page colour, then Onyx's graphite.
    expect(await background()).toBe(white);
    await page.goto(`${origin}/#/c/${design.id}/d/account/appearance`);
    const appearance = page.getByRole("tabpanel", { name: "Appearance" });
    await appearance.getByRole("radio", { name: /^Onyx/ }).check();
    await expect.poll(background).toBe(onyx);
    await page.reload();
    await expect(page.locator("textarea")).toBeVisible();
    await expect.poll(background).toBe(onyx);
    await appearance.getByRole("radio", { name: /^White/ }).check();
    await expect.poll(background).toBe(white);
    await appearance.getByRole("radio", { name: /^Match this device/ }).check();
    await expect.poll(background).toBe(white);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(`${origin}/#/c/${design.id}`);

    // Back, Forward and a reload return to where a conversation was being
    // read, not just to the conversation.
    for (let i = 1; i <= 80; i++) {
      await call(owner, `/api/channels/${general.id}/messages`, { text: `Line ${i} of the log` });
    }
    const timeline = page.locator('[aria-label="Message history"]');
    /** The message at the top of the view, and how far above the top its row starts. */
    const topOfView = () =>
      timeline.evaluate((el) => {
        for (const row of el.querySelectorAll<HTMLElement>("[data-mid]")) {
          if (row.offsetTop + row.offsetHeight > el.scrollTop)
            return { id: row.dataset.mid!, offset: Math.round(row.offsetTop - el.scrollTop) };
        }
        return null;
      });
    await nav.getByRole("button", { name: /^#\s*general\b/ }).click();
    await expect(page.getByText("Line 80 of the log", { exact: true })).toBeInViewport();
    await timeline.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
    });
    await expect(page.getByText("Line 80 of the log", { exact: true })).not.toBeInViewport();
    const reading = await topOfView();
    expect(reading).not.toBeNull();
    // Noted as it scrolls, a moment later.
    await expect
      .poll(() => page.evaluate(() => history.state?.ownbase?.scroll?.messageId))
      .toBe(reading!.id);

    await nav.getByRole("button", { name: /^#\s*design\b/ }).click();
    await expect(page.locator(".channel-header h2")).toHaveText("#design");
    await page.goBack();
    await expect(page.locator(".channel-header h2")).toHaveText("#general");
    await expect.poll(topOfView).toEqual(reading);
    await page.reload();
    await expect(page.locator(".channel-header h2")).toHaveText("#general");
    await expect.poll(topOfView).toEqual(reading);
    // Opening it afresh from the sidebar starts at the newest message.
    await nav.getByRole("button", { name: /^#\s*design\b/ }).click();
    await nav.getByRole("button", { name: /^#\s*general\b/ }).click();
    await expect(page.getByText("Line 80 of the log", { exact: true })).toBeInViewport();
  } finally {
    await context.close().catch(() => {});
    if (routeServer.exitCode === null) {
      const exited = new Promise((resolve) => routeServer.once("exit", resolve));
      routeServer.kill();
      await exited;
    }
    rmSync(routeData, { recursive: true, force: true });
  }
});

test("Jump to keeps a name and an Enter typed before its code has arrived", async ({ page }) => {
  // The palette's code held back, as on a slow line in the first moment after
  // signing in, when the workspace has only just asked for it.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/QuickSwitcher-[^/]*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: "alice", password: "password123" }),
  });
  const alice = { authorization: `Bearer ${((await login.json()) as { token: string }).token}` };
  const created = await fetch(`${base}/api/channels`, {
    method: "POST",
    headers: { ...alice, "content-type": "application/json" },
    body: JSON.stringify({ name: "design", type: "public" }),
  });
  expect(created.status).toBe(201);

  await signIn(page, "alice");
  await page.keyboard.press("Control+k");
  const jumpTo = page.getByRole("dialog", { name: "Jump to", exact: true });
  await expect(jumpTo).toContainText("Loading…");
  await page.keyboard.type("design");
  await page.keyboard.press("Enter");
  await expect(jumpTo.getByRole("textbox", { name: "Channel or person" })).toHaveValue("design");
  await expect(page.locator(".channel-header h2")).toHaveText("#general");

  release();
  await expect(page.locator(".channel-header h2")).toHaveText("#design");
  await expect(jumpTo).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message #design" })).toBeFocused();
});

test("somebody with only a keyboard signs in, switches channel, replies, reacts, searches and opens settings @smoke", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const port = 18548;
  const origin = `http://127.0.0.1:${port}`;
  const keyboardData = mkdtempSync(join(tmpdir(), "ownbase-e2e-keyboard-"));
  const keyboardServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      keyboardData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Keys Team",
      "--no-rate-limits",
    ],
    UNREAD,
  );
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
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
    const register = async (handle: string) =>
      (
        await (
          await fetch(`${origin}/api/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
          })
        ).json()
      ).token as string;
    const owner = await register("hana");
    await register("kai");
    const call = async (path: string, body: unknown) =>
      (
        await fetch(`${origin}${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${owner}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    const { channel: design } = await call("/api/channels", { type: "public", name: "design" });
    await call(`/api/channels/${design.id}/messages`, { text: "Which icon set are we using?" });
    await call(`/api/channels/${design.id}/messages`, { text: "The review is on Friday." });

    const page = await context.newPage();
    await page.goto(origin);

    // Sign in. The card puts the cursor in the first field.
    const username = page.getByLabel("Username", { exact: true });
    await expect(username).toBeFocused();
    await page.keyboard.type("kai");
    await pressUntilFocused(page, "Tab", page.getByLabel("Password", { exact: true }));
    await page.keyboard.type("password123");
    await page.keyboard.press("Enter");
    const composer = page.getByRole("textbox", { name: /^Message #/ });
    await expect(composer).toBeFocused();

    // Switch channel from the switcher.
    await page.keyboard.press("Control+k");
    await page.keyboard.type("design");
    await page.keyboard.press("Enter");
    await expect(page.locator(".channel-header h2")).toHaveText("#design");
    await expect(page.getByRole("textbox", { name: "Message #design" })).toBeFocused();

    // Reply in a thread. The list of messages is one Tab stop, the newest
    // message; the arrow keys move between messages, and Enter goes into one's
    // actions.
    const question = page.getByRole("article").filter({ hasText: "Which icon set are we using?" });
    const review = page.getByRole("article").filter({ hasText: "The review is on Friday." });
    await pressUntilFocused(page, "Shift+Tab", review);
    await expect(question).toHaveAttribute("tabindex", "-1");
    await page.keyboard.press("ArrowUp");
    await expect(question).toBeFocused();
    await expect(review).toHaveAttribute("tabindex", "-1");
    await page.keyboard.press("Enter");
    await expect(question.locator(".message-toolbar button").first()).toBeFocused();
    const replyButton = question.getByRole("button", { name: "Reply in thread", exact: true });
    await pressUntilFocused(page, "Tab", replyButton);
    await page.keyboard.press("Enter");
    const thread = page.getByRole("complementary", { name: "Thread", exact: true });
    await expect(thread.getByRole("textbox", { name: "Reply…" })).toBeFocused();
    await page.keyboard.type("The line set");
    await page.keyboard.press("Enter");
    // The composer keeps the words until the device has the send (GL-02).
    const threadReply = thread.getByRole("article").filter({ hasText: "The line set" });
    await expect(threadReply).toBeVisible();
    await expect(thread.getByRole("textbox", { name: "Reply…" })).toHaveValue("");
    // A thread is one Tab stop too, its newest reply, with the arrow keys up to the root.
    const threadRoot = thread.getByRole("article").filter({ hasText: "Which icon set" });
    await expect(threadReply).toHaveAttribute("tabindex", "0");
    await expect(threadRoot).toHaveAttribute("tabindex", "-1");
    await pressUntilFocused(page, "Shift+Tab", threadReply);
    await page.keyboard.press("ArrowUp");
    await expect(threadRoot).toBeFocused();
    // Closing the thread hands focus back to where it was opened from.
    await pressUntilFocused(
      page,
      "Shift+Tab",
      thread.getByRole("button", { name: "Close thread" }),
    );
    await page.keyboard.press("Enter");
    await expect(thread).toHaveCount(0);
    await expect(question).toBeFocused();

    // React, choosing the emoji by name.
    const addReaction = question.getByRole("button", { name: "Add a reaction", exact: true });
    await pressUntilFocused(page, "Tab", addReaction);
    await page.keyboard.press("Enter");
    const picker = page.getByRole("dialog", { name: "Add a reaction" });
    await expect(picker.getByRole("combobox", { name: "Search emoji" })).toBeFocused();
    await page.keyboard.type("rocket");
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(question.getByRole("button", { name: /^🚀 1 reaction, from you$/ })).toBeVisible();

    // Search.
    await page.keyboard.press("Control+f");
    const search = page.getByRole("dialog", { name: "Search messages", exact: true });
    await expect(search.getByRole("textbox", { name: "Search messages" })).toBeFocused();
    await page.keyboard.type("icon set");
    await page.keyboard.press("Enter");
    await expect(search.getByText("Which icon set are we using?")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(search).toHaveCount(0);

    // Settings, from the menu on your own name.
    const accountMenu = page.getByRole("button", { name: /, your account$/ });
    await pressUntilFocused(page, "Shift+Tab", accountMenu, 80);
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "Your account" });
    await pressUntilFocused(
      page,
      "ArrowDown",
      menu.getByRole("menuitem", { name: "Account settings" }),
    );
    await page.keyboard.press("Enter");
    const settings = page.getByRole("dialog", { name: "Account settings" });
    await expect(settings).toBeVisible();
    // One dialog, a section at a time, opening on the profile.
    await expect(settings.getByRole("tab", { name: "Profile" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(settings.getByRole("form", { name: "Your profile" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(accountMenu).toBeFocused();

    // Help is in the same menu: diagnostics show versions and the connection,
    // taken from the real server, before anything is copied.
    await page.keyboard.press("Enter");
    await pressUntilFocused(page, "ArrowDown", menu.getByRole("menuitem", { name: "Diagnostics" }));
    await page.keyboard.press("Enter");
    const diagnostics = page.getByRole("dialog", { name: "Diagnostics" });
    const report = diagnostics.getByLabel("Diagnostics report");
    await expect(report).toContainText(/Server: v\S+, protocol 2/);
    await expect(report).toContainText("Connection: online");
    await page.keyboard.press("Escape");
    await expect(diagnostics).toHaveCount(0);
  } finally {
    await context.close().catch(() => {});
    if (keyboardServer.exitCode === null) {
      const exited = new Promise((resolve) => keyboardServer.once("exit", resolve));
      keyboardServer.kill();
      await exited;
    }
    rmSync(keyboardData, { recursive: true, force: true });
  }
});

test("a long conversation opens at its first unread, and keeps its place as older messages and a picture load above", async ({
  page,
}) => {
  const login = async (handle: string) =>
    (await (
      await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle, password: "password123" }),
      })
    ).json()) as { token: string };
  const alice = await login("alice");
  const bobby = await login("bobby");
  const as = (token: string) => ({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  });
  const { channels } = await (
    await fetch(`${base}/api/channels`, { headers: as(alice.token) })
  ).json();
  const general = channels.find((c: { name: string }) => c.name === "general");
  const post = async (body: object) => {
    const response = await fetch(`${base}/api/channels/${general.id}/messages`, {
      method: "POST",
      headers: as(alice.token),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { message: { seq: number } }).message;
  };
  const upload = new FormData();
  // Copied into a plain Uint8Array: a Buffer may sit on shared memory, which a Blob does not take.
  upload.append(
    "file",
    new Blob([new Uint8Array(solidPng(640, 360))], { type: "image/png" }),
    "plan.png",
  );
  const { file } = await (
    await fetch(`${base}/api/channels/${general.id}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${alice.token}` },
      body: upload,
    })
  ).json();
  // Two pages and more that Bobby has read, a picture among them, then more
  // unread than one screen holds, fewer than one page.
  let readUpTo = 0;
  for (let i = 1; i <= 100; i++) {
    readUpTo = (await post({ text: `Read note ${i}` })).seq;
    if (i === 90) await post({ text: "The site plan", fileIds: [file.id] });
  }
  for (let i = 1; i <= 45; i++) await post({ text: `Unread note ${i}` });
  const marked = await fetch(`${base}/api/channels/${general.id}/read`, {
    method: "POST",
    headers: as(bobby.token),
    body: JSON.stringify({ seq: readUpTo }),
  });
  expect(marked.ok).toBe(true);
  // Files wait until the test lets them through.
  const held: { url: string; release: () => void }[] = [];
  let letThrough = false;
  await page.route("**/api/files/**", (route) => {
    if (letThrough) return route.continue();
    held.push({ url: route.request().url(), release: () => void route.continue() });
  });

  await signIn(page, "bobby");
  await expect(page.locator(".channel-header h2")).toHaveText("#general");
  const history = page.getByLabel("Message history", { exact: true });
  const rows = page.locator("[data-mid]");
  /** How far below the top of the view a message's row starts. */
  const placeOf = (id: string) =>
    history.evaluate((el, mid) => {
      const row = el.querySelector<HTMLElement>(`[data-mid="${mid}"]`);
      return row && Math.round(row.offsetTop - el.scrollTop);
    }, id);
  const settled = async () => {
    await expect(history).toHaveAttribute("aria-busy", "false");
    await atRest(page);
  };

  // More unread than fits opens at the New line, not at the newest.
  await expect(page.getByRole("separator", { name: "New messages" })).toBeInViewport();
  await expect(page.getByText("Unread note 45", { exact: true })).not.toBeInViewport();
  // The New line sits near the top of the newest page, so the page before it
  // loads straight away, and the line stays where it was.
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(100);
  await settled();
  await expect(page.getByRole("separator", { name: "New messages" })).toBeInViewport();

  // Older messages loading above leave the message at the top where it was.
  // It is not the top one any more: Load older sat over it, and rows do now.
  const loaded = await rows.count();
  const reading = await history.evaluate((el) => {
    el.scrollTop = 0;
    const row = el.querySelector<HTMLElement>("[data-mid]")!;
    return { id: row.dataset.mid!, offset: Math.round(row.offsetTop - el.scrollTop) };
  });
  await expect.poll(() => rows.count()).toBeGreaterThan(loaded);
  await settled();
  await expect.poll(() => placeOf(reading.id)).toBe(reading.offset);

  // So does a picture arriving while most of it is above the view: its place
  // was kept for it. One wholly above is not fetched until it comes into view.
  const picture = page.getByRole("button", { name: "Open image plan.png", exact: true });
  const below = await history.evaluate((el) => {
    const all = [...el.querySelectorAll<HTMLElement>("[data-mid]")];
    const at = all.findIndex((row) => row.textContent?.includes("The site plan"));
    el.scrollTop = all[at]!.offsetTop + all[at]!.offsetHeight - 60;
    return all[at + 1]!.dataset.mid!;
  });
  await expect.poll(() => held.some(({ url }) => url.includes(file.id))).toBe(true);
  await settled();
  const beforePicture = await placeOf(below);
  letThrough = true;
  for (const { release } of held.splice(0)) release();
  await expect
    .poll(() =>
      picture
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
        .catch(() => false),
    )
    .toBe(true);
  expect(await placeOf(below)).toBe(beforePicture);
});

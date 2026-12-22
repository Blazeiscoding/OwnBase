import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Waits for what is moving to stop, such as a sheet rising or a panel
 * stepping in, so a place is measured where it comes to rest. Loops, such as
 * a spinner, never stop and are not waited for.
 */
export async function atRest(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.timeline === document.timeline &&
            animation.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

export async function expectInsideViewport(page: Page, element: Locator) {
  await atRest(page);
  const box = await element.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
}

/**
 * What a side panel or the phone's drawer covers is out of reach, but the main
 * landmark around it stays, so the page always has one (axe's
 * `landmark-one-main`).
 */
export async function expectMainCovered(page: Page, where?: string) {
  await expect(page.locator("main > [inert]"), where).toHaveCount(1);
  await expect(page.getByRole("main"), where).toHaveCount(1);
  expect(
    await page.locator("main").evaluate((main) => main.closest("[inert]") === null),
    where,
  ).toBe(true);
}

export async function expectTooltipInsideViewport(page: Page, trigger: Locator, text: string) {
  await trigger.focus();
  const tooltip = page.getByRole("tooltip").filter({ hasText: text });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveAttribute("data-side", "bottom");
  await expectInsideViewport(page, tooltip);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
}

/** The notice that carries `text`, for its geometry and its own buttons. */
export function notice(page: Page, text: string) {
  return page.locator("[data-toast]").filter({ hasText: text });
}

/** Fails when `a` and `b` overlap on screen. */
export async function expectApart(a: Locator, b: Locator) {
  const [one, two] = await Promise.all([a.boundingBox(), b.boundingBox()]);
  expect(one).not.toBeNull();
  expect(two).not.toBeNull();
  const overlapX = Math.min(one!.x + one!.width, two!.x + two!.width) - Math.max(one!.x, two!.x);
  const overlapY = Math.min(one!.y + one!.height, two!.y + two!.height) - Math.max(one!.y, two!.y);
  expect(overlapX <= 0 || overlapY <= 0).toBe(true);
}

/** Whether the modal layer has made `element` or anything around it inert. */
export function isInert(element: Locator) {
  return element.evaluate((el) => el.closest("[inert]") !== null);
}

/**
 * Presses a key until `target` has focus, as somebody without a pointer would.
 * Fails rather than looping forever when the target is not reachable that way.
 */
export async function pressUntilFocused(page: Page, key: string, target: Locator, limit = 40) {
  for (let presses = 0; presses < limit; presses++) {
    if (await target.evaluate((element) => element === document.activeElement).catch(() => false))
      return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused({ timeout: 1 });
}

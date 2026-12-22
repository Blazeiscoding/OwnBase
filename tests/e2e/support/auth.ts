import { expect, type Locator, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { base } from "./workspace.js";

/**
 * Opens the join screen at the workspace's own address. A browser served by a
 * workspace goes straight to its sign-in card, so the address field is only
 * there when the app has to ask which workspace is meant.
 */
export async function openAuthCard(page: Page) {
  const address = page.getByPlaceholder("192.168.1.42:8543 or chat.yourteam.dev");
  const username = page.getByLabel("Username", { exact: true });
  // Whichever the join screen settles on: a served browser skips the list.
  await expect(address.or(username).first()).toBeVisible();
  if (await address.isVisible().catch(() => false)) {
    await address.fill(base);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
  }
  await expect(username).toBeVisible();
}

/** The same, from a cold load. */
export async function reachAuthCard(page: Page) {
  await page.goto(base);
  await openAuthCard(page);
}

export async function register(page: Page, handle: string, claim?: string) {
  await reachAuthCard(page);
  const create = page.getByRole("tab", { name: "Create account", exact: true });
  if (await create.isVisible()) await create.click();
  await page.getByLabel("Username", { exact: true }).fill(handle);
  await page.getByLabel("Display name", { exact: true }).fill(handle);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  if (claim) {
    await page.getByLabel("Workspace claim code", { exact: true }).fill("incorrect-code");
    await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
    await expect(page.getByRole("alert")).toContainText("not accepted");
    await expect(page.getByLabel("Username", { exact: true })).toHaveValue(handle);
    await page.getByLabel("Workspace claim code", { exact: true }).fill(claim);
  }
  await page.getByRole("button", { name: /^(Join|Create) workspace$/ }).click();
  await expect(page.locator("textarea")).toBeVisible();
  // The claim makes this account the workspace's first, its owner.
  if (claim) await dismissWelcome(page);
}

/**
 * The account that founds a workspace lands on inviting people (UX-42): a
 * link ready to copy, then Done for the workspace behind it.
 */
export async function dismissWelcome(page: Page) {
  const welcome = page.getByRole("dialog", { name: "Invite your people", exact: true });
  await expect(welcome.locator("code").filter({ hasText: "/#/join/" })).toBeVisible();
  await welcome.getByRole("button", { name: "Done", exact: true }).click();
  await expect(welcome).toHaveCount(0);
}

/**
 * What an authenticator app shows for a key and a thirty-second step (RFC
 * 6238), worked out here apart from the server's own.
 */
export function totp(key: string, step: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...key].map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0")).join("");
  const secret = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Signs an existing account in, rather than creating one. */
export async function signIn(page: Page, handle: string) {
  await reachAuthCard(page);
  const signInTab = page.getByRole("tab", { name: "Sign in", exact: true }).first();
  if (await signInTab.isVisible().catch(() => false)) await signInTab.click();
  await page.getByLabel("Username", { exact: true }).fill(handle);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page.locator("textarea")).toBeVisible();
  await takesTyping(page.locator("textarea"));
}

/**
 * Waits until a composer takes typing. Keys pressed before then are lost, and
 * pressSequentially, unlike fill, does not wait. The box is disabled until its
 * saved scheduling state has loaded, which takes a moment after it shows. After
 * a send it refuses typing until this device has kept the send, saying so with
 * aria-readonly rather than readonly (a phone's keyboard would drop), which
 * toBeEditable does not read on a textarea.
 */
export async function takesTyping(box: Locator) {
  await expect(box).toBeEnabled();
  await expect(box).toHaveAttribute("aria-readonly", "false");
}

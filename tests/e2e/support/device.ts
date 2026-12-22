import { test, chromium, type Browser, type Page } from "@playwright/test";
import { spawn } from "node:child_process";

/**
 * What the web client keeps on this device, by key: in IndexedDB where the
 * browser has it (F01), and what is left in localStorage. Read without
 * creating the database, which the client would then not set up.
 */
export async function deviceValues(page: Page) {
  return page.evaluate(async () => {
    const prefix = "ownbase:";
    const legacy: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)!;
      if (name.startsWith(prefix)) legacy[name.slice(prefix.length)] = localStorage.getItem(name)!;
    }
    const indexed = await new Promise<Record<string, string> | null>((resolve) => {
      const open = indexedDB.open("ownbase-device");
      open.onupgradeneeded = () => open.transaction!.abort();
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("values");
        const keys = tx.objectStore("values").getAllKeys();
        const raws = tx.objectStore("values").getAll();
        tx.oncomplete = () => {
          db.close();
          resolve(
            Object.fromEntries((keys.result as string[]).map((key, i) => [key, raws.result[i]])),
          );
        };
        tx.onerror = () => {
          db.close();
          resolve(null);
        };
      };
    });
    return { indexed, legacy };
  });
}

/** The value the web client keeps under `key` on this device, or null. */
export async function deviceValue<T>(page: Page, key: string): Promise<T | null> {
  const { indexed, legacy } = await deviceValues(page);
  const raw = indexed?.[key] ?? legacy[key];
  return raw === undefined ? null : (JSON.parse(raw) as T);
}

/** The token of the first workspace this browser is signed in to. */
export async function savedToken(page: Page) {
  return (await deviceValue<{ token: string }[]>(page, "servers"))![0]!.token;
}

/**
 * A browser this test starts and may kill outright, as a crash or a power
 * cut would, on a profile kept on disk so the next launch finds what the
 * last one stored. Playwright's own browsers cannot be killed that way.
 */
export async function launchProfile(profile: string) {
  const executable =
    test.info().project.use.launchOptions?.executablePath ?? chromium.executablePath();
  const process_ = spawn(
    executable,
    [
      "--headless=new",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      // The size every other journey runs at: a browser's own default can
      // be narrow enough to fold the sidebar away.
      "--window-size=1280,820",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const endpoint = await new Promise<string>((resolve, reject) => {
    let said = "";
    process_.stderr!.on("data", (chunk) => {
      said += String(chunk);
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(said);
      if (found) resolve(found[1]!);
    });
    process_.once("exit", (code) => reject(new Error(`The browser exited (${code}): ${said}`)));
  });
  const browser: Browser = await chromium.connectOverCDP(endpoint);
  const kill = async () => {
    const gone = new Promise((resolve) => process_.once("exit", resolve));
    process_.kill("SIGKILL");
    await gone;
  };
  const context = browser.contexts()[0]!;
  const open = async () => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    return page;
  };
  return { browser, context, open, kill };
}

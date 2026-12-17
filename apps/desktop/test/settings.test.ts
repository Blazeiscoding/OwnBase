import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SavedServer } from "@ownbase/client-core/savedSignIns";
import type { CredentialProtector } from "../src/main/credentials.js";
import { createProtector } from "../src/main/protector.js";
import { createSettingsStorage } from "../src/main/settings.js";
import { encrypt, fakeSafeStorage } from "./fakePasswordStore.js";

/**
 * The desktop settings file and the saved sign-ins inside it, over a fake OS
 * key store. Sign-in tokens are credentials: they must never reach the file,
 * an error or a log as plain text, and a locked key store must never become a
 * reason to write them that way.
 */
const TOKEN = "slk_session_secret_value";
const server: SavedServer = {
  url: "http://192.168.1.20:8543",
  token: TOKEN,
  workspaceName: "Rocket Team",
  handle: "sam",
  lastUsedAt: 1_700_000_000_000,
};

type FakeKeyStore = CredentialProtector & { available: boolean; key: number };

/** A key store whose "encryption" is reversible only with the same key. */
function keyStore(key = 7): FakeKeyStore {
  const store: FakeKeyStore = {
    available: true,
    key,
    isAvailable: async () => store.available,
    encryptString: async (value: string) =>
      Buffer.from(Buffer.from(value, "utf8").map((byte) => byte ^ store.key)),
    decryptString: async (value: Buffer) => {
      const text = Buffer.from(value.map((byte) => byte ^ store.key)).toString("utf8");
      // A different key yields bytes that are not the JSON that went in.
      if (!text.startsWith("[")) throw new Error("wrong key");
      return { value: text, stale: false };
    },
  };
  return store;
}

let dir: string;
let file: string;
const onDisk = () => readFileSync(file, "utf8");
const writeRaw = (value: unknown) =>
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ownbase-settings-"));
  file = join(dir, "settings.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("distinguishes an absent registry key from a present null value for migration", async () => {
  const settings = createSettingsStorage(file, keyStore());
  expect(await settings.get("hostedWorkspaces", { strict: true, distinguishMissing: true })).toBe(
    undefined,
  );
  writeRaw({ hostedWorkspaces: null });
  expect(
    await settings.get("hostedWorkspaces", { strict: true, distinguishMissing: true }),
  ).toBeNull();
});

describe("saved sign-ins in the settings file", () => {
  it("keeps them encrypted on disk and gives them back whole", async () => {
    const settings = createSettingsStorage(file, keyStore());
    await settings.set("servers", [server]);
    expect(onDisk()).not.toContain(TOKEN);
    const stored = JSON.parse(onDisk()).servers;
    expect(Object.keys(stored).sort()).toEqual(["ciphertext", "kind", "version"]);
    expect(stored).toMatchObject({ kind: "ownbase.saved-servers", version: 1 });
    expect(await settings.get("servers")).toEqual([server]);
  });

  it("encrypts sign-ins an earlier version left in plain text the first time they are read", async () => {
    writeRaw({ servers: [server], theme: "light" });
    const settings = createSettingsStorage(file, keyStore());
    expect(await settings.get("servers")).toEqual([server]);
    expect(onDisk()).not.toContain(TOKEN);
    expect(JSON.parse(onDisk()).theme).toBe("light");
    expect(await settings.get("servers")).toEqual([server]);
  });

  it("writes nothing in plain text while the key store is locked, and says to unlock it", async () => {
    const locked = keyStore();
    locked.available = false;
    const settings = createSettingsStorage(file, locked);
    await expect(settings.set("servers", [server])).rejects.toThrow(
      "This computer's password store is locked or unavailable. Unlock it and try again. If that does not help, restart OwnBase.",
    );
    expect(() => onDisk()).toThrow();

    // An earlier version's plain-text sign-ins stay where they are rather
    // than being copied, unprotected, into a new file.
    writeRaw({ servers: [server] });
    const before = onDisk();
    await expect(settings.get("servers")).rejects.toThrow(/unavailable/);
    await expect(settings.set("theme", "dark")).rejects.toThrow(/unavailable/);
    expect(onDisk()).toBe(before);
  });

  it("refuses to overwrite sign-ins it cannot unlock, but can always forget them", async () => {
    await createSettingsStorage(file, keyStore(7)).set("servers", [server]);
    const saved = onDisk();
    // Another system account, or a reinstalled OS, has a different key.
    const elsewhere = createSettingsStorage(file, keyStore(9));
    await expect(elsewhere.get("servers")).rejects.toThrow(
      "OwnBase could not unlock your saved sign-ins. Unlock this computer's password store, or sign in to this computer with the account that saved them, then restart OwnBase.",
    );
    await expect(elsewhere.set("servers", [{ ...server, token: "another" }])).rejects.toThrow(
      /could not unlock/,
    );
    expect(onDisk()).toBe(saved);

    await elsewhere.set("servers", []);
    expect(JSON.parse(onDisk()).servers).toEqual([]);
    expect(await elsewhere.get("servers")).toEqual([]);
  });

  it("refuses malformed sign-ins without repeating what was in them", async () => {
    const settings = createSettingsStorage(file, keyStore());
    for (const bad of [
      [{ ...server, token: "" }],
      [{ ...server, url: `http://sam:${TOKEN}@example.org` }],
      [{ ...server, url: `https://example.org/?token=${TOKEN}` }],
      [{ ...server, lastUsedAt: -1 }],
      [{ ...server, url: "ftp://example.org" }],
      { servers: [server] },
    ]) {
      const error = await settings.set("servers", bad).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(TOKEN);
    }
    expect(() => onDisk()).toThrow();
  });

  it("refuses an envelope that was edited by hand", async () => {
    const settings = createSettingsStorage(file, keyStore());
    await settings.set("servers", [server]);
    const stored = JSON.parse(onDisk());
    for (const tampered of [
      { ...stored.servers, extra: true },
      { ...stored.servers, version: 2 },
      { ...stored.servers, ciphertext: "" },
      { ...stored.servers, ciphertext: "not base64!" },
      // Base64 that decodes but is not written canonically.
      { ...stored.servers, ciphertext: "QQ" },
    ]) {
      writeRaw({ servers: tampered });
      await expect(settings.get("servers")).rejects.toThrow(/invalid or use an unsupported format/);
    }
  });
});

/**
 * An earlier version saved these with Electron's older calls. On KDE only
 * those can read them, and Electron 46 has them no more, so they are saved
 * again while both are here.
 */
describe("sign-ins to be saved again", () => {
  const OLDER = 9;
  const protectedBy = (key: number) => ({
    kind: "ownbase.saved-servers",
    version: 1,
    ciphertext: encrypt(JSON.stringify([server]), key).toString("base64"),
  });
  const over = (fake: ReturnType<typeof fakeSafeStorage>) =>
    createSettingsStorage(file, createProtector(fake.storage, "linux"));

  it("are saved with the newer calls the first time they are read, and need the older no more", async () => {
    writeRaw({ theme: "light", servers: protectedBy(OLDER) });
    const fake = fakeSafeStorage({ older: OLDER });
    expect(await over(fake).get("servers")).toEqual([server]);
    expect(JSON.parse(onDisk()).theme).toBe("light");
    expect(await over(fake).get("servers")).toEqual([server]);
    expect(fake.decryptString).toHaveBeenCalledOnce();
    // Electron 46.
    expect(await over(fakeSafeStorage({ older: null })).get("servers")).toEqual([server]);
  });

  it("can be replaced before anything has read them", async () => {
    writeRaw({ servers: protectedBy(OLDER) });
    const next = { ...server, token: "another" };
    await over(fakeSafeStorage({ older: OLDER })).set("servers", [next]);
    expect(await over(fakeSafeStorage({ older: null })).get("servers")).toEqual([next]);
  });

  it("are saved again when the password store has a better key for them", async () => {
    writeRaw({ servers: protectedBy(5) });
    expect(await over(fakeSafeStorage({ version: "v12" })).get("servers")).toEqual([server]);
    expect(Buffer.from(JSON.parse(onDisk()).servers.ciphertext, "base64").toString()).toMatch(
      /^v12/,
    );
  });

  it.each([
    // What Linux gives while no store answers: not protected.
    ["nothing protects them", () => fakeSafeStorage({ older: OLDER, version: "v10" })],
    [
      "the file cannot be written",
      () => (mkdirSync(`${file}.tmp`), fakeSafeStorage({ older: OLDER })),
    ],
  ])("are still given, and left as they were, when %s", async (_why, fake) => {
    writeRaw({ servers: protectedBy(OLDER) });
    const before = onDisk();
    expect(await over(fake()).get("servers")).toEqual([server]);
    expect(onDisk()).toBe(before);
  });

  it("never take the place of a change made while the password store is answering", async () => {
    writeRaw({ count: 0, servers: protectedBy(OLDER) });
    const fake = fakeSafeStorage({ older: OLDER });
    // Each answer takes less time than the one before, so one not waited for comes too late.
    let wait = 40;
    const slow = fake.storage.encryptStringAsync;
    fake.storage.encryptStringAsync = async (value) => {
      await new Promise((done) => setTimeout(done, (wait /= 2)));
      return slow(value);
    };
    const settings = over(fake);
    const next = { ...server, token: "another" };
    const count = () => settings.update("count", (now) => (now as number) + 1);
    const [read] = await Promise.all([
      settings.get("servers"),
      count(),
      settings.set("servers", [next]),
      count(),
    ]);
    expect(read).toEqual([server]);
    expect(await settings.get("servers")).toEqual([next]);
    expect(await settings.get("count")).toBe(2);
  });
});

describe("the rest of the settings file", () => {
  it("reads nothing from a file that is not JSON, without quoting it", async () => {
    writeRaw(`{"servers": [{"token": "${TOKEN}"`);
    const settings = createSettingsStorage(file, keyStore());
    const error = await settings.get("servers").catch((e: Error) => e);
    expect((error as Error).message).toBe(
      "OwnBase could not read its settings file because the file is damaged.",
    );
    // Ordinary settings fall back to nothing, unless the caller must know.
    expect(await settings.get("theme")).toBeNull();
    await expect(settings.get("theme", { strict: true })).rejects.toThrow(/file is damaged/);
  });

  it("applies writes in the order they were asked for", async () => {
    const settings = createSettingsStorage(file, keyStore());
    await Promise.all([
      settings.set("theme", "light"),
      settings.set("servers", [server]),
      settings.set("theme", "dark"),
      settings.set("density", "compact"),
    ]);
    expect(await settings.get("theme")).toBe("dark");
    expect(await settings.get("density")).toBe("compact");
    expect(await settings.get("servers")).toEqual([server]);
  });

  it("refuses a value that cannot be stored, and keeps what was there", async () => {
    const settings = createSettingsStorage(file, keyStore());
    await settings.set("theme", "light");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await expect(settings.set("layout", cyclic)).rejects.toThrow(
      "OwnBase could not save its settings because one value cannot be stored.",
    );
    expect(await settings.get("theme")).toBe("light");
  });
});

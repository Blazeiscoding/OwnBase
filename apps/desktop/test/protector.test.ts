import { describe, expect, it } from "vitest";
import { createProtector } from "../src/main/protector.js";
import { encrypt, fakeSafeStorage } from "./fakePasswordStore.js";

/**
 * Electron's newer password store calls, and the older ones that saved what
 * this computer may still hold. On KDE the newer cannot read what the older
 * wrote (electron#55760).
 */
const SECRET = "slk_session_secret_value";

describe("what is encrypted", () => {
  it("is refused on Linux when no store protected it, which only its start says", async () => {
    const { storage } = fakeSafeStorage({ version: "v10" });
    await expect(createProtector(storage, "linux").encryptString(SECRET)).rejects.toThrow(
      /did not answer/,
    );
    // The usual start of protected data elsewhere.
    const windows = await createProtector(storage, "win32").encryptString(SECRET);
    expect(windows.subarray(0, 3).toString()).toBe("v10");
  });

  it("is refused when it does not read back", async () => {
    const { storage } = fakeSafeStorage();
    storage.encryptStringAsync = async () => encrypt("something else", 5);
    await expect(createProtector(storage, "win32").encryptString(SECRET)).rejects.toThrow(
      /does not read back/,
    );
  });

  it.each(["basic_text", "unknown"])("has no protection on Linux with %s", async (backend) => {
    const { storage } = fakeSafeStorage({ backend });
    expect(await createProtector(storage, "linux").isAvailable()).toBe(false);
    expect(await createProtector(storage, "win32").isAvailable()).toBe(true);
  });
});

describe("what the older calls wrote", () => {
  it.each([
    ["fail", undefined],
    ["give garbled text", "\uFFFD\u0003k\uFFFD"],
  ])("is read with them on Linux when the newer ones %s", async (_how, garbled) => {
    const { storage } = fakeSafeStorage(garbled === undefined ? {} : { garbled });
    expect(await createProtector(storage, "linux").decryptString(encrypt(SECRET, 9))).toEqual({
      value: SECRET,
      stale: true,
    });
  });

  it.each(["win32", "darwin"] as const)("never brings them into use on %s", async (platform) => {
    const { storage, isEncryptionAvailable, decryptString } = fakeSafeStorage();
    const protector = createProtector(storage, platform);
    await protector.isAvailable();
    await protector.encryptString(SECRET);
    await expect(protector.decryptString(encrypt(SECRET, 9))).rejects.toThrow(/wrong key/);
    expect(isEncryptionAvailable).not.toHaveBeenCalled();
    expect(decryptString).not.toHaveBeenCalled();
  });

  it("is not tried with them where that is sure to fail", async () => {
    const { storage, isEncryptionAvailable, decryptString } = fakeSafeStorage();
    const protector = createProtector(storage, "linux");
    // They never wrote this kind.
    await expect(protector.decryptString(encrypt(SECRET, 9, "v12"))).rejects.toThrow();
    isEncryptionAvailable.mockReturnValue(false);
    await expect(protector.decryptString(encrypt(SECRET, 9))).rejects.toThrow();
    expect(decryptString).not.toHaveBeenCalled();
  });
});

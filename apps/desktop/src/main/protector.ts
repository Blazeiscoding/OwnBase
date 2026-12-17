import type { CredentialProtector } from "./credentials.js";

/**
 * What OwnBase uses of Electron's safeStorage, valid only once the app is
 * ready. The two optional calls are the older ones that answer at once:
 * Electron 46 no longer has them.
 */
export interface SafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(value: string): Promise<Buffer>;
  decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  /** Linux only. */
  getSelectedStorageBackend(): string;
  isEncryptionAvailable?(): boolean;
  decryptString?(value: Buffer): string;
}

/** Neither secret kept here ever holds these, and text read with the wrong key nearly always does. */
const GARBLED = /[\p{Cc}\uFFFD]/u;

const startsWith = (value: Buffer, version: string) =>
  value.subarray(0, version.length).toString("latin1") === version;

/** Protects secrets with the system's password store, through Electron's safeStorage. */
export function createProtector(
  storage: SafeStorage,
  platform: NodeJS.Platform,
): CredentialProtector {
  /**
   * What OwnBase wrote with the older calls, or null. On KDE they keep their
   * key in another KWallet entry, which the newer ones never look in
   * (electron#55760). Nowhere else can they read more than the newer ones,
   * and on macOS they could ask for the Keychain a second time. They only
   * ever wrote "v11" here, and a read that fails can crash something later
   * (electron#55424), so anything else is left alone. This can go once nobody
   * updates from a version that saved with them.
   */
  function readOlder(value: Buffer): string | null {
    if (platform !== "linux" || !startsWith(value, "v11")) return null;
    try {
      return storage.isEncryptionAvailable?.() ? (storage.decryptString?.(value) ?? null) : null;
    } catch {
      return null;
    }
  }

  return {
    async isAvailable() {
      // Asked first: without a store there is nothing to wait for.
      if (
        platform === "linux" &&
        ["basic_text", "unknown"].includes(storage.getSelectedStorageBackend())
      )
        return false;
      return storage.isAsyncEncryptionAvailable();
    },
    async encryptString(value) {
      const encrypted = await storage.encryptStringAsync(value);
      // With no store answering, Linux encrypts with a key anyone can look up,
      // and says so only here. On Windows and macOS "v10" is the usual start.
      if (platform === "linux" && startsWith(encrypted, "v10"))
        throw new Error("The password store did not answer.");
      // It may replace the only copy there is, so it must read back first.
      if ((await storage.decryptStringAsync(encrypted)).result !== value)
        throw new Error("What was encrypted does not read back.");
      return encrypted;
    },
    async decryptString(value) {
      let read;
      try {
        read = await storage.decryptStringAsync(value);
      } catch (error) {
        const older = readOlder(value);
        if (older === null) throw error;
        return { value: older, stale: true };
      }
      // Linux's encryption has no check on what comes out: about one wrong key
      // in a hundred gives garbled text instead of an error.
      const older = GARBLED.test(read.result) ? readOlder(value) : null;
      return older === null
        ? { value: read.result, stale: read.shouldReEncrypt }
        : { value: older, stale: true };
    },
  };
}

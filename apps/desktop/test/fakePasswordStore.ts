import { vi } from "vitest";
import type { CredentialProtector } from "../src/main/credentials.js";
import type { SafeStorage } from "../src/main/protector.js";

/** Protects nothing: for what is tested beside the secrets in a settings file. */
export const openProtector: CredentialProtector = {
  isAvailable: async () => true,
  encryptString: async (value) => Buffer.from(value),
  decryptString: async (value) => ({ value: value.toString(), stale: false }),
};

/** A reversible stand-in for encryption: the version, the key, then the text mixed with it. */
export function encrypt(value: string, key: number, version = "v11"): Buffer {
  const text = Buffer.from(value, "utf8").map((byte) => byte ^ key);
  return Buffer.concat([Buffer.from(version, "latin1"), Buffer.from([key]), text]);
}

function decrypt(value: Buffer, key: number): string {
  if (value[3] !== key) throw new Error("wrong key");
  return Buffer.from(value.subarray(4).map((byte) => byte ^ key)).toString("utf8");
}

/**
 * Electron's safeStorage, whose older and newer calls keep a key each, as on
 * KDE. With `older: null` it has only the newer calls, as Electron 46 does.
 */
export function fakeSafeStorage(
  options: {
    newer?: number;
    older?: number | null;
    version?: string;
    backend?: string;
    /** What the newer calls give for data they have the wrong key for, instead of failing. */
    garbled?: string;
  } = {},
) {
  const { newer = 5, older = 9, version = "v11" } = options;
  const isEncryptionAvailable = vi.fn(() => true);
  const decryptString = vi.fn((value: Buffer) => decrypt(value, older!));
  const storage: SafeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => encrypt(value, newer, version),
    decryptStringAsync: async (value) => {
      if (options.garbled !== undefined && value[3] !== newer)
        return { result: options.garbled, shouldReEncrypt: false };
      return {
        result: decrypt(value, newer),
        // Electron asks for it when another kind of key is now the one to use.
        shouldReEncrypt: value.subarray(0, 3).toString() !== version,
      };
    },
    getSelectedStorageBackend: () => options.backend ?? "kwallet6",
    ...(older === null ? {} : { isEncryptionAvailable, decryptString }),
  };
  return { storage, isEncryptionAvailable, decryptString };
}

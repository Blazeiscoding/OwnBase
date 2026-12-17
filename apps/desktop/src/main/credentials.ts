import { parseSavedServers, type SavedServer } from "@ownbase/client-core/savedSignIns";

/** The system's password store (protector.ts), usable once the app is ready. */
export interface CredentialProtector {
  isAvailable(): Promise<boolean>;
  /** Resolves only to what reads back as `value`, so it may replace an older copy. */
  encryptString(value: string): Promise<Buffer>;
  /** `stale` asks for the value to be encrypted and saved again, while it can still be read. */
  decryptString(value: Buffer): Promise<{ value: string; stale: boolean }>;
}

export interface ProtectedServers {
  kind: "ownbase.saved-servers";
  version: 1;
  ciphertext: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Reads sign-ins the window saves, refusing anything else without saying what it held. */
function savedServers(value: unknown): SavedServer[] {
  if (!Array.isArray(value)) throw new Error("Could not read saved sign-ins.");
  return parseSavedServers(value);
}

export function validateProtectedServers(value: unknown): ProtectedServers {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !["kind", "version", "ciphertext"].includes(key)) ||
    value.kind !== "ownbase.saved-servers" ||
    value.version !== 1 ||
    typeof value.ciphertext !== "string" ||
    value.ciphertext.length === 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.ciphertext) ||
    Buffer.from(value.ciphertext, "base64").toString("base64") !== value.ciphertext
  )
    throw new Error("Saved workspace credentials are invalid or use an unsupported format.");
  return value as unknown as ProtectedServers;
}

/** Refuses, with `refusal`, while the system's password store cannot protect a secret. */
export async function requireProtection(
  protector: CredentialProtector,
  refusal: string,
): Promise<void> {
  let available = false;
  try {
    available = await protector.isAvailable();
  } catch {
    // A locked or missing OS key store must not enable a plaintext fallback.
  }
  if (!available) throw new Error(refusal);
}

// The store is asked for its key once per run, so unlocking it may not be enough.
const STORE_LOCKED =
  "This computer's password store is locked or unavailable. Unlock it and try again. If that does not help, restart OwnBase.";

export async function encodeSavedServers(
  value: unknown,
  protector: CredentialProtector,
): Promise<ProtectedServers | []> {
  const servers = savedServers(value);
  if (servers.length === 0) return [];
  await requireProtection(protector, STORE_LOCKED);
  let ciphertext: Buffer;
  try {
    ciphertext = await protector.encryptString(JSON.stringify(servers));
  } catch {
    throw new Error(
      "OwnBase could not protect your saved sign-ins. Unlock this computer's password store and try again. If that does not help, restart OwnBase.",
    );
  }
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length === 0)
    throw new Error("OwnBase could not protect your saved sign-ins.");
  return {
    kind: "ownbase.saved-servers",
    version: 1,
    ciphertext: ciphertext.toString("base64"),
  };
}

/**
 * Legacy arrays are accepted here; the settings layer migrates them before
 * returning them. `stale` sign-ins are to be saved again.
 */
export async function decodeSavedServers(
  value: unknown,
  protector: CredentialProtector,
): Promise<{ servers: SavedServer[]; stale: boolean }> {
  if (Array.isArray(value)) return { servers: savedServers(value), stale: false };
  const envelope = validateProtectedServers(value);
  await requireProtection(protector, STORE_LOCKED);
  let decrypted: unknown;
  let stale: boolean;
  try {
    const read = await protector.decryptString(Buffer.from(envelope.ciphertext, "base64"));
    decrypted = JSON.parse(read.value);
    stale = read.stale;
  } catch {
    throw new Error(
      "OwnBase could not unlock your saved sign-ins. Unlock this computer's password store, or sign in to this computer with the account that saved them, then restart OwnBase.",
    );
  }
  return { servers: savedServers(decrypted), stale };
}

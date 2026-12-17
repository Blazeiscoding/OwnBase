import { describe, expect, it } from "vitest";
import type { CallRelay } from "@ownbase/server";
import { decodeRelay, encodeRelay, resolveDraft, summarize } from "../src/main/callRelay.js";
import type { CredentialProtector } from "../src/main/credentials.js";

/**
 * The relay calls hosted here are given, kept in the settings file. Its API
 * token or password is a credential: it never reaches the file in plain text,
 * the hosting window, or an error.
 */
const TOKEN = "cf-turn-api-token-secret";
const cloudflare: CallRelay = { kind: "cloudflare", keyId: "4c1b5e7f9a", apiToken: TOKEN };
const custom: CallRelay = {
  kind: "custom",
  urls: ["turn:relay.example.org:3478", "turns:relay.example.org:5349"],
  username: "workspace",
  credential: "relay-password",
};

/** A key store whose "encryption" is reversible only with the same key. */
function keyStore(key = 7, available = true): CredentialProtector {
  return {
    isAvailable: async () => available,
    encryptString: async (value) =>
      Buffer.from([key, ...Buffer.from(value, "utf8").map((byte) => byte ^ key)]),
    decryptString: async (value) => {
      if (value[0] !== key) throw new Error("wrong key");
      const text = Buffer.from(value.subarray(1).map((byte) => byte ^ key)).toString("utf8");
      return { value: text, stale: false };
    },
  };
}

describe("keeping the relay", () => {
  it("keeps the secret encrypted and reads back the same relay", async () => {
    for (const relay of [cloudflare, custom]) {
      const stored = await encodeRelay(relay, keyStore());
      expect(JSON.stringify(stored)).not.toContain(
        relay.kind === "cloudflare" ? relay.apiToken : relay.credential,
      );
      const read = await decodeRelay(JSON.parse(JSON.stringify(stored)), keyStore());
      expect(read).toEqual({ relay, stale: false });
    }
  });

  it("refuses to keep a secret without the OS key store, rather than in plain text", async () => {
    await expect(encodeRelay(cloudflare, keyStore(7, false))).rejects.toThrow(
      /password store is locked or unavailable/,
    );
  });

  it("shows the hosting window everything but the secret", () => {
    expect(summarize(cloudflare)).toEqual({ kind: "cloudflare", keyId: "4c1b5e7f9a" });
    expect(summarize(custom)).toEqual({
      kind: "custom",
      urls: custom.urls,
      username: "workspace",
    });
    expect(summarize(null)).toEqual({ kind: "none" });
  });
});

describe("what the hosting window sends", () => {
  it("keeps the saved secret when the key or username is the same", () => {
    expect(resolveDraft({ kind: "cloudflare", keyId: " 4c1b5e7f9a " }, cloudflare)).toEqual(
      cloudflare,
    );
    expect(
      resolveDraft(
        { kind: "custom", urls: ["turn:relay.example.org:3478", " "], username: "workspace" },
        custom,
      ),
    ).toEqual({ ...custom, urls: ["turn:relay.example.org:3478"] });
  });
});

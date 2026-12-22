import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError } from "../src/index.js";
import { type LoginResult } from "../src/api.js";

/**
 * Two-step sign-in on the client (E11): signing in says it can answer a
 * second step, which then gives the session; setting it up, recovery codes,
 * turning it off, and an admin's reset.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let owner: Api;

/** RFC 6238's code for a key and a time step, made here apart from the server's own. */
function totp(secret: string, step: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0"));
  const key = Buffer.from(
    bits
      .join("")
      .match(/.{8}/g)!
      .map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const stepNow = () => Math.floor(Date.now() / 30_000);

/** A new account with two-step sign-in on; its key and recovery codes. */
async function withTwoStep(handle: string) {
  const made = await new Api(base).call(endpoints.register, {
    body: {
      handle,
      displayName: handle,
      password: "password123",
    },
  });
  const api = new Api(base, made.token);
  const { secret, uri } = await api.call(endpoints.startTwoStep, {
    body: { password: "password123" },
  });
  expect(uri).toContain(`secret=${secret}`);
  const { recoveryCodes } = await api.call(endpoints.enableTwoStep, {
    body: { code: totp(secret, stepNow()) },
  });
  return { api, id: made.user.id, secret, recoveryCodes };
}

function challengeOf(result: LoginResult): string {
  if (!("twoStep" in result)) throw new Error("signed in without a second step");
  return result.twoStep.challenge;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-client-two-step-"));
  server = await createWorkspaceServer({ dataDir, port: 0, mdns: false, rateLimits: false });
  base = `http://127.0.0.1:${server.port}`;
  const made = await new Api(base).call(endpoints.register, {
    body: {
      handle: "owner",
      displayName: "Owner",
      password: "password123",
    },
  });
  owner = new Api(base, made.token);
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("two-step sign-in on the client", () => {
  it("signs in with a code after the password, the second step giving the session", async () => {
    const { api, secret } = await withTwoStep("maya");
    expect(await api.call(endpoints.twoStep)).toEqual({ enabled: true, recoveryCodesLeft: 10 });

    const first = await new Api(base).login({ handle: "maya", password: "password123" });
    expect("token" in first).toBe(false);
    // The step after the one that turned it on, which has been used.
    const signed = await new Api(base).call(endpoints.signInSecondStep, {
      body: {
        challenge: challengeOf(first),
        code: totp(secret, stepNow() + 1),
      },
    });
    expect(signed.user.handle).toBe("maya");
    expect(signed.recoveryCodesLeft).toBe(10);
    expect((await new Api(base, signed.token).call(endpoints.me)).user.handle).toBe("maya");
  });

  it("takes a recovery code in place of one, makes new ones, and turns off, each with a second step", async () => {
    const { api, recoveryCodes } = await withTwoStep("sam");
    const signed = await new Api(base).call(endpoints.signInSecondStep, {
      body: {
        challenge: challengeOf(
          await new Api(base).login({ handle: "sam", password: "password123" }),
        ),
        recoveryCode: recoveryCodes[0]!,
      },
    });
    expect(signed.recoveryCodesLeft).toBe(9);

    const { recoveryCodes: fresh } = await api.call(endpoints.newRecoveryCodes, {
      body: { password: "password123", recoveryCode: recoveryCodes[1]! },
    });
    expect(fresh).toHaveLength(10);
    expect(await api.call(endpoints.twoStep)).toEqual({ enabled: true, recoveryCodesLeft: 10 });

    await expect(
      api.call(endpoints.disableTwoStep, { body: { password: "wrong-one" } }),
    ).rejects.toMatchObject({
      code: "invalid_credentials",
    });
    await api.call(endpoints.disableTwoStep, {
      body: { password: "password123", recoveryCode: fresh[0]! },
    });
    const plain = await new Api(base).login({ handle: "sam", password: "password123" });
    expect("token" in plain).toBe(true);
  });

  it("is reset by an admin, whose list says who has it", async () => {
    const { id } = await withTwoStep("lee");
    const listed = async () =>
      (await owner.call(endpoints.listAllUsers)).users.find((u) => u.id === id)!.twoStep;
    expect(await listed()).toBe(true);
    await owner.call(endpoints.resetTwoStep, { params: { id } });
    expect(await listed()).toBe(false);
    const error = await owner
      .call(endpoints.resetTwoStep, { params: { id } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "two_step_off" });
  });
});

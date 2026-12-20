import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AuditEntry, ServerInfo, SettingsPanel, User } from "@ownbase/protocol";
import { createWorkspaceServer, type ServerOptions, type WorkspaceServer } from "@ownbase/server";
import { enterprise } from "../src/enterprise.js";
import { LICENSE_PREFIX, type LicenseClaims } from "../src/license.js";
import { linkIn, startSmtpSink } from "../../packages/server/test/smtpSink.js";
import { verifyIdToken } from "../src/oidc.js";

/**
 * Single sign-on with OpenID Connect (P9), against a provider running in
 * this process: the whole way through a browser that keeps cookies and
 * follows no redirect by itself, so each step can be looked at or changed.
 */
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 28, 12);
const PUBLIC = "http://ownbase.test";
const CLAIM = "claim-code-for-tests";
const licenseKeys = generateKeyPairSync("ed25519");
let clock = NOW;

function license(over: Partial<LicenseClaims> = {}): string {
  const claims: LicenseClaims = {
    id: "lic-acme",
    licensee: "Acme Ltd",
    plan: "enterprise",
    members: 200,
    features: ["sso"],
    issuedAt: NOW - 30 * DAY,
    expiresAt: NOW + 300 * DAY,
    ...over,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign(null, Buffer.from(`${LICENSE_PREFIX}.${payload}`), licenseKeys.privateKey);
  return `${LICENSE_PREFIX}.${payload}.${signature.toString("base64url")}`;
}

const s256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

interface Person {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
}

/**
 * An OpenID provider, as small as the flow allows: discovery, an authorize
 * endpoint that signs in `person` at once, a token endpoint that checks the
 * client's secret and the PKCE verifier, and its key set.
 */
class TestProvider {
  issuer = "";
  clientId = "ownbase-client";
  clientSecret = "provider-secret";
  person: Person = {
    sub: "00u-maya",
    email: "maya@acme.com",
    email_verified: true,
    name: "Maya Lin",
    preferred_username: "maya@acme.com",
  };
  /** Changes the next ID tokens' claims. */
  tamper: ((claims: Record<string, unknown>) => Record<string, unknown>) | null = null;
  /** Signs with a key it does not publish, under the published key's id. */
  forge = false;
  tokenRequests = 0;
  private readonly key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private readonly stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private readonly codes = new Map<
    string,
    { challenge: string; nonce: string; redirectUri: string; person: Person }
  >();
  private server!: Server;

  async start() {
    this.server = createServer((req, res) => {
      const url = new URL(req.url!, this.issuer || "http://127.0.0.1");
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/.well-known/openid-configuration")
        return json(200, {
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          jwks_uri: `${this.issuer}/keys`,
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
        });
      if (url.pathname === "/keys")
        return json(200, {
          keys: [
            {
              ...this.key.publicKey.export({ format: "jwk" }),
              kid: "k1",
              alg: "RS256",
              use: "sig",
            },
          ],
        });
      if (url.pathname === "/authorize") {
        const q = url.searchParams;
        if (
          q.get("response_type") !== "code" ||
          q.get("client_id") !== this.clientId ||
          q.get("code_challenge_method") !== "S256" ||
          !q.get("scope")?.split(" ").includes("openid")
        )
          return json(400, { error: "invalid_request" });
        const code = randomBytes(16).toString("hex");
        this.codes.set(code, {
          challenge: q.get("code_challenge")!,
          nonce: q.get("nonce")!,
          redirectUri: q.get("redirect_uri")!,
          person: { ...this.person },
        });
        const back = new URL(q.get("redirect_uri")!);
        back.searchParams.set("code", code);
        back.searchParams.set("state", q.get("state")!);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (url.pathname === "/token" && req.method === "POST") {
        let text = "";
        req.on("data", (chunk) => (text += chunk));
        req.on("end", () => {
          this.tokenRequests++;
          const form = new URLSearchParams(text);
          const basic = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
          if (req.headers.authorization !== basic) return json(401, { error: "invalid_client" });
          const held = this.codes.get(form.get("code") ?? "");
          this.codes.delete(form.get("code") ?? "");
          if (
            !held ||
            held.redirectUri !== form.get("redirect_uri") ||
            s256(form.get("code_verifier") ?? "") !== held.challenge
          )
            return json(400, { error: "invalid_grant" });
          let claims: Record<string, unknown> = {
            iss: this.issuer,
            aud: this.clientId,
            iat: Math.floor(clock / 1000),
            exp: Math.floor(clock / 1000) + 300,
            nonce: held.nonce,
            ...held.person,
          };
          if (this.tamper) claims = this.tamper(claims);
          const signed = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
          const by: KeyObject = this.forge ? this.stranger.privateKey : this.key.privateKey;
          const signature = sign("sha256", Buffer.from(signed), by).toString("base64url");
          json(200, {
            access_token: "unused",
            token_type: "Bearer",
            id_token: `${signed}.${signature}`,
          });
        });
        return;
      }
      json(404, { error: "not_found" });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** A browser: it keeps the workspace's cookie and follows no redirect by itself. */
class Browser {
  private jar = new Map<string, string>();
  /** The cookies it holds for the workspace, as a request sends them. */
  get cookie(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  set cookie(header: string) {
    this.jar = new Map(
      header
        .split(";")
        .map((pair) => pair.trim())
        .filter(Boolean)
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
    );
  }
  private keep(response: Response) {
    for (const set of response.headers.getSetCookie()) {
      const pair = set.split(";")[0]!;
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(name.length + 1);
      if (value && !/max-age=0\b/i.test(set)) this.jar.set(name, value);
      else this.jar.delete(name);
    }
  }
  async get(url: string) {
    const response = await fetch(url, {
      redirect: "manual",
      headers: this.cookie ? { cookie: this.cookie } : {},
    });
    this.keep(response);
    return {
      status: response.status,
      location: response.headers.get("location"),
      text: await response.text(),
    };
  }
}

const provider = new TestProvider();
let server: WorkspaceServer | undefined;
let base: string;
// Set by the one test that runs as a host which refuses private addresses.
let refusePrivateAddresses = false;
type Account = { token: string; user: User };

beforeAll(() => provider.start());
afterAll(() => provider.stop());
afterEach(async () => {
  await server?.stop();
  server = undefined;
  provider.tamper = null;
  provider.forge = false;
  provider.person = {
    sub: "00u-maya",
    email: "maya@acme.com",
    email_verified: true,
    name: "Maya Lin",
    preferred_username: "maya@acme.com",
  };
  clock = NOW;
});

async function start(
  text: string | null = license(),
  publicUrl: string | null = PUBLIC,
  rateLimits: ServerOptions["rateLimits"] = false,
  more: Partial<ServerOptions> = {},
) {
  server = await createWorkspaceServer({
    ...more,
    refusePrivateAddresses,
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits,
    logger: false,
    claimCode: CLAIM,
    ...(publicUrl ? { publicUrl } : {}),
    extensions: [enterprise({ license: text, trusted: [licenseKeys.publicKey], now: () => clock })],
  });
  base = `http://127.0.0.1:${server.port}`;
}

async function call(path: string, token?: string, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}

async function people() {
  const register = async (handle: string, extra: object = {}): Promise<Account> =>
    (
      await call("/api/auth/register", undefined, {
        handle,
        displayName: handle,
        password: "password123",
        ...extra,
      })
    ).data;
  const owner = await register("owner", { claimCode: CLAIM });
  const member = await register("member");
  return { owner, member };
}

async function setUp(owner: Account, extra: object = {}) {
  const saved = await call(
    "/api/sso/settings",
    owner.token,
    {
      name: "Okta",
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      ...extra,
    },
    "PUT",
  );
  expect(saved).toEqual({ status: 200, data: { ok: true } });
}

/** The workspace's own address for one it gave under its public one. */
const here = (url: string) => {
  const at = new URL(url);
  expect(at.origin).toBe(PUBLIC);
  return base + at.pathname + at.search;
};

/**
 * Through the provider and back. `stop` leaves the browser at the callback,
 * not yet asked for, to change or replay it.
 */
async function throughProvider(browser: Browser, start: string) {
  const begun = await browser.get(base + start);
  expect(begun.status).toBe(302);
  expect(browser.cookie).toMatch(/^ownbase_sso=/);
  const atProvider = await browser.get(begun.location!);
  expect(atProvider.status).toBe(302);
  return here(atProvider.location!);
}

/** The sign-in button, the provider, and back: the code the app gets, and its secret. */
async function signInWithSso(browser = new Browser(), client: "web" | "desktop" = "web") {
  const verifier = randomBytes(32).toString("base64url");
  const callback = await throughProvider(
    browser,
    `/api/sso/start?client=${client}&challenge=${s256(verifier)}`,
  );
  const back = await browser.get(callback);
  return { back, verifier, callback };
}

const codeIn = (location: string | null) => {
  const match = /^http:\/\/ownbase\.test\/#\/sso\/([A-Za-z0-9_-]{43})$/.exec(location ?? "");
  expect(match, `not a code: ${location}`).not.toBeNull();
  return match![1]!;
};

/**
 * The page a link opens first, which names the account: pressed, in the same
 * browser. Returns the start it goes on to.
 */
async function confirmed(browser: Browser, url: string, handle: string) {
  const asked = await browser.get(base + url);
  expect(asked.status).toBe(200);
  expect(asked.text).toContain(`to @${handle}?`);
  const href = /<a href="([^"]+)"/
    .exec(asked.text)![1]!
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  const at = new URL(href);
  expect(at.origin).toBe(PUBLIC);
  return at.pathname + at.search;
}

/** A signed-in person links the provider's account from Account settings. */
async function linkAccount(account: Account) {
  const asked = await call("/api/sso/connect", account.token);
  expect(asked.status).toBe(200);
  expect(asked.data.url).toMatch(/^\/api\/sso\/start\?link=/);
  const browser = new Browser();
  const start = await confirmed(browser, asked.data.url, account.user.handle);
  const back = await browser.get(await throughProvider(browser, start));
  return back;
}

describe("single sign-on through an OpenID provider", () => {
  it("links a signed-in person's account, then signs them in with a one-time code", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);

    const info = (await call("/api/server-info", undefined, undefined, "GET")).data as ServerInfo;
    expect(info.signIn).toEqual({
      methods: [
        {
          id: "sso",
          name: "Okta",
          start: "/api/sso/start",
          redeem: "/api/sso/redeem",
          connect: "/api/sso/connect",
        },
      ],
      passwords: "everyone",
    });

    expect((await call("/api/sso/connect", member.token, undefined, "GET")).data).toEqual({
      connected: false,
    });
    const linked = await linkAccount(member);
    expect(linked.status).toBe(200);
    expect(linked.text).toContain("@member signs in with Okta as maya@acme.com");
    expect((await call("/api/sso/connect", member.token, undefined, "GET")).data).toEqual({
      connected: true,
      as: "maya@acme.com",
    });

    const { back, verifier } = await signInWithSso();
    expect(back.status).toBe(302);
    const code = codeIn(back.location);
    // Only with the secret of the client that began.
    expect(
      (await call("/api/sso/redeem", undefined, { code, verifier: "x".repeat(43) })).data,
    ).toMatchObject({ error: "sso_code_invalid" });
    const { back: again, verifier: second } = await signInWithSso();
    const signedIn = await call("/api/sso/redeem", undefined, {
      code: codeIn(again.location),
      verifier: second,
    });
    expect(signedIn.status).toBe(200);
    expect(signedIn.data.user).toMatchObject({ id: member.user.id, handle: "member" });
    const me = await call("/api/me", signedIn.data.token, undefined, "GET");
    expect(me.data.user?.id ?? me.data.id).toBe(member.user.id);
    // Each code once.
    expect(
      (await call("/api/sso/redeem", undefined, { code: codeIn(again.location), verifier: second }))
        .status,
    ).toBe(401);
    expect(verifier).not.toBe(second);
  });

  it("links only after the page that names the account is pressed, in the browser that opened it", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    // @member asks to link, then sends the link to someone signed in to the provider.
    const asked = await call("/api/sso/connect", member.token);
    const theirs = new Browser();

    // Sent straight on to the confirmation, it goes nowhere.
    const skipped = await theirs.get(`${base}${asked.data.url}&confirm=1`);
    expect(skipped.status).toBe(400);
    expect(skipped.text).toContain("confirmed on the page that names your account");
    expect(skipped.location).toBeNull();

    // Opened, it says whose account it is, and goes to the provider only from there.
    const shown = await theirs.get(base + asked.data.url);
    expect(shown.status).toBe(200);
    expect(shown.text).toContain("Link Okta to @member?");
    expect(shown.location).toBeNull();
    const elsewhere = new Browser();
    expect((await elsewhere.get(`${base}${asked.data.url}&confirm=1`)).status).toBe(400);

    // Pressed in the browser that opened it, linking goes ahead as before.
    const browser = new Browser();
    const back = await browser.get(
      await throughProvider(browser, await confirmed(browser, asked.data.url, "member")),
    );
    expect(back.status).toBe(200);
    expect(back.text).toContain("@member signs in with Okta");
    // The cookie that tied the press to the page is gone once used.
    expect(browser.cookie).not.toContain("ownbase_sso_link=");
  });

  it("sends the desktop app its code through an ownbase:// link", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    const { back, verifier } = await signInWithSso(new Browser(), "desktop");
    expect(back.status).toBe(200);
    const link = /ownbase:\/\/sso\?host=http:\/\/ownbase\.test&#38;code=([A-Za-z0-9_-]{43})/.exec(
      back.text,
    );
    expect(link).not.toBeNull();
    expect(back.text).toContain('http-equiv="refresh"');
    const signedIn = await call("/api/sso/redeem", undefined, { code: link![1], verifier });
    expect(signedIn.data.user.id).toBe(member.user.id);
  });

  it("refuses an ID token for another application", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    provider.tamper = (claims) => ({ ...claims, aud: "someone-else" });
    const { back } = await signInWithSso();
    expect(back.status).toBe(502);
    expect(back.text).toContain("it is for another application");
    expect(back.location).toBeNull();
  });

  it("refuses an expired ID token, and one from the future", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    provider.tamper = (claims) => ({ ...claims, exp: Math.floor(clock / 1000) - 120 });
    expect((await signInWithSso()).back.text).toContain("it has expired");
    provider.tamper = (claims) => ({ ...claims, iat: Math.floor(clock / 1000) + 600 });
    expect((await signInWithSso()).back.text).toContain("issued in the future");
    provider.tamper = (claims) => ({ ...claims, iss: "https://evil.example" });
    expect((await signInWithSso()).back.text).toContain("issued by https://evil.example");
    provider.tamper = (claims) => ({ ...claims, nonce: "another" });
    expect((await signInWithSso()).back.text).toContain("not made for this sign-in");
  });

  it("refuses a token signed with a key the provider does not publish", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    provider.forge = true;
    const { back } = await signInWithSso();
    expect(back.status).toBe(502);
    expect(back.text).toContain("its signature does not match");
  });

  it("refuses a state used already, and a way back to another browser", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    const browser = new Browser();
    const verifier = randomBytes(32).toString("base64url");
    const callback = await throughProvider(
      browser,
      `/api/sso/start?client=web&challenge=${s256(verifier)}`,
    );
    const cookie = browser.cookie;
    expect((await browser.get(callback)).status).toBe(302);
    browser.cookie = cookie;
    const replayed = await browser.get(callback);
    expect(replayed.status).toBe(400);
    expect(replayed.text).toContain("used already");

    // Someone sends their way back to another person's browser.
    const theirs = new Browser();
    const sent = await throughProvider(
      theirs,
      `/api/sso/start?client=web&challenge=${s256(verifier)}`,
    );
    const victim = new Browser();
    const landed = await victim.get(sent);
    expect(landed.status).toBe(400);
    expect(landed.text).toContain("started in another browser");
  });

  it("makes accounts for new people with a verified address at the domains given", async () => {
    await start();
    const { owner } = await people();
    await setUp(owner, { newAccounts: true, domains: "acme.com" });

    provider.person = { sub: "00u-sam", email: "sam@acme.com", email_verified: false };
    let { back } = await signInWithSso();
    expect(back.status).toBe(403);
    expect(back.text).toContain("Okta has not verified sam@acme.com");

    provider.person = { sub: "00u-sam", email: "sam@elsewhere.org", email_verified: true };
    ({ back } = await signInWithSso());
    expect(back.text).toContain("New accounts here are for @acme.com addresses");

    provider.person = {
      sub: "00u-sam",
      email: "sam@acme.com",
      email_verified: true,
      name: "Sam Rivera",
      preferred_username: "Sam.Rivera@acme.com",
    };
    const made = await signInWithSso();
    const signedIn = await call("/api/sso/redeem", undefined, {
      code: codeIn(made.back.location),
      verifier: made.verifier,
    });
    expect(signedIn.data.user).toMatchObject({
      handle: "sam.rivera",
      displayName: "Sam Rivera",
      role: "member",
    });
    // The same person next time is the same account.
    const next = await signInWithSso();
    const twice = await call("/api/sso/redeem", undefined, {
      code: codeIn(next.back.location),
      verifier: next.verifier,
    });
    expect(twice.data.user.id).toBe(signedIn.data.user.id);
  });

  it("links someone provisioning added at their first sign-in, by an address the provider verified (P10)", async () => {
    await start(license({ features: ["sso", "scim"] }));
    const { owner } = await people();
    await setUp(owner);
    const scimToken = (await call("/api/scim/token", owner.token)).data.reveal.value as string;
    const provision = async (body: object) => {
      const response = await fetch(`${base}/scim/v2/Users`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${scimToken}`,
          "content-type": "application/scim+json",
        },
        body: JSON.stringify(body),
      });
      return (await response.json()) as { id: string };
    };
    const maya = await provision({
      userName: "00u-maya-okta",
      displayName: "Maya Lin",
      emails: [{ type: "work", value: "Maya@Acme.com", primary: true }],
    });

    // Not verified by the provider: no link, and no account made.
    provider.person = { sub: "00u-maya", email: "maya@acme.com", email_verified: false };
    expect((await signInWithSso()).back.status).toBe(403);

    provider.person = { sub: "00u-maya", email: "maya@acme.com", email_verified: true };
    const first = await signInWithSso();
    const signedIn = await call("/api/sso/redeem", undefined, {
      code: codeIn(first.back.location),
      verifier: first.verifier,
    });
    expect(signedIn.data.user).toMatchObject({ id: maya.id, displayName: "Maya Lin" });

    // Linked once: another of the provider's accounts with that address is not her.
    provider.person = { sub: "00u-other", email: "maya@acme.com", email_verified: true };
    expect((await signInWithSso()).back.text).toContain("No account in this workspace is linked");
  });

  it("with single sign-on required, keeps passwords for the owner alone", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    await call("/api/sso/settings", owner.token, { required: true }, "PUT");

    const info = (await call("/api/server-info", undefined, undefined, "GET")).data as ServerInfo;
    expect(info.signIn?.passwords).toBe("owner_only");
    const login = (handle: string) =>
      call("/api/auth/login", undefined, { handle, password: "password123" });
    expect(await login("member")).toMatchObject({ status: 403, data: { error: "sso_required" } });
    expect((await login("owner")).status).toBe(200);
    // A wrong password says only that, as it would anywhere.
    expect(
      (await call("/api/auth/login", undefined, { handle: "member", password: "wrong-password" }))
        .data.error,
    ).toBe("invalid_credentials");
    const joining = await call("/api/auth/register", undefined, {
      handle: "newcomer",
      displayName: "Newcomer",
      password: "password123",
    });
    expect(joining).toMatchObject({ status: 403, data: { error: "sso_required" } });
    // Unlinking would leave them no way in.
    expect((await call("/api/sso/connect", member.token, undefined, "DELETE")).data.error).toBe(
      "sso_required",
    );
    // Single sign-on still signs them in.
    const { back, verifier } = await signInWithSso();
    expect(
      (await call("/api/sso/redeem", undefined, { code: codeIn(back.location), verifier })).status,
    ).toBe(200);
  });

  it("lets an admin who may not use a password show who they are by signing in again", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    await linkAccount(member);
    await call(`/api/admin/users/${member.user.id}`, owner.token, { role: "admin" }, "PATCH");
    await call("/api/sso/settings", owner.token, { required: true }, "PUT");
    const rename = (token: string) =>
      call("/api/admin/workspace/name", token, { name: "Acme" }, "PUT");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      expect((await rename(member.token)).data.error).toBe("confirm_required");
      expect(
        (await call("/api/auth/confirm", member.token, { password: "password123" })).data.error,
      ).toBe("sso_required");
      const { back, verifier } = await signInWithSso();
      const again = await call("/api/sso/redeem", undefined, {
        code: codeIn(back.location),
        verifier,
      });
      expect((await rename(again.data.token)).status).toBe(200);
      // The owner's own settings here ask as well.
      expect(
        (await call("/api/sso/settings", owner.token, { required: false }, "PUT")).data.error,
      ).toBe("confirm_required");
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes no old password for a new email address from someone it signs in, only a fresh sign-in", async () => {
    const sink = await startSmtpSink();
    try {
      await start(license(), PUBLIC, false, {
        mail: { smtpUrl: `smtp://127.0.0.1:${sink.port}`, from: "chat@acme.test" },
      });
      const { owner, member } = await people();
      await setUp(owner);
      await linkAccount(member);
      await call("/api/sso/settings", owner.token, { required: true }, "PUT");
      const setAddress = (token: string, body: object = {}) =>
        call("/api/me/email", token, { email: "maya@acme.test", ...body });
      // The address gets the codes that let an account be linked: a stolen
      // session that knows the old password must not move it.
      expect((await setAddress(member.token, { password: "password123" })).data.error).toBe(
        "sso_required",
      );
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
      try {
        expect((await setAddress(member.token)).data.error).toBe("confirm_required");
        const { back, verifier } = await signInWithSso();
        const again = await call("/api/sso/redeem", undefined, {
          code: codeIn(back.location),
          verifier,
        });
        expect(await setAddress(again.data.token)).toEqual({ status: 200, data: { ok: true } });
      } finally {
        vi.useRealTimers();
      }
      expect((await sink.mail(0)).to).toEqual(["maya@acme.test"]);
    } finally {
      await sink.stop();
    }
  });

  it("asks an owner or admin to show it is them before linking or unlinking, but not a member", async () => {
    await start();
    const { owner, member } = await people();
    await setUp(owner);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      // A link outlasts the session, so a session taken from the owner cannot add one.
      expect((await call("/api/sso/connect", owner.token)).data.error).toBe("confirm_required");
      const proved = await call("/api/auth/confirm", owner.token, { password: "password123" });
      expect(proved.status).toBe(200);
      await linkAccount(owner);
      expect((await call("/api/sso/connect", member.token)).status).toBe(200);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      expect((await call("/api/sso/connect", owner.token, undefined, "DELETE")).data.error).toBe(
        "confirm_required",
      );
      expect((await call("/api/sso/connect", member.token, undefined, "DELETE")).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks an admin who may not use a password and is linked to nothing for a code mailed to them", async () => {
    const sink = await startSmtpSink();
    try {
      await start(license(), PUBLIC, false, {
        mail: { smtpUrl: `smtp://127.0.0.1:${sink.port}`, from: "chat@acme.test" },
      });
      const { owner, member } = await people();
      await setUp(owner);
      await call(`/api/admin/users/${member.user.id}`, owner.token, { role: "admin" }, "PATCH");
      const require = (on: boolean) =>
        call("/api/sso/settings", owner.token, { required: on }, "PUT");
      await require(true);
      // No address to mail: refused, never let through.
      expect((await call("/api/sso/connect", member.token)).data.error).toBe("no_email_address");

      await require(false);
      await call("/api/me/email", member.token, {
        email: "mem@acme.test",
        password: "password123",
      });
      const confirmLink = linkIn(await sink.mail(0), PUBLIC);
      await call("/api/auth/email/confirm", undefined, {
        token: confirmLink.slice(confirmLink.lastIndexOf("/") + 1),
      });
      await require(true);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
      try {
        // A stolen session cannot sign in again, so this is the proof asked for.
        const asked = await call("/api/sso/connect", member.token);
        expect(asked.data).toEqual({ emailed: "m•••@acme.test", attempt: expect.any(String) });
        const code = /Your code is (\d{6})\./.exec((await sink.mail(1)).text)![1]!;
        const { attempt } = asked.data;
        const wrong = code === "000000" ? "111111" : "000000";
        expect(
          (await call("/api/sso/connect", member.token, { attempt, code: wrong })).data.error,
        ).toBe("email_code_wrong");
        const linking = await call("/api/sso/connect", member.token, { attempt, code });
        expect(linking.data.url).toMatch(/^\/api\/sso\/start\?link=/);
        const browser = new Browser();
        const begun = await confirmed(browser, linking.data.url, member.user.handle);
        expect((await browser.get(await throughProvider(browser, begun))).status).toBe(200);
        expect(
          (await call("/api/sso/connect", member.token, undefined, "GET")).data.connected,
        ).toBe(true);
        // Linked, they can sign in again, so linking anew asks for that instead.
        expect((await call("/api/sso/connect", member.token)).data.error).toBe("confirm_required");
      } finally {
        vi.useRealTimers();
      }
    } finally {
      await sink.stop();
    }
  });

  it("after the license ends, still signs linked people in, and gives passwords back", async () => {
    await start(license({ expiresAt: NOW + 5 * DAY }));
    const { owner, member } = await people();
    await setUp(owner, { required: true });
    await linkAccount(member);
    clock = NOW + 30 * DAY; // past the end and its 14 days of grace

    const info = (await call("/api/server-info", undefined, undefined, "GET")).data as ServerInfo;
    expect(info.signIn?.passwords).toBe("everyone");
    expect(
      (await call("/api/auth/login", undefined, { handle: "member", password: "password123" }))
        .status,
    ).toBe(200);
    const { back, verifier } = await signInWithSso();
    expect(
      (await call("/api/sso/redeem", undefined, { code: codeIn(back.location), verifier })).status,
    ).toBe(200);
    expect((await call("/api/sso/connect", member.token)).data.error).toBe("license_required");
    expect(
      (await call("/api/sso/settings", owner.token, { name: "Okta 2" }, "PUT")).data.error,
    ).toBe("license_required");
    // Set up already, it stays in the owner's settings, saying why it cannot change.
    const [panel] = (await call("/api/admin/extension-settings", owner.token, undefined, "GET"))
      .data.panels as SettingsPanel[];
    expect(panel!.problem).toContain("needs an Enterprise license with SSO");
    // Turning it off needs no license.
    expect((await call("/api/sso/settings", owner.token, { issuer: "" }, "PUT")).status).toBe(200);
    expect(
      (await call("/api/admin/extension-settings", owner.token, undefined, "GET")).data.panels,
    ).toEqual([]);
    expect(
      ((await call("/api/server-info", undefined, undefined, "GET")).data as ServerInfo).signIn,
    ).toBeUndefined();
  });

  it("calls no provider on this machine or network when the host refuses private addresses", async () => {
    refusePrivateAddresses = true;
    try {
      await start();
    } finally {
      refusePrivateAddresses = false;
    }
    const { owner } = await people();
    const refused = await call(
      "/api/sso/settings",
      owner.token,
      { issuer: provider.issuer, clientId: provider.clientId, clientSecret: "fake-secret" },
      "PUT",
    );
    expect(refused).toMatchObject({ status: 400, data: { error: "sso_discovery_failed" } });
    expect(refused.data.message).toContain("this server does not call private addresses");
    expect(refused.data.message).not.toContain("allow-private-hooks");
  });

  it("shows the owner its panel, never the secret, and checks the issuer before saving", async () => {
    await start();
    const { owner, member } = await people();
    expect(
      (await call("/api/admin/extension-settings", member.token, undefined, "GET")).status,
    ).toBe(403);
    const refused = await call(
      "/api/sso/settings",
      owner.token,
      { issuer: `${provider.issuer}/nowhere`, clientId: "a", clientSecret: "b" },
      "PUT",
    );
    expect(refused).toMatchObject({ status: 400, data: { error: "sso_discovery_failed" } });
    expect(refused.data.message).toContain("answered 404");
    expect(
      (await call("/api/sso/settings", member.token, { issuer: provider.issuer }, "PUT")).status,
    ).toBe(403);
    await setUp(owner);
    const { panels } = (await call("/api/admin/extension-settings", owner.token, undefined, "GET"))
      .data as { panels: SettingsPanel[] };
    // Beside SAML's, which the same license feature offers.
    expect(panels.map((p) => p.id)).toEqual(["sso", "saml"]);
    const [panel] = panels;
    expect(panel!.description).toContain(`${PUBLIC}/api/sso/callback`);
    expect(panel!.problem).toBeUndefined();
    expect(panel!.status).toBe("0 of 2 people can sign in with Okta.");
    expect(panel!.fields.find((f) => f.key === "clientSecret")).toMatchObject({
      value: "",
      isSet: true,
    });
    expect(JSON.stringify(panels)).not.toContain(provider.clientSecret);
    // A secret left empty is kept.
    await call("/api/sso/settings", owner.token, { clientSecret: "", name: "Acme" }, "PUT");
    await linkAccount(member);
    expect((await signInWithSso()).back.status).toBe(302);
  });

  it("puts turning it on, changes and turning it off in the audit log, never the secret", async () => {
    await start();
    const { owner } = await people();
    const saving = (body: object) => call("/api/sso/settings", owner.token, body, "PUT");
    const said = async () =>
      (
        (await call("/api/admin/audit", owner.token, undefined, "GET")).data.entries as AuditEntry[]
      ).map((e) => [e.action, e.actorId, e.details.did, e.details.method]);
    const by = (did: string) => ["extension.action", owner.user.id, did, "sso"];

    await setUp(owner, { required: true });
    expect(await said()).toEqual([
      by("turned on single sign-on, and required it for everyone but the owner"),
    ]);
    // Saved again as it is, with the secret left empty as the panel sends it: no entry.
    await saving({ name: "Okta", issuer: provider.issuer, clientId: provider.clientId });
    await saving({ clientSecret: "" });
    expect(await said()).toHaveLength(1);

    await saving({ clientSecret: "another-provider-secret", required: false });
    await saving({ issuer: "" });
    expect(await said()).toEqual([
      by("turned off single sign-on"),
      by("changed the client secret in the settings for single sign-on, and stopped requiring it"),
      by("turned on single sign-on, and required it for everyone but the owner"),
    ]);
    const recorded = JSON.stringify(
      (await call("/api/admin/audit?limit=200", owner.token, undefined, "GET")).data.entries,
    );
    expect(recorded).not.toContain(provider.clientSecret);
    expect(recorded).not.toContain("another-provider-secret");
  });

  it("refuses an address that starts too many sign-ins, before it can push out anyone else's", async () => {
    // Each start and each way back spends one of the address's sign-ons.
    await start(license(), PUBLIC, { ssoByAddress: { burst: 4, perMinute: 1 } });
    const { owner } = await people();
    await setUp(owner);

    const statuses: number[] = [];
    let refused: Response | undefined;
    for (let i = 0; i < 8 && !refused; i++) {
      const res = await fetch(
        `${base}/api/sso/start?client=web&challenge=${s256(randomBytes(32).toString("base64url"))}`,
        { redirect: "manual" },
      );
      statuses.push(res.status);
      if (res.status === 429) refused = res;
    }
    expect(statuses[0]).toBe(302);
    expect(refused, `never refused: ${statuses.join(", ")}`).toBeDefined();
    expect(Number(refused!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused!.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await refused!.text()).toContain("Too many sign-ins");

    // The way back is rationed too, so it cannot be used to guess a state.
    const back = await fetch(`${base}/api/sso/callback?state=guess&code=guess`, {
      redirect: "manual",
    });
    expect(back.status).toBe(429);
  });

  it("is not offered without SSO in the license, and says when the public address is missing", async () => {
    // The free edition, and a license without the feature: no panel at all.
    await start(null);
    let { owner } = await people();
    const free = await call("/api/admin/extension-settings", owner.token, undefined, "GET");
    expect(free.data.panels).toEqual([]);
    await server!.stop();

    await start(license({ features: [] }));
    ({ owner } = await people());
    expect(
      (await call("/api/admin/extension-settings", owner.token, undefined, "GET")).data.panels,
    ).toEqual([]);
    expect(
      (
        await call(
          "/api/sso/settings",
          owner.token,
          { issuer: provider.issuer, clientId: "a", clientSecret: "b" },
          "PUT",
        )
      ).data.error,
    ).toBe("license_required");
    await server!.stop();

    await start(license(), null);
    ({ owner } = await people());
    const [panel] = (await call("/api/admin/extension-settings", owner.token, undefined, "GET"))
      .data.panels as SettingsPanel[];
    expect(panel!.problem).toContain("--public-url");
  });
});

describe("the ID token's own checks", () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const expected = {
    issuer: "https://id.example",
    clientId: "ownbase-client",
    nonce: "n-1",
    now: NOW,
    key: async () => keys.publicKey,
  };
  const claims = {
    iss: expected.issuer,
    aud: expected.clientId,
    sub: "maya",
    nonce: expected.nonce,
    iat: NOW / 1000,
    exp: NOW / 1000 + 300,
  };
  const token = (alg: string, body: object) => {
    const signed = `${b64({ alg, kid: "k1" })}.${b64(body)}`;
    const signature =
      alg === "RS256"
        ? sign("sha256", Buffer.from(signed), keys.privateKey)
        : alg === "HS256"
          ? // The old trick: the provider's public key used as a shared secret.
            createHmac("sha256", keys.publicKey.export({ type: "spki", format: "pem" }))
              .update(signed)
              .digest()
          : Buffer.alloc(0);
    return `${signed}.${signature.toString("base64url")}`;
  };

  it("refuses a token for several apps that is not for this one, and one signed with none or HS256", async () => {
    const cases: [string, string, RegExp][] = [
      [
        "for this app and another, given to the other",
        token("RS256", { ...claims, aud: [expected.clientId, "other-app"], azp: "other-app" }),
        /for another application/,
      ],
      ["signed with none", token("none", claims), /signed with none, which is not accepted/],
      ["signed with HS256", token("HS256", claims), /signed with HS256, which is not accepted/],
    ];
    for (const [what, idToken, why] of cases) {
      await expect(verifyIdToken(idToken, expected), what).rejects.toThrow(why);
    }
    // The same token, given to this app, passes: the refusals above are for what they say.
    await expect(
      verifyIdToken(
        token("RS256", {
          ...claims,
          aud: [expected.clientId, "other-app"],
          azp: expected.clientId,
        }),
        expected,
      ),
    ).resolves.toMatchObject({ sub: "maya" });
  });
});

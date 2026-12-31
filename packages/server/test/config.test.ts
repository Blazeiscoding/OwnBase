import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigError,
  describeStartupError,
  olderNodeWarning,
  parseClaimCode,
  parseLogLevel,
  parseMailSettings,
  parsePort,
  parsePublicUrl,
  parsePushContact,
  parseTrustedProxies,
  parseWholeNumber,
} from "../src/config.js";
import { parseArgs } from "node:util";
import { parseArgsOptions } from "../src/cli/flags.js";
import { parseStartOptions } from "../src/cli/startOptions.js";
import { createWorkspaceServer } from "../src/server.js";

const start = (args: string[], env: Record<string, string> = {}) =>
  parseStartOptions(
    parseArgs({ args, options: parseArgsOptions(), allowPositionals: true }).values,
    {
      env: (name) => env[name],
      readFile: () => "",
      exists: () => false,
      script: "/opt/ownbase/ownbase-server.js",
    },
  );

describe("a port", () => {
  it("is refused with the flag and the value named, rather than as a stack trace", () => {
    for (const bad of ["abc", "70000", "-1", "1.5", "", "80abc", "0x50"]) {
      expect(() => parsePort(bad), bad).toThrow(ConfigError);
    }
    expect(() => parsePort("abc")).toThrow('--port needs a port number from 0 to 65535, not "abc"');
  });

  it("is 8543 unless --port or OWNBASE_PORT, which the image's health check reads, says otherwise", () => {
    expect(start([]).port).toBe(8543);
    expect(start([], { PORT: "9000" }).port).toBe(9000);
    expect(start([], { PORT: " " }).port).toBe(8543);
    expect(start(["--port", "9100"], { PORT: "9000" }).port).toBe(9100);
    expect(() => start([], { PORT: "nine" })).toThrow(/^--port needs a port number/);
  });
});

describe("the public address", () => {
  it("refuses what is not an address, instead of handing it to every app", () => {
    expect(() => parsePublicUrl("not-a-url")).toThrow(/needs a full address/);
    expect(() => parsePublicUrl("chat.example.com")).toThrow(/needs a full address/);
    expect(() => parsePublicUrl("ftp://chat.example.com")).toThrow(/http:\/\/ or https:\/\//);
  });

  it("refuses a password, which would be shown to every app", () => {
    expect(() => parsePublicUrl("https://admin:hunter2@chat.example.com")).toThrow(
      /username or password/,
    );
    // And does not repeat it in the refusal.
    expect(() => parsePublicUrl("https://admin:hunter2@chat.example.com")).not.toThrow(/hunter2/);
  });
});

describe("the SMTP account email goes through (G10)", () => {
  const secret = "password" + "123";
  const url = `smtps://chat%40example.test:${secret}@smtp.example.test:465`;

  it("is off with neither setting, and needs both once either is given", () => {
    expect(parseMailSettings({ smtpUrl: undefined, from: undefined })).toBeUndefined();
    expect(parseMailSettings({ smtpUrl: " ", from: "" })).toBeUndefined();
    expect(() => parseMailSettings({ smtpUrl: url, from: undefined })).toThrow(/needs --mail-from/);
    expect(() => parseMailSettings({ smtpUrl: undefined, from: "chat@example.test" })).toThrow(
      /--smtp-url/,
    );
    expect(parseMailSettings({ smtpUrl: url, from: "Team chat <chat@example.test>" })).toEqual({
      smtpUrl: url,
      from: "Team chat <chat@example.test>",
    });
  });

  it("is an smtp:// or smtps:// address, and no refusal quotes its password", () => {
    for (const smtpUrl of [
      `https://user:${secret}@smtp.example.test`,
      `smtp://user:${secret}@`,
      `not a url ${secret}`,
    ]) {
      let message = "";
      try {
        parseMailSettings({ smtpUrl, from: "chat@example.test" });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toMatch(/--smtp-url/);
      expect(message).not.toContain(secret);
    }
  });

  it("comes from an address, without a line break that would start another header", () => {
    for (const from of ["chat", "chat@example", "chat@example.test\r\nBcc: x@example.test"])
      expect(() => parseMailSettings({ smtpUrl: url, from })).toThrow(/--mail-from/);
  });
});

describe("a count of whole units", () => {
  it("refuses a fraction rather than rounding it behind the host's back", () => {
    // 1.5 used to be announced as 1.5 days and applied as 2.
    expect(() => parseWholeNumber("1.5", "--retention-days", 0)).toThrow(
      '--retention-days needs a whole number of 0 or more, not "1.5"',
    );
    for (const bad of ["-1", "abc", "", "1e3", "99999999999999999999"]) {
      expect(() => parseWholeNumber(bad, "--retention-days", 0), bad).toThrow(ConfigError);
    }
  });
});

describe("a push contact", () => {
  it("is a mailto: address with an @, or an https: address, without spaces", () => {
    for (const good of ["mailto:ops@example.test", "mailto:a@b", "https://example.test/contact"])
      expect(parsePushContact(good), good).toBe(good);
    for (const bad of [
      "mailto:@example.test",
      "mailto:ops@",
      "mailto:ops",
      "mailto:ops @example.test",
      "https://",
      "http://example.test",
      "ops@example.test",
      "",
    ])
      expect(() => parsePushContact(bad), bad).toThrow(ConfigError);
  });

  it("is checked at once however long it is", () => {
    const started = performance.now();
    expect(() => parsePushContact(`mailto:${"!@".repeat(50_000)} `)).toThrow(ConfigError);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("a claim code from the host", () => {
  it("takes a long, plain code, trimmed, and nothing when none is set", () => {
    expect(parseClaimCode(undefined)).toBeUndefined();
    expect(parseClaimCode(" abcdefghijklmnop_-0123 ")).toBe("abcdefghijklmnop_-0123");
    expect(parseClaimCode("a".repeat(64))).toBe("a".repeat(64));
  });
});

describe("the log level", () => {
  it("takes the flag or OWNBASE_LOG_LEVEL, and is info's default when neither is set", () => {
    expect(start([])).not.toHaveProperty("logLevel");
    expect(start(["--log-level", "warn"]).logLevel).toBe("warn");
    expect(start([], { LOG_LEVEL: "DEBUG" }).logLevel).toBe("debug");
    expect(start(["--log-level", "error"], { LOG_LEVEL: "debug" }).logLevel).toBe("error");
    // An empty variable, as a compose file's ${OWNBASE_LOG_LEVEL:-} sets it, is unset.
    expect(start([], { LOG_LEVEL: "" })).not.toHaveProperty("logLevel");
  });

  it("stops the server at a level it does not know, naming the ones it does", () => {
    expect(() => parseLogLevel("verbose")).toThrow(
      "--log-level must be one of error, warn, info, debug",
    );
    expect(() => start([], { LOG_LEVEL: "trace" })).toThrow(ConfigError);
  });
});

describe("the proxies whose forwarded address is believed", () => {
  it("stops the server at a list it cannot read, naming the flag and the entry", () => {
    expect(() => parseTrustedProxies("172.16.0.0/40")).toThrow(ConfigError);
    expect(() => start(["--trusted-proxies", "10.0.0.0/8,docker"])).toThrow(
      /^--trusted-proxies has "docker", which is not an address/,
    );
    expect(() => start([], { TRUSTED_PROXIES: "10.0.0.0/99" })).toThrow(ConfigError);
    expect(() => start(["--trusted-proxies", "0.0.0.0/0"])).toThrow(
      /^--trusted-proxies has "0.0.0.0\/0", which would let any caller name any address/,
    );
    expect(() => start([], { TRUSTED_PROXIES: "::ffff:10.0.0.0/8" })).toThrow(
      /^--trusted-proxies has "::ffff:10.0.0.0\/8", which holds every IPv4 address/,
    );
  });

  it("takes the flag or OWNBASE_TRUSTED_PROXIES, and leaves --trust-proxy as it was", () => {
    expect(start(["--trusted-proxies", "private"]).trustedProxies).toBe("private");
    expect(start([], { TRUSTED_PROXIES: "172.16.0.0/12" }).trustedProxies).toBe("172.16.0.0/12");
    // An empty variable, as a compose file's ${OWNBASE_TRUSTED_PROXIES:-} sets it, is unset.
    expect(start([], { TRUSTED_PROXIES: " " })).not.toHaveProperty("trustedProxies");
    const old = start(["--trust-proxy"]);
    expect(old.trustProxy).toBe(true);
    expect(old).not.toHaveProperty("trustedProxies");
    expect(start([]).trustProxy).toBe(false);
  });
});

describe("an older Node", () => {
  it("is warned about below Node 24, naming the version, and not from 24 on", () => {
    expect(olderNodeWarning("22.24.0")).toBe(
      "OwnBase needs Node 24 or later, and this is Node 22.24.0. It is not tested on this version: install Node 24.",
    );
    expect(olderNodeWarning("v20.1.0")).toMatch(/this is Node 20\.1\.0\./);
    for (const fine of ["24.0.0", "24.24.0", "25.1.0", "100.0.0", "not a version"])
      expect(olderNodeWarning(fine), fine).toBeUndefined();
  });
});

describe("explaining a server that would not start", () => {
  const failure = (code: string) => Object.assign(new Error(`raw ${code}`), { code });

  it("names the port that is taken", () => {
    expect(describeStartupError(failure("EADDRINUSE"), { port: 8543 })).toMatch(
      /^Port 8543 is already in use/,
    );
  });

  it("names the folder it cannot write and the account it runs as, not a port", () => {
    const sqlite = Object.assign(new Error("unable to open database file"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 14,
    });
    const mkdir = Object.assign(failure("EACCES"), { syscall: "mkdir", path: "/data/files" });
    for (const err of [sqlite, mkdir]) {
      const said = describeStartupError(err, { port: 8543, dataDir: "/data" });
      expect(said).toMatch(/^Cannot write to \/data[,.]/);
      if (process.getuid)
        expect(said).toContain(`uid ${process.getuid()}, gid ${process.getgid!()}`);
      expect(said).not.toMatch(/port/i);
    }
    // A backup folder elsewhere is named for itself.
    const backups = Object.assign(failure("EACCES"), { syscall: "mkdir", path: "/backups/x" });
    expect(describeStartupError(backups, { dataDir: "/data" })).toMatch(
      /^Cannot write to \/backups\/x/,
    );
    // A port the account may not listen on is still a port.
    const listen = Object.assign(failure("EACCES"), { syscall: "listen" });
    expect(describeStartupError(listen, { port: 80, dataDir: "/data" })).toMatch(/port 80/);
  });

  // Root writes anywhere, and Windows keeps no such modes.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "says so when the workspace folder cannot be written",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "ownbase-unwritable-"));
      chmodSync(dir, 0o500);
      try {
        const err = await createWorkspaceServer({
          dataDir: dir,
          port: 0,
          mdns: false,
          logger: false,
        })
          .then(async (server) => {
            await server.stop();
            return null;
          })
          .catch((caught: unknown) => caught);
        expect(describeStartupError(err, { port: 8543, dataDir: dir })).toMatch(
          new RegExp(`^Cannot write to ${dir}, running as uid ${process.getuid!()}`),
        );
      } finally {
        chmodSync(dir, 0o700);
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("the server checks too, for callers other than the CLI", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("refuses a bad address or port before it creates anything", async () => {
    dir = mkdtempSync(join(tmpdir(), "ownbase-config-"));
    await expect(
      createWorkspaceServer({ dataDir: dir, port: 0, mdns: false, publicUrl: "not-a-url" }),
    ).rejects.toThrow(ConfigError);
    await expect(
      createWorkspaceServer({ dataDir: dir, port: 70000, mdns: false, logger: false }),
    ).rejects.toThrow(ConfigError);
    await expect(
      createWorkspaceServer({ dataDir: dir, port: 0, mdns: false, trustedProxies: "10.0.0.0/8/8" }),
    ).rejects.toThrow(/^trustedProxies has "10.0.0.0\/8\/8"/);
    // Refused at the door: no workspace was created on the way to failing.
    expect(existsSync(join(dir, "workspace.db"))).toBe(false);
  });
});

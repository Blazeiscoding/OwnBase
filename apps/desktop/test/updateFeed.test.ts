import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DOWNLOADS,
  FEED_FILE,
  LATEST,
  LATEST_SIG,
  latestOnR2,
  newerOnR2,
  readLatest,
  updaterFeed,
  type Updater,
} from "../src/main/updateFeed.js";
import {
  NO_KEY_YET,
  UPDATE_KEY_BACKUP,
  UPDATE_KEY_MAIN,
  updateKeys,
} from "../src/main/updateKey.js";

/** latest.json as the Release workflow writes it, with each file's SHA-512. */
function latestJson(tag = "v0.2.0-alpha.22") {
  const version = tag.slice(1);
  const files: Record<string, { url: string; size: number; sha512?: string }> = {};
  for (const name of [
    `OwnBase-Setup-${version}.exe`,
    `OwnBase-Setup-${version}.exe.blockmap`,
    "latest.yml",
    "SHA256SUMS",
  ])
    files[name] = {
      url: `https://dl.ownbase.site/${tag}/${encodeURIComponent(name)}`,
      size: 10,
      sha512: createHash("sha512").update(name).digest("base64"),
    };
  return { tag, files };
}

/** OwnBase's update key in these tests, and the offline one beside it. */
const main = generateKeyPairSync("ed25519");
const backup = generateKeyPairSync("ed25519");
const KEYS = [main.publicKey, backup.publicKey];
const NO_KEYS: KeyObject[] = [];
const signed = (text: string, key = main.privateKey) =>
  sign(null, Buffer.from(text), key).toString("base64");

/**
 * A fetch that answers latest.json with `body` and latest.json.sig with
 * `sig` (404 when there is none), and remembers every URL asked for.
 */
function fakeFetch(body: unknown, status = 200, sig?: string) {
  return vi.fn(async (url: string, _init: RequestInit) => {
    if (url === LATEST_SIG)
      return sig === undefined ? new Response("", { status: 404 }) : new Response(sig);
    return typeof body === "string"
      ? new Response(body, { status })
      : new Response(JSON.stringify(body), { status });
  });
}

describe("updateKeys", () => {
  it("takes NO_KEY_YET as no key, and refuses any other value that is not an Ed25519 key", () => {
    const pasted = main.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    expect(updateKeys([NO_KEY_YET, NO_KEY_YET])).toEqual([]);
    expect(updateKeys([pasted, NO_KEY_YET])).toHaveLength(1);
    const x25519 = generateKeyPairSync("x25519").publicKey;
    for (const wrong of [
      pasted.slice(0, -4),
      "NO-KEY-YET",
      x25519.export({ format: "der", type: "spki" }).toString("base64"),
    ])
      expect(() => updateKeys([wrong]), wrong).toThrow("is not an Ed25519 public key");
    // What this build ships parses: NO_KEY_YET, or keys the owner pasted.
    expect(() => updateKeys([UPDATE_KEY_MAIN, UPDATE_KEY_BACKUP])).not.toThrow();
  });
});

describe("newerOnR2", () => {
  it("offers the release latest.json names when it is newer, asking for no signature with no key", async () => {
    const fetcher = fakeFetch(latestJson());
    const release = await newerOnR2(fetcher, "0.2.0-alpha.1", NO_KEYS);
    expect(release?.version).toBe("0.2.0-alpha.22");
    expect(release?.base).toBe("https://dl.ownbase.site/v0.2.0-alpha.22/");
    expect(release?.files["OwnBase-Setup-0.2.0-alpha.22.exe"]?.url).toBe(
      "https://dl.ownbase.site/v0.2.0-alpha.22/OwnBase-Setup-0.2.0-alpha.22.exe",
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![0]).toBe("https://dl.ownbase.site/latest.json");
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });

  it("fails, so nothing is offered, when R2 is down or latest.json is not JSON", async () => {
    await expect(newerOnR2(fakeFetch("Bad gateway", 502), "0.2.0-alpha.1")).rejects.toThrow(
      `${LATEST} answered 502.`,
    );
    await expect(newerOnR2(fakeFetch("<html>"), "0.2.0-alpha.1")).rejects.toThrow(
      `${LATEST} names no version.`,
    );
    const down = vi.fn(async () => {
      throw new Error("net::ERR_NAME_NOT_RESOLVED");
    });
    await expect(newerOnR2(down, "0.2.0-alpha.1")).rejects.toThrow("ERR_NAME_NOT_RESOLVED");
  });

  it("takes a latest.json signed by either key, and one with no signature yet unsigned", async () => {
    const text = JSON.stringify(latestJson());
    for (const key of [main.privateKey, backup.privateKey]) {
      const release = await newerOnR2(
        fakeFetch(text, 200, signed(text, key)),
        "0.2.0-alpha.1",
        KEYS,
      );
      expect(release?.signed).toBe(true);
      expect(release?.files["latest.yml"]?.sha512).toBe(latestJson().files["latest.yml"]!.sha512);
    }
    // Stage 1: a release from before the feed was signed still updates.
    const unsigned = await newerOnR2(fakeFetch(text), "0.2.0-alpha.1", KEYS);
    expect(unsigned).toMatchObject({ version: "0.2.0-alpha.22", signed: false });
  });

  it("refuses a signed latest.json changed after signing, or signed by another key", async () => {
    const text = JSON.stringify(latestJson());
    const sig = signed(text);
    const changed = (change: (body: ReturnType<typeof latestJson>) => void) => {
      const body = latestJson();
      change(body);
      return JSON.stringify(body);
    };
    const cases: [string, string, string][] = [
      ["a changed tag", changed((body) => (body.tag = "v0.2.0-alpha.23")), sig],
      ["a changed size", changed((body) => (body.files["latest.yml"]!.size = 11)), sig],
      [
        "a changed SHA-512",
        changed(
          (body) => (body.files["latest.yml"]!.sha512 = latestJson().files["SHA256SUMS"]!.sha512),
        ),
        sig,
      ],
      [
        "an extra file",
        changed(
          (body) =>
            (body.files["x.exe"] = {
              ...body.files["latest.yml"]!,
              url: `${DOWNLOADS}/v0.2.0-alpha.22/x.exe`,
            }),
        ),
        sig,
      ],
      ["another key's signature", text, signed(text, generateKeyPairSync("ed25519").privateKey)],
    ];
    for (const [what, body, signature] of cases)
      await expect(
        newerOnR2(fakeFetch(body, 200, signature), "0.2.0-alpha.1", KEYS),
        what,
      ).rejects.toThrow(`${LATEST_SIG} does not match`);
  });
});

describe("latestOnR2", () => {
  const current = "0.2.0-alpha.21";
  const carrying = (mac?: unknown) => JSON.stringify({ ...latestJson(), mac });

  it("tells a Mac of the newest version with a Mac build, and every other system of the newest", async () => {
    const look = (text: string, platform: NodeJS.Platform, from = current) =>
      latestOnR2(fakeFetch(text, 200, signed(text)), from, platform, KEYS);
    const without = carrying({ tag: "v0.2.0-alpha.21", url: "", size: 1, sha512: "" });
    expect(await look(without, "darwin")).toBeNull();
    expect(await look(without, "darwin", "0.2.0-alpha.20")).toBe("0.2.0-alpha.21");
    expect(await look(without, "linux")).toBe("0.2.0-alpha.22");
    // The Mac field is nothing to an app that updates itself.
    expect(
      (await newerOnR2(fakeFetch(without, 200, signed(without)), current, KEYS))?.version,
    ).toBe("0.2.0-alpha.22");
    await expect(look(carrying(), "darwin")).rejects.toThrow("names no Mac build");

    const built = latestJson();
    built.files["OwnBase-0.2.0-alpha.22-universal.dmg"] = {
      ...built.files["latest.yml"]!,
      url: `${DOWNLOADS}/v0.2.0-alpha.22/OwnBase-0.2.0-alpha.22-universal.dmg`,
    };
    expect(await look(JSON.stringify(built), "darwin")).toBe("0.2.0-alpha.22");
  });
});

describe("readLatest", () => {
  it("refuses a tag that is not a version", () => {
    for (const tag of [undefined, 22, "latest", "0.2.0", "v0.2.0/../x", "v0.2.0-alpha..1"])
      expect(() => readLatest({ ...latestJson(), tag })).toThrow("names no version");
    expect(() => readLatest(null)).toThrow("names no version");
    expect(() => readLatest({ tag: "v0.2.0" })).toThrow("lists no files");
  });

  it("refuses a file anywhere but the tag's folder on dl.ownbase.site over HTTPS", () => {
    const outside = [
      "https://github.com/Blazeiscoding/OwnBase/releases/download/v0.2.0-alpha.22/x.exe",
      "http://dl.ownbase.site/v0.2.0-alpha.22/x.exe",
      "https://dl.ownbase.site.example.com/v0.2.0-alpha.22/x.exe",
      "https://dl.ownbase.site/v0.2.0-alpha.21/x.exe",
      "https://dl.ownbase.site/v0.2.0-alpha.22/../v0.2.0-alpha.21/x.exe",
      "https://dl.ownbase.site@example.com/v0.2.0-alpha.22/x.exe",
      "not a url",
      42,
    ];
    for (const url of outside) {
      const body = latestJson();
      body.files["x.exe"] = { url: url as string, size: 1 };
      expect(() => readLatest(body), String(url)).toThrow("outside");
    }
    const sizeless = latestJson() as { tag: string; files: Record<string, unknown> };
    sizeless.files["x.exe"] = { url: `${DOWNLOADS}/v0.2.0-alpha.22/x.exe` };
    expect(() => readLatest(sizeless)).toThrow("no size");
  });
});

/** A stand-in for electron-updater's updater that serves `feed` as its feed file. */
function fakeUpdater(feed: { version: string; files: { url: string; sha512?: string }[] }) {
  const updater = {
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: feed })),
    downloadUpdate: vi.fn(async () => []),
    on: vi.fn(),
    off: vi.fn(),
    quitAndInstall: vi.fn(),
  };
  return { updater, make: vi.fn(async () => updater as unknown as Updater) };
}

const yml = (version = "0.2.0-alpha.22") => ({
  version,
  files: [{ url: `OwnBase-Setup-${version}.exe` }],
});

describe("updaterFeed", () => {
  it("reads the AppImage's own feed, latest-linux.yml, and names it when it is wrong", async () => {
    const body = latestJson();
    body.files["OwnBase.AppImage"] = {
      url: "https://dl.ownbase.site/v0.2.0-alpha.22/OwnBase.AppImage",
      size: 10,
    };
    body.files["latest-linux.yml"] = {
      url: "https://dl.ownbase.site/v0.2.0-alpha.22/latest-linux.yml",
      size: 10,
    };
    const feed = updaterFeed(
      () => {},
      fakeFetch(body),
      "0.2.0-alpha.1",
      fakeUpdater({ version: "0.2.0-alpha.22", files: [{ url: "OwnBase.AppImage" }] }).make,
      FEED_FILE.appImage,
    );
    expect(await feed.check()).toBe("0.2.0-alpha.22");
    const stale = updaterFeed(
      () => {},
      fakeFetch(body),
      "0.2.0-alpha.1",
      fakeUpdater({ version: "0.2.0-alpha.21", files: [{ url: "OwnBase.AppImage" }] }).make,
      FEED_FILE.appImage,
    );
    await expect(stale.check()).rejects.toThrow("latest-linux.yml is for 0.2.0-alpha.21");
  });

  it("refuses a latest.yml for another version, or naming a file latest.json does not list", async () => {
    const other = updaterFeed(
      () => {},
      fakeFetch(latestJson()),
      "0.2.0-alpha.1",
      fakeUpdater(yml("0.2.0-alpha.21")).make,
    );
    await expect(other.check()).rejects.toThrow("latest.yml is for 0.2.0-alpha.21");
    for (const url of ["../OwnBase-Setup-0.2.0-alpha.22.exe", "evil.exe", "constructor"]) {
      const feed = updaterFeed(
        () => {},
        fakeFetch(latestJson()),
        "0.2.0-alpha.1",
        fakeUpdater({ version: "0.2.0-alpha.22", files: [{ url }] }).make,
      );
      await expect(feed.check(), url).rejects.toThrow("which is not there");
    }
  });

  it("refuses, before downloading, a latest.yml whose SHA-512 is not the signed latest.json's", async () => {
    const text = JSON.stringify(latestJson());
    const installer = "OwnBase-Setup-0.2.0-alpha.22.exe";
    const pinned = latestJson().files[installer]!.sha512!;
    const feedFor = (sha512: string) => {
      const fake = fakeUpdater({ version: "0.2.0-alpha.22", files: [{ url: installer, sha512 }] });
      const feed = updaterFeed(
        () => {},
        fakeFetch(text, 200, signed(text)),
        "0.2.0-alpha.1",
        fake.make,
        FEED_FILE.nsis,
        KEYS,
      );
      return { feed, updater: fake.updater };
    };
    const swapped = feedFor(createHash("sha512").update("evil").digest("base64"));
    await expect(swapped.feed.check()).rejects.toThrow(
      `latest.yml gives ${installer} another SHA-512 than the signed ${LATEST}`,
    );
    expect(swapped.updater.downloadUpdate).not.toHaveBeenCalled();
    expect(await feedFor(pinned).feed.check()).toBe("0.2.0-alpha.22");
  });
});

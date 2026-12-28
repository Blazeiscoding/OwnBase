import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newestMac, publishedMac, shippedKeys } from "./release-feed.mjs";

const SCRIPT = fileURLToPath(new URL("./release-feed.mjs", import.meta.url));
const run = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, UPDATE_SIGNING_KEY: "", ...env },
  });

/** The Mac build of v0.2.0-alpha.${n}, as latest.json names it. */
const macOf = (n) => ({
  url: `https://dl.ownbase.site/v0.2.0-alpha.${n}/OwnBase-0.2.0-alpha.${n}-universal.dmg`,
  size: 233235199,
  sha512: createHash("sha512").update(String(n)).digest("base64"),
});

test("write lists every summed file and the sums, by GitHub's name, with size and SHA-512, canonically", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-feed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "OwnBase Setup 0.2.0.exe"), "installer");
  writeFileSync(join(dir, "latest.yml"), "version: 0.2.0\n");
  writeFileSync(join(dir, "stray.txt"), "not summed");
  writeFileSync(
    join(dir, "SHA256SUMS"),
    `${"a".repeat(64)}  OwnBase Setup 0.2.0.exe\n${"b".repeat(64)}  latest.yml\n`,
  );
  // It has no Mac build, which is refused unless said; then it carries the newest.
  const unsaid = run(["write", dir, "--tag", "v0.2.0-alpha.1"]);
  assert.equal(unsaid.status, 1);
  assert.match(unsaid.stderr, /has no Mac build, and nothing said it may/);
  const mac = { tag: "v0.2.0-alpha.0", ...macOf(0) };
  const macFile = join(dir, "newest-mac.json");
  writeFileSync(macFile, JSON.stringify(mac));
  const args = ["write", dir, "--tag", "v0.2.0-alpha.1", "--without-mac", macFile];
  assert.equal(run(args).status, 0);
  const text = readFileSync(join(dir, "feed", "latest.json"), "utf8");
  const sha512 = (path) => createHash("sha512").update(readFileSync(path)).digest("base64");
  assert.deepEqual(JSON.parse(text), {
    tag: "v0.2.0-alpha.1",
    files: {
      "OwnBase.Setup.0.2.0.exe": {
        url: "https://dl.ownbase.site/v0.2.0-alpha.1/OwnBase.Setup.0.2.0.exe",
        size: 9,
        sha512: sha512(join(dir, "OwnBase Setup 0.2.0.exe")),
      },
      "latest.yml": {
        url: "https://dl.ownbase.site/v0.2.0-alpha.1/latest.yml",
        size: 15,
        sha512: sha512(join(dir, "latest.yml")),
      },
      SHA256SUMS: {
        url: "https://dl.ownbase.site/v0.2.0-alpha.1/SHA256SUMS",
        size: readFileSync(join(dir, "SHA256SUMS")).length,
        sha512: sha512(join(dir, "SHA256SUMS")),
      },
    },
    mac,
  });
  assert.match(
    text,
    /^\{"files":\{"OwnBase\.Setup\.0\.2\.0\.exe":\{"sha512":"[^"]+","size":9,"url":/,
  );
});

test("the newest Mac build is the release's own, or the one it carries, and only OwnBase's", async () => {
  const files = { "OwnBase-0.2.0-alpha.121-universal.dmg": macOf(121) };
  const mac = { tag: "v0.2.0-alpha.121", ...macOf(121) };
  assert.deepEqual(newestMac({ tag: "v0.2.0-alpha.121", files }), mac);
  // Carried on from one release without a Mac to the next.
  const carried = { tag: "v0.2.0-alpha.122", files: {}, mac };
  assert.deepEqual(newestMac(carried), mac);
  const elsewhere = { ...mac, url: "https://example.com/OwnBase-0.2.0-alpha.121-universal.dmg" };
  for (const wrong of [null, {}, { files: {} }, { files: {}, mac: elsewhere }])
    assert.throws(() => newestMac(wrong), /names no Mac build/);

  // Once the app has keys, only a signed latest.json is carried on, since the
  // feed job signs what it says.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const text = JSON.stringify(carried);
  const site =
    (signature, size = mac.size) =>
    async (url) => {
      if (url.endsWith(".sig")) return new Response(signature, { status: signature ? 200 : 404 });
      if (url === mac.url)
        return new Response(null, { headers: { "content-length": String(size) } });
      return new Response(text);
    };
  const signature = sign(null, Buffer.from(text), privateKey).toString("base64");
  assert.deepEqual(await publishedMac(site(signature), [publicKey]), mac);
  assert.deepEqual(await publishedMac(site(null), []), mac);
  await assert.rejects(publishedMac(site(null), [publicKey]), /sig answered 404/);
  const other = generateKeyPairSync("ed25519").publicKey;
  await assert.rejects(publishedMac(site(signature), [other]), /does not match/);
  await assert.rejects(publishedMac(site(null, 5), []), /is not 233235199 bytes/);
});

test("sign signs only with a key the app holds, and skips without the secret", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-feed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const feed = join(dir, "latest.json");
  writeFileSync(feed, '{"files":{},"tag":"v0.2.0-alpha.1"}');
  const pair = () => generateKeyPairSync("ed25519");
  const owner = pair();
  const pem = owner.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const keyFile = (...keys) => {
    const path = join(dir, "updateKey.ts");
    const lines = keys.map(
      (key, i) =>
        `export const K${i}: string = "${key.export({ format: "der", type: "spki" }).toString("base64")}";`,
    );
    writeFileSync(path, `export const NO_KEY_YET = "x";\n${lines.join("\n")}\n`);
    return path;
  };
  const sig = join(dir, "out", "latest.json.sig");
  const signWith = (keys, key = pem) => {
    rmSync(sig, { force: true });
    return run(["sign", feed, "--out", sig, "--keys", keys], { UPDATE_SIGNING_KEY: key });
  };

  // The backup key beside it is fine; the signature checks with the owner's.
  assert.equal(signWith(keyFile(pair().publicKey, owner.publicKey)).status, 0);
  assert.ok(
    verify(
      null,
      readFileSync(feed),
      owner.publicKey,
      Buffer.from(readFileSync(sig, "utf8"), "base64"),
    ),
  );
  // A secret the app does not trust publishes nothing.
  const refused = signWith(keyFile(pair().publicKey));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not the private half of any key in updateKey\.ts/);
  assert.equal(existsSync(sig), false);
  // No key in the app yet: signed, and said that nothing checks it.
  const early = signWith(keyFile());
  assert.equal(early.status, 0);
  assert.match(early.stdout, /has no key yet/);
  assert.ok(existsSync(sig));
  // No secret: unsigned, with a notice.
  const none = signWith(keyFile(owner.publicKey), "");
  assert.equal(none.status, 0);
  assert.match(none.stdout, /goes out unsigned/);
  assert.equal(existsSync(sig), false);
});

test("shippedKeys finds the keys the app ships, and not the placeholder", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../apps/desktop/src/main/updateKey.ts", import.meta.url)),
    "utf8",
  );
  const shipped = shippedKeys(source);
  for (const key of shipped) assert.equal(key.asymmetricKeyType, "ed25519");
  // Both constants are keys or both NO_KEY_YET (or one is, while the backup is made).
  const placeholders = source.match(/^export const UPDATE_KEY_\w+: string = NO_KEY_YET;$/gm) ?? [];
  assert.equal(shipped.length + placeholders.length, 2);
});

/**
 * Runs publish's last step as release.yml has it, on v0.2.0-alpha.${newest},
 * with `aws` standing in: it prints `keys` as `aws s3 ls` does, or fails after
 * them. Gives the S3 calls, the keys deleted and the step's output.
 */
function nameRelease(t, { newest, mac = newest, keys, fails = false }) {
  const workflow = readFileSync(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const [, env, step] = workflow.match(
    /- name: Name the release in dl\.ownbase\.site\/latest\.json\n([^]*?) {8}run: \|\n([^]*?)\n\n/,
  );
  const dir = mkdtempSync(join(tmpdir(), "release-feed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "release", "feed"), { recursive: true });
  const latest = { tag: tagOf(newest), files: {}, mac: { tag: tagOf(mac) } };
  writeFileSync(join(dir, "release", "feed", "latest.json"), JSON.stringify(latest));
  writeFileSync(join(dir, "release", "feed", "latest.json.sig"), "signature");
  const lines = keys.map((key) => `2026-12-26 04:01:22  131923373 ${key}\n`);
  writeFileSync(join(dir, "listing"), lines.join(""));
  const script = `aws() {
  shift 3
  echo "$*" >> calls
  if [ "$1" = ls ]; then cat listing; return ${fails ? 1 : 0}; fi
}
${step.replace(/^ {10}/gm, "")}
`;
  writeFileSync(join(dir, "step.sh"), script);
  // As the runner does for a step that names no shell: no pipefail.
  const done = spawnSync("bash", ["-e", "step.sh"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      AWS_ACCESS_KEY_ID: "stand-in",
      TAG: tagOf(newest),
      ENDPOINT: "http://127.0.0.1:9",
      BUCKET: "bucket",
      KEEP: env.match(/KEEP: (\d+)/)[1],
    },
  });
  assert.equal(done.status, 0, done.stderr);
  const calls = readFileSync(join(dir, "calls"), "utf8").trimEnd().split("\n");
  const deleted = calls.flatMap((call) => call.match(/^rm s3:\/\/bucket\/(\S+)/)?.[1] ?? []);
  return { calls, deleted, output: done.stdout };
}

const tagOf = (n) => `v0.2.0-alpha.${n}`;
const mapOf = (n) => `${tagOf(n)}/OwnBase-Setup-0.2.0-alpha.${n}.exe.blockmap`;
/** What a release has on R2 beside its block map. */
const restOf = (n) =>
  [
    `OwnBase-0.2.0-alpha.${n}-universal.dmg`,
    `OwnBase-Setup-0.2.0-alpha.${n}.exe`,
    "OwnBase.AppImage",
    "SHA256SUMS",
    "latest-linux.yml",
    "latest.yml",
    `ownbase-server-0.2.0-alpha.${n}.tar.gz`,
    `ownbase_0.2.0-alpha.${n}_amd64.deb`,
  ].map((name) => `${tagOf(n)}/${name}`);
const whole = (n) => [...restOf(n), mapOf(n)];

test("the clean-up on R2 deletes old releases but for their block maps, from one listing", (t) => {
  const others = ["atlas/index.html", "latest.json", "latest.json.sig", "media/v1/demo.mp4"];
  // Alphas 9 and 99 also come after 10 and 100 by name, though they are older.
  const full = [...others, ...[9, 98, 99, 100, 101].flatMap(whole)].sort();

  const first = nameRelease(t, { newest: 101, mac: 9, keys: full });
  assert.deepEqual(first.deleted, restOf(98));
  // The signature, latest.json, then the only listing.
  assert.deepEqual(
    first.calls.slice(0, 3).map((call) => call.split(" ").slice(0, 3)),
    [
      ["cp", "release/feed/latest.json.sig", "s3://bucket/latest.json.sig"],
      ["cp", "release/feed/latest.json", "s3://bucket/latest.json"],
      ["ls", "s3://bucket/", "--recursive"],
    ],
  );
  assert.equal(first.calls.filter((call) => call.startsWith("ls")).length, 1);

  // The next release has its own Mac build, so the old one goes too. After it nothing is left.
  const next = [...full.filter((key) => !first.deleted.includes(key)), ...whole(102)].sort();
  const second = nameRelease(t, { newest: 102, keys: next });
  assert.deepEqual(second.deleted.sort(), [...restOf(9), ...restOf(99)].sort());
  const left = next.filter((key) => !second.deleted.includes(key));
  assert.deepEqual(
    left,
    [...others, ...[9, 98, 99].map(mapOf), ...[100, 101, 102].flatMap(whole)].sort(),
  );
  assert.deepEqual(nameRelease(t, { newest: 102, keys: left }).deleted, []);

  // Nothing there, or a listing that broke off.
  assert.deepEqual(nameRelease(t, { newest: 102, keys: [] }).deleted, []);
  const broken = nameRelease(t, { newest: 102, keys: next, fails: true });
  assert.deepEqual(broken.deleted, []);
  assert.match(broken.output, /::warning::Could not list the bucket/);
});

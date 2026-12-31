import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  beforeYouUpdate,
  bindAssets,
  identityProblem,
  prepareRelease,
  sha256,
  sha512,
  whatChanged,
} from "./release-manifest.mjs";

const REVISION = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const SCRIPT = fileURLToPath(new URL("./release-manifest.mjs", import.meta.url));

const identity = (over = {}) => ({
  version: "0.2.0",
  revision: REVISION,
  dirty: false,
  inputs: "0a1344b673e188e8",
  builtAt: "2026-10-02T00:00:00.000Z",
  ...over,
});

/** A `.tar.gz` holding `./<name>` files, as `tar -czf … -C dist .` writes one. */
function tarGz(entries) {
  const blocks = [];
  for (const [name, body] of Object.entries(entries)) {
    const data = Buffer.from(body);
    const header = Buffer.alloc(512);
    header.write(`./${name}`, 0, "utf8");
    header.write("0000644\0", 100);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("ustar\0", 257);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const INSTALLER = "OwnBase-Setup-0.2.0.exe";
const BLOCKMAP = `${INSTALLER}.blockmap`;
const FEED = "latest.yml";

/** The update feed electron-builder writes for `installer` at `version`. */
const feedFor = (installer, hash, version = "0.2.0") =>
  [
    `version: ${version}`,
    "files:",
    `  - url: ${installer}`,
    `    sha512: ${hash}`,
    "    size: 15",
    `path: ${installer}`,
    `sha512: ${hash}`,
    "releaseDate: '2026-11-12T00:00:00.000Z'",
    "",
  ].join("\n");
const DISK_IMAGE = "OwnBase-0.2.0-universal.dmg";
const APPIMAGE = "OwnBase.AppImage";
const LINUX_FEED = "latest-linux.yml";
const DEB = "ownbase_0.2.0_amd64.deb";
const ARCHIVE = "ownbase-server-0.2.0.tar.gz";
const DIGEST = `sha256:${"ab".repeat(32)}`;

/** What the image job stages: the image's digest and the server identity inside it. */
const imageFor = (over = {}) => ({
  name: "ghcr.io/blazeiscoding/ownbase",
  digest: DIGEST,
  platforms: ["linux/amd64", "linux/arm64"],
  // A container build has no git to ask whether its source changed.
  build: identity({ dirty: null }),
  ...over,
});

/**
 * A release directory as the jobs stage it: identities for the server, the
 * Windows app and the Mac app, the server archive carrying its identity, the
 * installer and the disk image, each listed with its SHA-256 by the job that
 * tested it, and the container image's digest and identity.
 */
function release(
  identities = { server: identity(), desktop: identity(), mac: identity(), linux: identity() },
  image = imageFor(),
) {
  const dir = mkdtempSync(join(tmpdir(), "release-manifest-"));
  if (image) writeFileSync(join(dir, "image.json"), JSON.stringify(image));
  // The archive the image job hands to publish sits in a folder of its own,
  // and is pushed to the registry, not attached to the release.
  mkdirSync(join(dir, "container"));
  writeFileSync(join(dir, "container", "ownbase.oci.tar"), "image archive bytes");
  for (const [name, value] of Object.entries(identities))
    writeFileSync(join(dir, `${name}.build.json`), JSON.stringify(value));
  writeFileSync(join(dir, INSTALLER), "installer bytes");
  writeFileSync(join(dir, BLOCKMAP), "block map bytes");
  writeFileSync(join(dir, FEED), feedFor(INSTALLER, sha512(join(dir, INSTALLER))));
  writeFileSync(join(dir, DISK_IMAGE), "disk image bytes");
  writeFileSync(join(dir, APPIMAGE), "appimage bytes");
  writeFileSync(join(dir, LINUX_FEED), feedFor(APPIMAGE, sha512(join(dir, APPIMAGE))));
  writeFileSync(join(dir, DEB), "deb bytes");
  writeFileSync(
    join(dir, ARCHIVE),
    tarGz({ "build.json": JSON.stringify(identities.server ?? identity()), "x.js": "server" }),
  );
  bindAssets(dir, "server", [join(dir, ARCHIVE)]);
  bindAssets(dir, "desktop", [join(dir, INSTALLER), join(dir, FEED), join(dir, BLOCKMAP)]);
  bindAssets(dir, "mac", [join(dir, DISK_IMAGE)]);
  bindAssets(dir, "linux", [join(dir, APPIMAGE), join(dir, LINUX_FEED), join(dir, DEB)]);
  return dir;
}

test("every published file is hashed, and the notes name the tested revision", () => {
  const dir = release();
  try {
    const { sums, notes, files } = prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" });
    assert.deepEqual(files, [
      DISK_IMAGE,
      INSTALLER,
      BLOCKMAP,
      APPIMAGE,
      LINUX_FEED,
      FEED,
      ARCHIVE,
      DEB,
    ]);
    assert.equal(sums, files.map((file) => `${sha256(join(dir, file))}  ${file}\n`).join(""));
    assert.match(notes, new RegExp(`Built and tested from ${REVISION}`));
    assert.match(notes, /\| desktop \| 0\.2\.0 \| `0123456789ab` \|/);
    assert.match(notes, /\| mac \| 0\.2\.0 \| `0123456789ab` \|/);
    assert.match(notes, /\| linux \| 0\.2\.0 \| `0123456789ab` \|/);
    // How to start the AppImage, and what Ubuntu 24.04 asks of it.
    assert.match(notes, /chmod \+x OwnBase\.AppImage/);
    assert.match(notes, /Ubuntu 24\.04[\s\S]*\.deb/);
    assert.match(notes, /\| server \| 0\.2\.0 \| `0123456789ab` \|/);
    assert.match(notes, /\| image \| 0\.2\.0 \| `0123456789ab` \| `0a1344b673e188e8` \|/);
    assert.match(notes, /ghcr\.io\/blazeiscoding\/ownbase:0\.2\.0/);
    assert.match(notes, new RegExp(`ghcr\\.io/blazeiscoding/ownbase@${DIGEST}`));
    assert.match(notes, /linux\/amd64 and linux\/arm64/);
    assert.match(notes, /Without Docker, `ownbase-server-0\.2\.0\.tar\.gz` runs the server/);
    // Signing status is stated as it is.
    assert.match(notes, /not code-signed/);
    assert.match(notes, /Mac app is signed ad hoc[\s\S]*Open Anyway/);
    assert.match(
      prepareRelease({ dir, revision: REVISION, tag: "v0.2.0", signed: true }).notes,
      /is code-signed/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses an artifact built from another commit, changed source, or another version", () => {
  const version = "0.2.0";
  assert.equal(identityProblem("server", identity(), { revision: REVISION, version }), null);
  assert.match(
    identityProblem("server", identity({ revision: OTHER }), { revision: REVISION, version }),
    /server was built from fedcba987654, not 0123456789ab/,
  );
  assert.match(
    identityProblem("desktop", identity({ dirty: true }), { revision: REVISION, version }),
    /uncommitted changes/,
  );
  assert.match(
    identityProblem("desktop", identity({ dirty: null }), { revision: REVISION, version }),
    /could not say/,
  );
  assert.match(
    identityProblem("web", identity({ version: "0.1.0" }), { revision: REVISION, version }),
    /version 0\.1\.0, but the tag names 0\.2\.0/,
  );

  const dir = release({
    server: identity(),
    desktop: identity({ revision: OTHER }),
    mac: identity(),
  });
  try {
    assert.throws(
      () => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" }),
      /desktop was built from fedcba987654/,
    );
    assert.throws(
      () => prepareRelease({ dir, revision: REVISION, tag: "latest" }),
      /names no version/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a release with no identities or nothing to publish", () => {
  const empty = mkdtempSync(join(tmpdir(), "release-manifest-"));
  try {
    assert.throws(
      () => prepareRelease({ dir: empty, revision: REVISION, tag: "v0.2.0" }),
      /no artifact identity[\s\S]*nothing to publish/,
    );
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the command writes SHA256SUMS beside the files and the notes where asked", () => {
  const dir = release();
  const notes = join(dir, "..", `notes-${Date.now()}.md`);
  try {
    const run = spawnSync(
      process.execPath,
      [SCRIPT, dir, "--revision", REVISION, "--tag", "v0.2.0", "--notes", notes],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(dir, "SHA256SUMS"), "utf8"), run.stdout);
    assert.match(readFileSync(notes, "utf8"), /Built and tested from/);
    // A second run leaves the checksum file out of its own sums.
    const again = spawnSync(
      process.execPath,
      [SCRIPT, dir, "--revision", REVISION, "--tag", "v0.2.0", "--notes", notes],
      { encoding: "utf8" },
    );
    assert.equal(again.stdout, run.stdout);

    const refused = spawnSync(
      process.execPath,
      [SCRIPT, dir, "--revision", OTHER, "--tag", "v0.2.0", "--notes", notes],
      { encoding: "utf8" },
    );
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Not releasing:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(notes, { force: true });
  }
});

test("preparing twice gives the same sums, with notes kept beside the files (F05)", () => {
  const dir = release();
  const notes = join(dir, "notes.md");
  try {
    const run = () =>
      spawnSync(
        process.execPath,
        [SCRIPT, dir, "--revision", REVISION, "--tag", "v0.2.0", "--notes", notes],
        { encoding: "utf8" },
      );
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    assert.doesNotMatch(first.stdout, /notes\.md|assets\.json|build\.json/);
    // The sums the notes quote are those of the files published.
    for (const line of readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n")) {
      const [hash, file] = line.split("  ");
      assert.equal(sha256(join(dir, file)), hash);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a file no tested build staged, a changed or swapped one, or a second installer (F05)", () => {
  const prepare = (dir) => () => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" });
  let dir = release();
  try {
    writeFileSync(join(dir, "old-notes.md"), "left over");
    assert.throws(prepare(dir), /old-notes\.md was not staged by a tested build/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = release();
  try {
    writeFileSync(join(dir, INSTALLER), "other installer bytes");
    assert.throws(prepare(dir), /is not the file desktop staged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = release();
  try {
    writeFileSync(join(dir, "OwnBase-Setup-0.1.0.exe"), "older");
    bindAssets(dir, "desktop", [
      join(dir, INSTALLER),
      join(dir, FEED),
      join(dir, BLOCKMAP),
      join(dir, "OwnBase-Setup-0.1.0.exe"),
    ]);
    assert.throws(prepare(dir), /exactly one Windows installer/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = release();
  try {
    // An archive carrying another build's identity, rebound to look staged.
    writeFileSync(
      join(dir, ARCHIVE),
      tarGz({ "build.json": JSON.stringify(identity({ inputs: "ffffffffffffffff" })) }),
    );
    bindAssets(dir, "server", [join(dir, ARCHIVE)]);
    assert.throws(prepare(dir), /does not carry the server identity/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = release();
  try {
    rmSync(join(dir, "desktop.assets.json"));
    rmSync(join(dir, INSTALLER));
    assert.throws(prepare(dir), /no Windows installer was staged/);
    writeFileSync(join(dir, "desktop.build.json"), "null");
    assert.throws(prepare(dir), /desktop\.build\.json is not an object/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The Mac job's disk image is as required as the installer, and is the
  // universal one it built, not an image for one kind of Mac.
  dir = release();
  try {
    rmSync(join(dir, "mac.assets.json"));
    rmSync(join(dir, DISK_IMAGE));
    assert.throws(prepare(dir), /no Mac disk image was staged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = release();
  try {
    rmSync(join(dir, DISK_IMAGE));
    writeFileSync(join(dir, "OwnBase-0.2.0-arm64.dmg"), "one kind of Mac");
    bindAssets(dir, "mac", [join(dir, "OwnBase-0.2.0-arm64.dmg")]);
    assert.throws(prepare(dir), /mac must stage exactly one Mac disk image/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goes without a Mac build only when told to, and points Mac users to the newest one", () => {
  const withoutMac = {
    tag: "v0.1.9",
    url: "https://dl.ownbase.site/v0.1.9/OwnBase-0.1.9-universal.dmg",
  };
  const dir = release();
  const prepare = (over) => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0", ...over });
  try {
    // A Mac build that is there is not left out.
    assert.throws(() => prepare({ withoutMac }), /a Mac build was staged, though/);
    for (const file of ["mac.assets.json", "mac.build.json", DISK_IMAGE]) rmSync(join(dir, file));
    assert.throws(() => prepare(), /no Mac disk image was staged/);
    const { notes, files } = prepare({ withoutMac });
    assert.equal(files.length, 7);
    assert.match(notes, /^\*\*This release has no Mac app\*\*.*take \[OwnBase v0\.1\.9\]/);
    assert.match(notes, /OwnBase-0\.1\.9-universal\.dmg/);
    // Only the Mac may be missing.
    rmSync(join(dir, "linux.assets.json"));
    assert.throws(() => prepare({ withoutMac }), /no Linux AppImage was staged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses an update feed that does not name the installer beside it", () => {
  const prepare = (dir) => () => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" });
  const rebind = (dir) =>
    bindAssets(dir, "desktop", [join(dir, INSTALLER), join(dir, FEED), join(dir, BLOCKMAP)]);
  let dir = release();
  try {
    writeFileSync(join(dir, FEED), feedFor(INSTALLER, sha512(join(dir, DISK_IMAGE))));
    rebind(dir);
    assert.throws(prepare(dir), /latest\.yml does not have the installer's SHA-512/);
    writeFileSync(
      join(dir, FEED),
      feedFor("OwnBase Setup 0.2.0.exe", sha512(join(dir, INSTALLER))),
    );
    rebind(dir);
    assert.throws(prepare(dir), /latest\.yml names OwnBase Setup 0\.2\.0\.exe, not the installer/);
    writeFileSync(join(dir, FEED), feedFor(INSTALLER, sha512(join(dir, INSTALLER)), "0.1.9"));
    rebind(dir);
    assert.throws(prepare(dir), /latest\.yml is for version 0\.1\.9, but the tag names 0\.2\.0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Without the feed or the block map, an installed app could not update.
  dir = release();
  try {
    rmSync(join(dir, FEED));
    bindAssets(dir, "desktop", [join(dir, INSTALLER), join(dir, BLOCKMAP)]);
    assert.throws(prepare(dir), /desktop must stage exactly one Windows update feed, not none/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a release without the Linux app, or with a feed that names another file", () => {
  const prepare = (dir) => () => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" });
  const rebind = (dir) =>
    bindAssets(dir, "linux", [join(dir, APPIMAGE), join(dir, LINUX_FEED), join(dir, DEB)]);
  let dir = release();
  try {
    rmSync(join(dir, "linux.assets.json"));
    rmSync(join(dir, APPIMAGE));
    rmSync(join(dir, LINUX_FEED));
    rmSync(join(dir, DEB));
    assert.throws(prepare(dir), /no Linux AppImage was staged \(linux\.assets\.json\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The .deb is as required as the AppImage.
  dir = release();
  try {
    rmSync(join(dir, DEB));
    bindAssets(dir, "linux", [join(dir, APPIMAGE), join(dir, LINUX_FEED)]);
    assert.throws(prepare(dir), /linux must stage exactly one Linux \.deb package, not none/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The AppImage takes its updates from latest-linux.yml, so it must name it.
  dir = release();
  try {
    writeFileSync(join(dir, LINUX_FEED), feedFor(APPIMAGE, sha512(join(dir, DEB))));
    rebind(dir);
    assert.throws(prepare(dir), /latest-linux\.yml does not have the AppImage's SHA-512/);
    writeFileSync(join(dir, LINUX_FEED), feedFor(DEB, sha512(join(dir, APPIMAGE))));
    rebind(dir);
    assert.throws(
      prepare(dir),
      /latest-linux\.yml names ownbase_0\.2\.0_amd64\.deb, not the AppImage OwnBase\.AppImage/,
    );
    writeFileSync(join(dir, LINUX_FEED), feedFor(APPIMAGE, sha512(join(dir, APPIMAGE)), "0.1.9"));
    rebind(dir);
    assert.throws(
      prepare(dir),
      /latest-linux\.yml is for version 0\.1\.9, but the tag names 0\.2\.0/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // No version in the AppImage's name, so an update replaces the same file.
  dir = release();
  try {
    rmSync(join(dir, APPIMAGE));
    writeFileSync(join(dir, "OwnBase-0.2.0.AppImage"), "appimage bytes");
    bindAssets(dir, "linux", [
      join(dir, "OwnBase-0.2.0.AppImage"),
      join(dir, LINUX_FEED),
      join(dir, DEB),
    ]);
    assert.throws(prepare(dir), /linux must stage exactly one Linux AppImage, not none/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a release without the tested container image, or with another one", () => {
  const refused = (image, problem) => {
    const dir = release(undefined, image);
    try {
      assert.throws(() => prepareRelease({ dir, revision: REVISION, tag: "v0.2.0" }), problem);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  refused(null, /no container image was staged \(image\.json\)/);
  refused(imageFor({ digest: "latest" }), /image\.json has no digest/);
  refused(imageFor({ name: "ghcr.io/Blazeiscoding/ownbase" }), /names ghcr\.io\/Blazeiscoding/);
  refused(
    imageFor({ platforms: ["linux/amd64"] }),
    /image is for linux\/amd64, not linux\/amd64, linux\/arm64/,
  );
  refused(
    imageFor({ build: identity({ dirty: null, revision: OTHER }) }),
    /image was built from fedcba987654/,
  );
  refused(
    imageFor({ build: identity({ dirty: null, version: "0.1.0" }) }),
    /image is version 0\.1\.0/,
  );
  refused(
    imageFor({ build: { revision: REVISION } }),
    /image's build\.json names no source inputs/,
  );
  // With no git in a container build, the server archive's inputs vouch for its source.
  refused(
    imageFor({ build: identity({ dirty: null, inputs: "ffffffffffffffff" }) }),
    /image's server was built from other source than the server archive/,
  );
});

const COMPARE = "https://github.com/Blazeiscoding/OwnBase/compare";

test("what changed lists each pull request by its title and links the comparison", () => {
  const section = whatChanged({
    changes: [
      { number: 511, title: "feat(emoji): custom emoji" },
      { number: 512, title: "fix(lightbox): the viewer's buttons sit on a solid bar" },
    ],
    previousTag: "v0.2.0-alpha.33",
    tag: "v0.2.0-alpha.34",
  });
  assert.equal(
    section,
    [
      "## What changed",
      "",
      "- feat(emoji): custom emoji (#511)",
      "- fix(lightbox): the viewer's buttons sit on a solid bar (#512)",
      "",
      `Every commit: ${COMPARE}/v0.2.0-alpha.33...v0.2.0-alpha.34`,
      "",
    ].join("\n"),
  );
});

test("what changed keeps titles from breaking the notes or notifying anyone", () => {
  const line = (title) =>
    whatChanged({ changes: [{ number: 7, title }], previousTag: "v1", tag: "v2" }).split("\n")[2];
  assert.equal(line("a | b"), String.raw`- a \| b (#7)`);
  // A backslash of its own cannot undo the escape that follows it.
  assert.equal(line(String.raw`a \| b`), String.raw`- a \\\| b (#7)`);
  assert.equal(line("a \\"), "- a \\\\ (#7)");
  // An open backtick would turn the rest of the notes into code.
  assert.equal(line("run `pnpm build"), String.raw`- run \`pnpm build (#7)`);
  // A closed one stays code, with a pipe inside it left alone.
  assert.equal(line("run `a | b` first"), "- run `a | b` first (#7)");
  assert.equal(line("thanks @someone"), "- thanks `@someone` (#7)");
  assert.equal(line("@someone fixed it"), "- `@someone` fixed it (#7)");
  // An address is not a mention.
  assert.equal(line("write to me@example.com"), "- write to me@example.com (#7)");
});

test("the command reads the list from --changes", () => {
  const dir = release();
  const notes = join(dir, "..", `notes-${Date.now()}.md`);
  const changes = join(dir, "..", `changes-${Date.now()}.json`);
  try {
    writeFileSync(
      changes,
      JSON.stringify({ previousTag: "v0.1.0", changes: [{ number: 9, title: "docs: a line" }] }),
    );
    const args = ["--revision", REVISION, "--tag", "v0.2.0", "--notes", notes];
    const run = spawnSync(process.execPath, [SCRIPT, dir, ...args, "--changes", changes], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(readFileSync(notes, "utf8"), /^## What changed\n\n- docs: a line \(#9\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(notes, { force: true });
    rmSync(changes, { force: true });
  }
});

const SCHEMA_LINE =
  "- This version moves the workspace database from version 80 to 82. OwnBase v0.2.0-alpha.186 and older cannot open it afterwards, so take a backup before you update.";

test("before you update says nothing when nothing needs doing first", () => {
  assert.equal(beforeYouUpdate({ previousTag: "v0.2.0-alpha.186", schema: null, setup: [] }), "");
  // The first release has no release before to update from.
  assert.equal(beforeYouUpdate({ previousTag: null, schema: null, setup: [] }), "");
});

test("before you update names the database's move and every marked change", () => {
  assert.equal(
    beforeYouUpdate({
      previousTag: "v0.2.0-alpha.186",
      schema: { from: 80, to: 82 },
      setup: [
        "A name in --trusted-proxies now stops the server; use addresses. Thanks @someone | x",
      ],
    }),
    [
      "## Before you update",
      "",
      SCHEMA_LINE,
      String.raw`- A name in --trusted-proxies now stops the server; use addresses. Thanks ` +
        "`@someone` \\| x",
      "",
    ].join("\n"),
  );
  assert.equal(
    beforeYouUpdate({ previousTag: "v1", setup: ["Set OWNBASE_DATA first."] }),
    "## Before you update\n\n- Set OWNBASE_DATA first.\n",
  );
});

test("the notes open with before you update, above the missing Mac and what changed", () => {
  const dir = release();
  const warnings = { previousTag: "v0.2.0-alpha.186", schema: { from: 80, to: 82 }, setup: [] };
  const changes = { previousTag: "v0.2.0-alpha.186", changes: [{ number: 9, title: "a line" }] };
  try {
    for (const file of ["mac.assets.json", "mac.build.json", DISK_IMAGE]) rmSync(join(dir, file));
    const withoutMac = { tag: "v0.1.9", url: "https://dl.ownbase.site/v0.1.9/x.dmg" };
    const prepare = (over) =>
      prepareRelease({ dir, revision: REVISION, tag: "v0.2.0", changes, withoutMac, ...over })
        .notes;
    assert.ok(
      prepare({ warnings }).startsWith(
        `## Before you update\n\n${SCHEMA_LINE}\n\n**This release has no Mac app**`,
      ),
    );
    // With nothing to warn about, or no list at all, the notes open as before.
    assert.match(
      prepare({ warnings: { ...warnings, schema: null } }),
      /^\*\*This release has no Mac app/,
    );
    assert.match(prepare({ warnings: null }), /^\*\*This release has no Mac app/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the command reads the warnings from --warnings", () => {
  const dir = release();
  const notes = join(dir, "..", `notes-${Date.now()}.md`);
  const warnings = join(dir, "..", `warnings-${Date.now()}.json`);
  try {
    writeFileSync(
      warnings,
      JSON.stringify({ previousTag: "v0.1.0", schema: null, setup: ["Check the proxy."] }),
    );
    const args = ["--revision", REVISION, "--tag", "v0.2.0", "--notes", notes];
    const run = spawnSync(process.execPath, [SCRIPT, dir, ...args, "--warnings", warnings], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(
      readFileSync(notes, "utf8"),
      /^## Before you update\n\n- Check the proxy\.\n\nBuilt and tested/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(notes, { force: true });
    rmSync(warnings, { force: true });
  }
});

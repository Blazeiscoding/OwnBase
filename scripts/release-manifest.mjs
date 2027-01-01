/**
 * Prepares a release from what a release run built and tested (IMP-08): the
 * SHA-256 of every file it publishes, and notes naming the revision each was
 * built from. It refuses an artifact built from any other commit, from changed
 * source, or from a version the tag does not name, so a downloaded build
 * always identifies the revision its tests ran against.
 *
 *   node scripts/release-manifest.mjs <dir> --revision <sha> --tag <tag> --notes <file> [--signed] [--changes <file>] [--warnings <file>] [--without-mac <file>]
 *   node scripts/release-manifest.mjs bind <dir> <artifact> <file>...
 *
 * In <dir>, each `<artifact>.build.json` is the identity an artifact was built
 * with, and each `<artifact>.assets.json` lists, with their SHA-256, the files
 * the job that built and tested that artifact staged for publishing (`bind`
 * writes it there and then). Exactly those files are published (F05): one
 * server archive and one installer, each bound to its tested identity; any
 * other file, a swapped or changed one, or a second installer is refused.
 * The Windows app's update feed must name the installer beside it, by its
 * SHA-512, at the version the tag names, since that is all an update checks;
 * the AppImage's feed likewise names the AppImage.
 * `image.json` names the container image the release pushes, which is not a
 * file of the release; the notes give its digest. Folders in <dir> are skipped.
 * `SHA256SUMS` is written into <dir>, the notes to <file>, which is never
 * itself counted as a file to publish, so preparing twice gives the same sums.
 * `--changes` names a JSON file, `{ previousTag, changes: [{ number, title }] }`
 * as scripts/release-changes.mjs writes it, outside <dir>; the notes then open
 * with the pull requests merged since the release before.
 * `--warnings` names the JSON file scripts/release-warnings.mjs writes; when
 * the database moves to a newer version or a change is marked as one that may
 * stop a setup from starting, the notes open with "Before you update".
 * `--without-mac` says GitHub had no Mac to build on (scripts/release-mac.mjs
 * decides that), and names the newest Mac build there is, as
 * scripts/release-feed.mjs newest-mac writes it, for the notes to point to.
 * Without it a release with no Mac build is refused, and with it one that has
 * a Mac build is.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { manifestProblem } from "./build-identity.mjs";

const IDENTITY = /^(.+)\.build\.json$/;
const BINDING = /^(.+)\.assets\.json$/;
const SUMS = "SHA256SUMS";

/** What each artifact publishes: exactly one file of each kind, and nothing else. */
export const PUBLISHED = {
  server: [{ kind: "server archive", file: /^ownbase-server-[^/]+\.tar\.gz$/ }],
  desktop: [
    { kind: "Windows installer", file: /Setup[^/]*\.exe$/ },
    // What the installed app reads to update itself (electron-updater), and
    // the installer's block map, which lets a later update download only
    // the parts that changed.
    { kind: "Windows update feed", file: /^latest\.yml$/ },
    { kind: "Windows installer block map", file: /Setup[^/]*\.exe\.blockmap$/ },
  ],
  mac: [{ kind: "Mac disk image", file: /^OwnBase-[^/]+-universal\.dmg$/ }],
  linux: [
    // No version in its name, so an update writes over the file people run.
    { kind: "Linux AppImage", file: /^OwnBase\.AppImage$/ },
    { kind: "Linux AppImage update feed", file: /^latest-linux\.yml$/ },
    { kind: "Linux .deb package", file: /^ownbase_[^/]+_amd64\.deb$/ },
  ],
};
/**
 * The feeds electron-builder writes, each with the file it offers: the
 * Windows installer, and the AppImage, which carries its block map inside.
 */
const FEEDS = [
  { feed: "latest.yml", artifact: "desktop", kind: "installer" },
  { feed: "latest-linux.yml", artifact: "linux", kind: "AppImage" },
];
/**
 * The container image the image job tested, which publish pushes to the
 * registry rather than attaching to the release: its name, the digest of its
 * index and the server identity inside it.
 */
const IMAGE = "image.json";
export const IMAGE_NAME = "ghcr.io/blazeiscoding/ownbase";
export const IMAGE_PLATFORMS = ["linux/amd64", "linux/arm64"];
export function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** What is wrong with one artifact's identity for this release, or null. */
export function identityProblem(name, identity, { revision, version }) {
  if (identity.revision !== revision)
    return `${name} was built from ${String(identity.revision).slice(0, 12)}, not ${revision.slice(0, 12)}`;
  if (identity.dirty !== false)
    return identity.dirty === null
      ? `${name} was built where git could not say whether its source had changed`
      : `${name} was built from source with uncommitted changes`;
  if (identity.version !== version)
    return `${name} is version ${identity.version}, but the tag names ${version}`;
  return null;
}

/**
 * What is wrong with the container image staged for this release, or null.
 * A container build has no git to ask whether its source had changed, so its
 * server must have the source inputs of the server archive, built where git
 * could say.
 */
export function imageProblem(image, server, { revision, version }) {
  if (image === null || typeof image !== "object" || Array.isArray(image))
    return `${IMAGE} is not an object`;
  if (image.name !== IMAGE_NAME) return `${IMAGE} names ${image.name}, not ${IMAGE_NAME}`;
  if (typeof image.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(image.digest))
    return `${IMAGE} has no digest`;
  const platforms = Array.isArray(image.platforms) ? [...image.platforms].sort() : [];
  if (platforms.join() !== IMAGE_PLATFORMS.join())
    return `the image is for ${platforms.join(", ") || "no platform"}, not ${IMAGE_PLATFORMS.join(", ")}`;
  const shape = manifestProblem(image.build);
  if (shape) return `the image's build.json ${shape}`;
  if (image.build.revision !== revision)
    return `the image was built from ${image.build.revision.slice(0, 12)}, not ${revision.slice(0, 12)}`;
  if (image.build.version !== version)
    return `the image is version ${image.build.version}, but the tag names ${version}`;
  if (server && image.build.inputs !== server.inputs)
    return `the image's server was built from other source than the server archive (inputs ${image.build.inputs}, not ${server.inputs})`;
  return null;
}

/**
 * `v1.2.3` → `1.2.3`, `v1.2.3-rc.1` → `1.2.3-rc.1`: the version every build
 * of the release carries; null for a tag naming no version.
 */
export function tagVersion(tag) {
  return /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1] ?? null;
}

export function sha512(path) {
  return createHash("sha512").update(readFileSync(path)).digest("base64");
}

/**
 * What is wrong with an update feed, or null. An installed app trusts it for
 * the version, the file to download and that file's SHA-512, so each must be
 * the file published beside it: the installer, or the AppImage.
 */
export function feedProblem(
  feed,
  { installer, sha512: hash, version, name = "latest.yml", kind = "installer" },
) {
  const field = (key) =>
    new RegExp(String.raw`^${key}:[ \t]*['"]?([^'"\r\n]*?)['"]?[ \t]*$`, "m").exec(feed)?.[1] ??
    null;
  if (field("version") !== version)
    return `${name} is for version ${field("version")}, but the tag names ${version}`;
  if (field("path") !== installer)
    return `${name} names ${field("path")}, not the ${kind} ${installer}`;
  if (field("sha512") !== hash) return `${name} does not have the ${kind}'s SHA-512`;
  return null;
}

/** One file out of a `.tar.gz`, as `tar -czf … -C dir .` writes it, or null. */
export function readTarGzFile(archive, name) {
  const tar = gunzipSync(readFileSync(archive));
  const text = (at, length) => {
    const raw = tar.subarray(at, at + length);
    const end = raw.indexOf(0);
    return raw.subarray(0, end === -1 ? length : end).toString("utf8");
  };
  for (let at = 0; at + 512 <= tar.length;) {
    const path = text(at + 345, 155) ? `${text(at + 345, 155)}/${text(at, 100)}` : text(at, 100);
    if (!path) break;
    const size = parseInt(text(at + 124, 12).trim() || "0", 8);
    if (path.replace(/^\.\//, "") === name) return tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

/** The files a binding names, with their SHA-256, or a problem with it. */
function readBinding(name, value) {
  const files = value?.files;
  if (!files || typeof files !== "object" || Array.isArray(files))
    return { problem: `${name}.assets.json lists no files` };
  for (const [file, hash] of Object.entries(files))
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || basename(file) !== file)
      return { problem: `${name}.assets.json names ${file} without a SHA-256` };
  return { files };
}

/**
 * Checks `dir` and returns the checksum file's text and the release notes.
 * Throws with every problem at once. `notes` is the notes file's name when it
 * is kept in `dir`: an earlier run's notes are output, never input.
 */
export function prepareRelease({
  dir,
  revision,
  tag,
  signed = false,
  notes: notesName = null,
  changes = null,
  warnings = null,
  withoutMac = null,
}) {
  const version = tagVersion(tag);
  const problems = [];
  if (!version) problems.push(`tag ${tag} names no version (expected v1.2.3 or v1.2.3-rc.1)`);
  if (!/^[0-9a-f]{40}$/.test(revision)) problems.push(`revision ${revision} is not a commit`);

  const identities = [];
  const bindings = new Map();
  const files = [];
  let image;
  for (const entry of readdirSync(dir).sort()) {
    if (entry === SUMS || entry === notesName || !statSync(join(dir, entry)).isFile()) continue;
    const identity = IDENTITY.exec(entry);
    const binding = BINDING.exec(entry);
    let parsed;
    if (identity || binding || entry === IMAGE) {
      try {
        parsed = JSON.parse(readFileSync(join(dir, entry), "utf8"));
      } catch {
        problems.push(`${entry} is not readable JSON`);
        continue;
      }
    }
    if (entry === IMAGE) image = parsed;
    else if (identity) {
      const shape = manifestProblem(parsed);
      if (shape) problems.push(`${entry} ${shape}`);
      else identities.push([identity[1], parsed]);
    } else if (binding) {
      const read = readBinding(binding[1], parsed);
      if (read.problem) problems.push(read.problem);
      else bindings.set(binding[1], read.files);
    } else files.push(entry);
  }
  if (identities.length === 0) problems.push("no artifact identity (<artifact>.build.json) found");
  if (files.length === 0) problems.push("nothing to publish");
  if (version)
    for (const [name, identity] of identities) {
      const problem = identityProblem(name, identity, { revision, version });
      if (problem) problems.push(problem);
    }

  // Each file published is one a tested build staged, unchanged since.
  const known = new Map(identities);
  const boundTo = new Map();
  for (const [name, kinds] of Object.entries(PUBLISHED)) {
    const staged = bindings.get(name);
    if (name === "mac" && withoutMac) {
      if (staged || known.has(name))
        problems.push("a Mac build was staged, though the release was said to have none");
      continue;
    }
    if (!staged) {
      problems.push(`no ${kinds[0].kind} was staged (${name}.assets.json)`);
      continue;
    }
    if (!known.has(name)) problems.push(`${name}.assets.json has no ${name}.build.json beside it`);
    const names = Object.keys(staged);
    for (const { kind, file } of kinds) {
      const matching = names.filter((one) => file.test(one));
      if (matching.length !== 1)
        problems.push(
          `${name} must stage exactly one ${kind}, not ${matching.join(", ") || "none"}`,
        );
    }
    const other = names.filter((one) => !kinds.some(({ file }) => file.test(one)));
    if (other.length > 0)
      problems.push(`${name} staged ${other.join(", ")}, which no release publishes`);
    for (const file of names) boundTo.set(file, [name, staged[file]]);
  }
  for (const name of bindings.keys())
    if (!PUBLISHED[name]) problems.push(`${name}.assets.json stages files no release publishes`);
  for (const file of files) {
    const bound = boundTo.get(file);
    if (!bound) problems.push(`${file} was not staged by a tested build`);
    else if (sha256(join(dir, file)) !== bound[1])
      problems.push(`${file} is not the file ${bound[0]} staged: its SHA-256 differs`);
  }
  for (const [file, [name]] of boundTo)
    if (!files.includes(file)) problems.push(`${file}, staged by ${name}, is missing`);
  // The server archive carries its own identity; it must be the one tested.
  const server = known.get("server");
  for (const [file, [name]] of boundTo) {
    if (name !== "server" || !server || !files.includes(file)) continue;
    let carried = null;
    try {
      carried = JSON.parse(
        readTarGzFile(join(dir, file), "build.json")?.toString("utf8") ?? "null",
      );
    } catch {
      // Reported below.
    }
    if (carried?.revision !== server.revision || carried?.inputs !== server.inputs)
      problems.push(`${file} does not carry the server identity it was staged with`);
  }
  if (image === undefined) problems.push(`no container image was staged (${IMAGE})`);
  else if (version) {
    const problem = imageProblem(image, server, { revision, version });
    if (problem) problems.push(problem);
  }
  for (const { feed, artifact, kind } of FEEDS) {
    const offered = files.find((file) => PUBLISHED[artifact][0].file.test(file));
    if (!version || !offered || !files.includes(feed)) continue;
    const problem = feedProblem(readFileSync(join(dir, feed), "utf8"), {
      installer: offered,
      sha512: sha512(join(dir, offered)),
      version,
      name: feed,
      kind,
    });
    if (problem) problems.push(problem);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));

  const sums = files.map((file) => `${sha256(join(dir, file))}  ${file}`).join("\n") + "\n";
  const serverArchive = files.find((file) => PUBLISHED.server[0].file.test(file));
  const notes = [
    ...(warnings ? [beforeYouUpdate(warnings)].filter(Boolean) : []),
    ...(withoutMac
      ? [
          `**This release has no Mac app**, because GitHub had no Mac free to build it on. On a Mac, take [OwnBase ${withoutMac.tag}](${REPOSITORY}/releases/tag/${withoutMac.tag}), the newest version with one ([download](${withoutMac.url})). A later release brings the Mac app up to date.`,
          "",
        ]
      : []),
    ...(changes ? [whatChanged({ ...changes, tag })] : []),
    `Built and tested from ${revision}.`,
    "",
    "| Artifact | Version | Revision | Source inputs |",
    "| --- | --- | --- | --- |",
    ...identities.map(
      ([name, identity]) =>
        `| ${name} | ${identity.version} | \`${identity.revision.slice(0, 12)}\` | \`${identity.inputs}\` |`,
    ),
    `| image | ${image.build.version} | \`${image.build.revision.slice(0, 12)}\` | \`${image.build.inputs}\` |`,
    "",
    `The container image, for ${IMAGE_PLATFORMS.join(" and ")}, is \`${IMAGE_NAME}:${version}\`, with the digest \`${image.digest}\`:`,
    "",
    "```",
    `docker run -p 8543:8543 -v ownbase-data:/data ${IMAGE_NAME}@${image.digest}`,
    "```",
    "",
    `Without Docker, \`${serverArchive}\` runs the server on Node 24; [DEPLOYMENT.md](${REPOSITORY}/blob/main/docs/DEPLOYMENT.md#a-linux-server-with-systemd) says how to check it and run it as a service.`,
    "",
    "Diagnostics in the app, and `/api/server-info` on a server, report the same revision.",
    "",
    signed
      ? "The Windows installer is code-signed."
      : "The Windows installer is not code-signed, so Windows SmartScreen may warn before it runs; check its SHA-256 against `SHA256SUMS` first.",
    "",
    `${withoutMac ? `The Mac app in ${withoutMac.tag}` : "The Mac app"} is signed ad hoc, not with an Apple Developer ID, and is not notarized. The first time it opens, macOS stops it; allow it under System Settings → Privacy & Security → Open Anyway.`,
    "",
    "On Linux, make the AppImage runnable with `chmod +x OwnBase.AppImage`, then open it; it updates itself. It needs libfuse2 (`sudo apt install libfuse2t64` on Ubuntu). Ubuntu 24.04 and later refuse it the sandbox Chromium needs, so install the `.deb` there with `sudo apt install ./ownbase_*.deb`, which adds what it needs.",
    "",
    "SHA-256:",
    "",
    "```",
    sums.trimEnd(),
    "```",
    "",
  ].join("\n");
  return { sums, notes, files };
}

const REPOSITORY = "https://github.com/Blazeiscoding/OwnBase";

/**
 * A pull request's title as one line of Markdown. Titles are whatever their
 * authors typed: an unpaired backtick would turn the rest of the notes into
 * code, and GitHub notifies anyone named with an @ in a release's notes.
 */
function safeTitle(title) {
  const text = String(title).replace(/\s+/g, " ").trim();
  // Backslashes first, or one in the title would undo the escape after it.
  const prose = (part, ticks) =>
    part
      .replace(ticks ? /[\\|`]/g : /[\\|]/g, "\\$&")
      .replace(/(^|[^\w`.\\-])@([A-Za-z0-9][\w-]*)/g, "$1`@$2`");
  if ((text.match(/`/g) ?? []).length % 2 === 1) return prose(text, true);
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : prose(part, false)))
    .join("");
}

/**
 * The "What changed" section that opens a release's notes: the pull requests
 * merged since `previousTag`, by title, and a link to every commit between.
 */
export function whatChanged({ changes, previousTag, tag }) {
  const lines = changes.length
    ? changes.map(({ number, title }) => `- ${safeTitle(title)} (#${number})`)
    : [`Nothing changed in the app since ${previousTag}.`];
  return [
    "## What changed",
    "",
    ...lines,
    "",
    `Every commit: ${REPOSITORY}/compare/${previousTag}...${tag}`,
    "",
  ].join("\n");
}

/**
 * The "Before you update" section that opens a release's notes, or "" when
 * there is nothing to warn about: the database moving to a newer version,
 * which the release before cannot open, and each line a commit marked
 * `Before you update:` (scripts/release-warnings.mjs).
 */
export function beforeYouUpdate({ previousTag, schema = null, setup = [] }) {
  const lines = [
    ...(schema
      ? [
          `- This version moves the workspace database from version ${schema.from} to ${schema.to}. ${previousTag ? `OwnBase ${previousTag} and older` : "Older versions"} cannot open it afterwards, so take a backup before you update.`,
        ]
      : []),
    ...setup.map((line) => `- ${safeTitle(line)}`),
  ];
  return lines.length ? ["## Before you update", "", ...lines, ""].join("\n") : "";
}

/** Records the files a job staged for `artifact`, with their SHA-256, in `dir`. */
export function bindAssets(dir, artifact, paths) {
  const files = Object.fromEntries(paths.map((path) => [basename(path), sha256(path)]));
  writeFileSync(join(dir, `${artifact}.assets.json`), JSON.stringify({ files }, null, 2) + "\n");
  return files;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href && process.argv[2] === "bind") {
  const [, dir, artifact, ...paths] = process.argv.slice(2);
  if (!dir || !artifact || paths.length === 0) {
    console.error("usage: release-manifest.mjs bind <dir> <artifact> <file>...");
    process.exit(2);
  }
  console.log(
    JSON.stringify(
      bindAssets(
        resolve(dir),
        artifact,
        paths.map((p) => resolve(p)),
      ),
    ),
  );
} else if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [dir, ...rest] = process.argv.slice(2);
  const option = (name) => {
    const at = rest.indexOf(`--${name}`);
    return at === -1 ? undefined : rest[at + 1];
  };
  const revision = option("revision");
  const tag = option("tag");
  const notesPath = option("notes");
  const changesPath = option("changes");
  const warningsPath = option("warnings");
  const macPath = option("without-mac");
  if (!dir || !revision || !tag || !notesPath) {
    console.error(
      "usage: release-manifest.mjs <dir> --revision <sha> --tag <tag> --notes <file> [--signed] [--changes <file>] [--warnings <file>] [--without-mac <file>]",
    );
    process.exit(2);
  }
  try {
    const { sums, notes } = prepareRelease({
      dir: resolve(dir),
      revision,
      tag,
      signed: rest.includes("--signed"),
      notes: dirname(resolve(notesPath)) === resolve(dir) ? basename(notesPath) : null,
      changes: changesPath ? JSON.parse(readFileSync(resolve(changesPath), "utf8")) : null,
      warnings: warningsPath ? JSON.parse(readFileSync(resolve(warningsPath), "utf8")) : null,
      withoutMac: macPath ? JSON.parse(readFileSync(resolve(macPath), "utf8")) : null,
    });
    writeFileSync(join(resolve(dir), SUMS), sums);
    writeFileSync(resolve(notesPath), notes);
    process.stdout.write(sums);
  } catch (error) {
    console.error(`Not releasing:\n${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

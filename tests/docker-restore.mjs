// The image's backup and restore, the way DEPLOYMENT.md gives them for Docker,
// run on the image CI built (ownbase:local) with the compose file itself: a
// workspace with a message and a file is backed up, changed, restored over
// itself and then into a new volume, and the server started on each holds what
// the backup did. Then the newest published image writes a workspace, and this
// one has to start on it and read it, as an update would.
//
// The restore's commands are read from DEPLOYMENT.md, so the test and the
// steps people follow cannot drift apart. OWNBASE_PREVIOUS_IMAGE names another
// image to update from, such as one built from main where the registry cannot
// be reached; "none" leaves that part out.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const id = randomUUID().slice(0, 8);
const project = `ownbase-restore-${id}`;
// The compose file names the published image by its tag, OWNBASE_VERSION, so
// the image under test is given a tag of its own for the run.
const tag = `restore-test-${id}`;
const tested = `ghcr.io/blazeiscoding/ownbase:${tag}`;
const previous = process.env.OWNBASE_PREVIOUS_IMAGE || "ghcr.io/blazeiscoding/ownbase:latest";
const composeFile = fileURLToPath(new URL("../docker/docker-compose.yml", import.meta.url));
const deployment = readFileSync(new URL("../docs/DEPLOYMENT.md", import.meta.url), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "ownbase-restore-"));
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

// What a restore runs in its one-off container, as DEPLOYMENT.md has it.
const restoreScript = deployment.match(
  /docker compose run --rm --entrypoint sh ownbase -c '\n([\s\S]*?)'\n/,
)?.[1];
assert(restoreScript, "DEPLOYMENT.md has the Docker restore");
assert.match(restoreScript, /restore --from \/backups\/before-update/);

// An empty settings file, so a docker/.env on this machine changes nothing,
// and the port on any free one, so the run does not need 8543.
const envFile = join(scratch, "empty.env");
writeFileSync(envFile, "");
const portFile = join(scratch, "port.yml");
writeFileSync(portFile, 'services:\n  ownbase:\n    ports: !override ["127.0.0.1::8543"]\n');
const compose = (...args) =>
  execFileSync(
    "docker",
    ["compose", "-p", project, "-f", composeFile, "-f", portFile, "--env-file", envFile, ...args],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, OWNBASE_VERSION: tag },
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();

async function waitFor(check, label) {
  for (let n = 0; n < 150; n++) {
    if (await check().catch(() => false)) return;
    await delay(200);
  }
  throw new Error(`Timed out: ${label}`);
}

/** A server's API at `base`: JSON in and out, failing on any status but 2xx. */
function client(base) {
  return async function api(path, token, body, method = body ? "POST" : "GET") {
    const form = body instanceof FormData;
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body && !form ? { "content-type": "application/json" } : {}),
      },
      body: form ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    assert(response.ok, `${path}: ${response.status}`);
    return path.startsWith("/api/files/")
      ? Buffer.from(await response.arrayBuffer())
      : response.json();
  };
}

const FILE = Buffer.from("A file that has to come back whole.\n".repeat(64));

/** Claims the workspace, and posts a message and one with a file in #general. */
async function populate(api, logs) {
  const claimCode = logs().match(/Claim code: (\S+)/)?.[1];
  assert(claimCode, "server printed its claim code");
  const owner = await api("/api/auth/register", null, {
    handle: "owner",
    displayName: "Owner",
    password: "test-password",
    claimCode,
  });
  const { channels } = await api("/api/channels", owner.token);
  const general = channels.find((c) => c.name === "general").id;
  await api(`/api/channels/${general}/messages`, owner.token, { text: "Before the backup" });
  const form = new FormData();
  form.append("file", new Blob([FILE]), "kept.txt");
  const { file } = await api(`/api/channels/${general}/files`, owner.token, form);
  await api(`/api/channels/${general}/messages`, owner.token, {
    text: "With a file",
    fileIds: [file.id],
  });
  return { general, fileId: file.id };
}

/** Signs in as the owner and returns the texts in #general, newest first, and the file's bytes. */
async function read(api, { general, fileId }) {
  const { token } = await api("/api/auth/login", null, {
    handle: "owner",
    password: "test-password",
  });
  const { messages } = await api(`/api/channels/${general}/messages`, token);
  return { texts: messages.map((m) => m.text), file: await api(`/api/files/${fileId}`, token) };
}

async function composeServer() {
  const base = `http://${compose("port", "ownbase", "8543").split(/\r?\n/)[0]}`;
  await waitFor(async () => (await fetch(base + "/api/health")).ok, "the server in compose");
  return client(base);
}

/** The compose file's own recipe: stop, restore in a one-off container, start. */
function restore() {
  compose("run", "--rm", "--entrypoint", "sh", "ownbase", "-c", restoreScript);
}

const inData = (script) =>
  compose("run", "--rm", "--entrypoint", "sh", "ownbase", "-c", script).split("\n");

async function restoreWithCompose() {
  compose("up", "-d");
  const api = await composeServer();
  const world = await populate(api, () => compose("logs", "ownbase"));
  // The backup the way DEPLOYMENT.md takes one before an update.
  compose(
    "exec",
    "-T",
    "ownbase",
    "node",
    "ownbase-server.js",
    "backup",
    "--data",
    "/data",
    "--out",
    "/backups/before-update",
  );
  const { token } = await api("/api/auth/login", null, {
    handle: "owner",
    password: "test-password",
  });
  await api(`/api/channels/${world.general}/messages`, token, { text: "After the backup" });

  // Over the running workspace: what came after the backup is gone, the rest
  // is back, and the workspace it replaced is kept.
  compose("stop", "ownbase");
  restore();
  compose("start", "ownbase");
  let after = await read(await composeServer(), world);
  assert.deepEqual(after.texts.slice(0, 2), ["With a file", "Before the backup"]);
  assert(!after.texts.includes("After the backup"), "the restore put back the backup");
  assert(after.file.equals(FILE), "the file came back whole");
  const [replaced, ...rest] = inData(
    "ls -d /data/.replaced-*; ls -A /data; stat -c '%U %n' /data/workspace.db /data/files",
  );
  assert.match(replaced, /^\/data\/\.replaced-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/);
  assert(!rest.some((line) => line.startsWith(".restored")), `nothing left over: ${rest}`);
  assert.deepEqual(rest.slice(-2), ["ownbase /data/workspace.db", "ownbase /data/files"]);
  assert.deepEqual(inData(`ls ${replaced}/workspace.db`), [`${replaced}/workspace.db`]);

  // Into a new volume, as on a new machine: the same command, then up.
  compose("down");
  docker("volume", "rm", `${project}_ownbase-data`);
  restore();
  compose("up", "-d");
  after = await read(await composeServer(), world);
  assert.deepEqual(after.texts.slice(0, 2), ["With a file", "Before the backup"]);
  assert(after.file.equals(FILE), "the file came back whole in a new volume");
}

/** The newest published image writes a workspace; the image under test starts on it. */
async function updateFromPrevious() {
  if (previous === "none") return "left out (OWNBASE_PREVIOUS_IMAGE=none)";
  if (previous.startsWith("ghcr.io/")) docker("pull", "--quiet", previous);
  const volume = `${project}-previous`;
  const run = (image) =>
    docker(
      "run",
      "-d",
      "--name",
      `${project}-${image === previous ? "previous" : "next"}`,
      "-p",
      "127.0.0.1::8543",
      "-v",
      `${volume}:/data`,
      image,
    );
  const start = async (image) => {
    const container = run(image);
    const base = `http://${docker("port", container, "8543/tcp").split(/\r?\n/)[0]}`;
    await waitFor(async () => (await fetch(base + "/api/health")).ok, `${image} on the volume`);
    const api = client(base);
    return { container, api, version: (await api("/api/server-info")).serverVersion };
  };
  try {
    const old = await start(previous);
    const world = await populate(old.api, () => docker("logs", old.container));
    docker("stop", old.container);
    const next = await start(tested);
    const after = await read(next.api, world);
    assert.deepEqual(after.texts.slice(0, 2), ["With a file", "Before the backup"]);
    assert(after.file.equals(FILE), "the file written by the previous image reads back");
    return `${previous} (${old.version}) to this image (${next.version})`;
  } finally {
    for (const name of ["previous", "next"])
      try {
        docker("rm", "-f", `${project}-${name}`);
      } catch {}
    try {
      docker("volume", "rm", volume);
    } catch {}
  }
}

const began = Date.now();
try {
  docker("tag", "ownbase:local", tested);
  await restoreWithCompose();
  const update = await updateFromPrevious();
  console.log(
    JSON.stringify(
      {
        status: "passed",
        restored: ["over the running workspace", "into a new volume"],
        update,
        seconds: Math.round((Date.now() - began) / 1000),
      },
      null,
      2,
    ),
  );
} catch (err) {
  try {
    console.error(compose("logs", "--tail", "20", "ownbase"));
  } catch {}
  throw err;
} finally {
  // Only this run's project, its volumes and its tag are removed.
  try {
    compose("down", "-v");
  } catch {}
  try {
    docker("rmi", tested);
  } catch {}
  rmSync(scratch, { recursive: true, force: true });
}

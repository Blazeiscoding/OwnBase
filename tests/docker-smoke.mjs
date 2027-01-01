import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const name = `ownbase-test-${randomUUID()}`;
const volume = `${name}-data`;
const backups = `${name}-backups`;
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const sockets = [];
let base;
async function waitFor(check, label) {
  for (let n = 0; n < 100; n++) {
    if (await check().catch(() => false)) return;
    await delay(200);
  }
  throw new Error(`Timed out: ${label}`);
}
async function api(path, token, body, method = body ? "POST" : "GET") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
// Compose hands the server its ICE servers under their OwnBase name. A
// value still set under the previous name has to arrive, rather than the
// default being passed in its place. A TURN relay's addresses and secret, and
// a Cloudflare TURN key, are passed as set, and empty, meaning no relay, when
// they are not.
const composeFile = fileURLToPath(new URL("../docker/docker-compose.yml", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "ownbase-compose-"));
try {
  // An empty settings file, so a docker/.env on this machine changes nothing.
  const envFile = join(scratch, "empty.env");
  writeFileSync(envFile, "");
  const composed = (settings) => {
    const env = { ...process.env, ...settings };
    for (const key of [
      "OWNBASE_LOG_LEVEL",
      "OWNBASE_ICE_SERVERS",
      "OWNBASE_TURN_URLS",
      "OWNBASE_TURN_SECRET",
      "OWNBASE_CLOUDFLARE_TURN_KEY_ID",
      "OWNBASE_CLOUDFLARE_TURN_API_TOKEN",
    ])
      if (!(key in settings)) delete env[key];
    const config = execFileSync(
      "docker",
      ["compose", "-f", composeFile, "--env-file", envFile, "config", "--format", "json"],
      { encoding: "utf8", windowsHide: true, env },
    );
    return JSON.parse(config).services.ownbase;
  };
  // Published on this machine only, behind a proxy, with nothing writable but
  // the two volumes and /tmp, as the container below runs.
  const service = composed({});
  assert.deepEqual(
    service.ports.map((port) => [port.host_ip, port.published, port.target]),
    [["127.0.0.1", "8543", 8543]],
  );
  assert.equal(service.read_only, true);
  assert.deepEqual(service.tmpfs, ["/tmp:size=256m"]);
  // It only pulls: an image it cannot pull is an error, not a build from
  // whatever folder is above the file. compose.build.yml adds the build.
  assert.equal(service.build, undefined);
  assert.deepEqual(
    service.volumes.map((volume) => volume.target),
    ["/data", "/backups"],
  );
  const stun = (host) => JSON.stringify([{ urls: `stun:${host}:3478` }]);
  // What is not set arrives empty: no relay, and the default log level.
  const unset = {
    OWNBASE_LOG_LEVEL: "",
    OWNBASE_TURN_URLS: "",
    OWNBASE_TURN_SECRET: "",
    OWNBASE_CLOUDFLARE_TURN_KEY_ID: "",
    OWNBASE_CLOUDFLARE_TURN_API_TOKEN: "",
  };
  assert.deepEqual(composed({}).environment, { OWNBASE_ICE_SERVERS: "[]", ...unset });
  assert.deepEqual(composed({ OWNBASE_ICE_SERVERS: stun("new.example.org") }).environment, {
    OWNBASE_ICE_SERVERS: stun("new.example.org"),
    ...unset,
  });
  assert.equal(composed({ OWNBASE_LOG_LEVEL: "warn" }).environment.OWNBASE_LOG_LEVEL, "warn");
  const relay = {
    OWNBASE_CLOUDFLARE_TURN_KEY_ID: "turn-key-id",
    OWNBASE_CLOUDFLARE_TURN_API_TOKEN: "turn-key-token",
  };
  assert.deepEqual(composed(relay).environment, {
    OWNBASE_ICE_SERVERS: "[]",
    ...unset,
    ...relay,
  });
  const ownRelay = {
    OWNBASE_TURN_URLS: "turn:turn.example.org:3478",
    OWNBASE_TURN_SECRET: "a-secret-shared-with-coturn",
  };
  assert.deepEqual(composed(ownRelay).environment, {
    OWNBASE_ICE_SERVERS: "[]",
    ...unset,
    ...ownRelay,
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// The account a bind mount has to belong to, as DEPLOYMENT.md tells people to look it up.
console.log(`image runs as ${docker("run", "--rm", "--entrypoint", "id", "ownbase:local")}`);

try {
  docker("volume", "create", volume);
  docker("volume", "create", backups);
  docker(
    "run",
    "-d",
    "--name",
    name,
    "--memory",
    "256m",
    "--cpus",
    "1",
    "--init",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp:size=256m",
    // The image's own health check, asked every 2 s rather than 30.
    "--health-interval",
    "2s",
    // A release image tested here looks for no newer release.
    "-e",
    "OWNBASE_RELEASE_CHECK=off",
    "-p",
    "127.0.0.1::8543",
    "-v",
    `${volume}:/data`,
    "-v",
    `${backups}:/backups`,
    "ownbase:local",
    "--name",
    "Docker Smoke",
    "--invite-only",
    // This measures what the container does under load: 300 messages fanned
    // out to 20 sockets. Deliberate load is indistinguishable from abuse to
    // the limiter, which is the point of it.
    "--no-rate-limits",
  );
  base = `http://${docker("port", name, "8543/tcp").split(/\r?\n/)[0]}`;
  await waitFor(async () => (await fetch(base + "/api/health")).ok, "healthy server");
  // Docker's status comes from the image's HEALTHCHECK, busybox's wget.
  await waitFor(
    async () => docker("inspect", "--format", "{{.State.Health.Status}}", name) === "healthy",
    "Docker's health check",
  );
  assert.notEqual(docker("exec", name, "id", "-u"), "0");
  // The image says which source it was built from (IMP-08).
  const info = await (await fetch(base + "/api/server-info")).json();
  assert.match(info.build?.revision ?? "", /^([0-9a-f]{40}|unknown)$/);
  // A release names the commit it tests, and the image has to be built from it.
  if (process.env.OWNBASE_EXPECT_REVISION)
    assert.equal(info.build?.revision, process.env.OWNBASE_EXPECT_REVISION);
  // The source label is what links the package on GitHub to the repository.
  const labels = JSON.parse(
    docker("image", "inspect", "ownbase:local", "--format", "{{json .Config.Labels}}"),
  );
  assert.equal(
    labels["org.opencontainers.image.source"],
    "https://github.com/Blazeiscoding/OwnBase",
  );
  assert.equal(labels["org.opencontainers.image.revision"], info.build?.revision);
  // What the bundle holds from npm, where a scanner finds it, and those
  // packages' license texts beside it (apps/server-cli/scripts/third-party.mjs).
  const sbom = JSON.parse(docker("exec", name, "cat", "/app/ownbase-server.cdx.json"));
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert(sbom.components.length > 50, `${sbom.components.length} packages in the SBOM`);
  assert(sbom.components.every((component) => component.purl?.startsWith("pkg:npm/")));
  assert(sbom.components.some((component) => component.name === "fastify"));
  const licenses = docker("exec", name, "cat", "/app/THIRD-PARTY-LICENSES.txt");
  assert.match(licenses, new RegExp(`bundles these ${sbom.components.length} npm packages`));
  const page = await (await fetch(base)).text();
  assert.match(page, /<div id="root">/);
  // The image keeps the client's compressed copies (REV-13): the entry script
  // arrives as Brotli, decodes to the same script, and is cached by its name.
  // The module is the app; the classic script before it only puts the theme on the page.
  const entry = new URL(page.match(/<script type="module"[^>]+src="([^"]+)"/)[1], base);
  const compressed = await fetch(entry, { headers: { "accept-encoding": "br" } });
  const plain = await fetch(entry, { headers: { "accept-encoding": "identity" } });
  assert.equal(compressed.headers.get("content-encoding"), "br");
  assert.equal(plain.headers.get("content-encoding"), null);
  assert.equal(compressed.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(await compressed.text(), await plain.text());
  const idle = docker("stats", "--no-stream", "--format", "{{.MemUsage}}", name);
  // Published ports reach the server through Docker's bridge, so claim the
  // workspace with the same startup secret a remote administrator needs.
  const claimCode = docker("logs", name).match(/Claim code: (\S+)/)?.[1];
  assert(claimCode, "server printed its initial workspace claim code");
  const owner = await api("/api/auth/register", null, {
    handle: "owner",
    displayName: "Owner",
    password: "test-password",
    claimCode,
  });
  const invite = await api("/api/invites", owner.token, { maxUses: 1 });
  const guest = await api("/api/auth/register", null, {
    handle: "guest",
    displayName: "Guest",
    password: "test-password",
    inviteCode: invite.invite.code,
  });
  await api(`/api/friends/${guest.user.id}`, owner.token, undefined, "POST");
  await api(`/api/friends/${owner.user.id}`, guest.token, undefined, "PUT");
  const { channels } = await api("/api/channels", owner.token);
  const channel = channels.find((c) => c.name === "general");
  const received = Array(20).fill(0);
  await Promise.all(
    received.map(
      (_, index) =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(base.replace("http", "ws") + "/ws");
          sockets.push(ws);
          ws.onopen = () =>
            ws.send(
              JSON.stringify({
                type: "hello",
                token: guest.token,
                lastSeq: null,
                protocolVersion: 2,
              }),
            );
          ws.onerror = reject;
          ws.onmessage = ({ data }) => {
            const frame = JSON.parse(data);
            if (frame.type === "ready") resolve();
            if (frame.type === "event" && frame.envelope.event.type === "message.created")
              received[index]++;
          };
        }),
    ),
  );
  const timings = [];
  for (let i = 0; i < 300; i++) {
    const started = performance.now();
    await api(`/api/channels/${channel.id}/messages`, owner.token, {
      text: `Load message ${i}`,
      nonce: `smoke-${i}`,
    });
    timings.push(performance.now() - started);
  }
  await waitFor(async () => received.every((n) => n === 300), "all 6,000 message deliveries");
  const loaded = docker("stats", "--no-stream", "--format", "{{.MemUsage}}", name);
  for (const ws of sockets) ws.close();
  docker("restart", name);
  base = `http://${docker("port", name, "8543/tcp").split(/\r?\n/)[0]}`;
  await waitFor(async () => (await fetch(base + "/api/health")).ok, "restart");
  const login = await api("/api/auth/login", null, { handle: "owner", password: "test-password" });
  assert.equal((await api("/api/friends", login.token)).friends[0].status, "accepted");
  assert.equal(
    (await api(`/api/channels/${channel.id}/messages`, login.token)).messages[0].text,
    "Load message 299",
  );
  // A backup taken inside the running container into the backups volume, as
  // DEPLOYMENT.md's Docker recipe does: the image's /backups is the server's to
  // write, so a named volume mounted there is too.
  const server = ["exec", name, "node", "ownbase-server.js"];
  docker(...server, "backup", "--data", "/data", "--out", "/backups/smoke");
  assert.match(docker(...server, "verify-backup", "--from", "/backups/smoke"), /is intact/);
  timings.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        status: "passed",
        sockets: 20,
        messages: 300,
        deliveries: 6000,
        cpuLimit: 1,
        memoryLimitMiB: 256,
        idleMemory: idle,
        afterLoadMemory: loaded,
        postLatencyP50Ms: +timings[150].toFixed(2),
        postLatencyP95Ms: +timings[285].toFixed(2),
        restartPersistence: true,
      },
      null,
      2,
    ),
  );
} catch (err) {
  console.error(docker("logs", "--tail", "12", name));
  throw err;
} finally {
  for (const ws of sockets) ws.close();
  // Only this run's randomly named container and disposable volume are removed.
  try {
    docker("rm", "-f", name);
  } catch {}
  for (const each of [volume, backups])
    try {
      docker("volume", "rm", each);
    } catch {}
}

/**
 * What telling everyone costs the server, by what is told. The server runs in
 * a process of its own (measure-fanout-server.mts) with `--people` devices
 * connected to it, one a person; #general has everyone, and each is in
 * `--joined` of the other public channels. For `--seconds` they act as in a
 * busy hour: a message every two minutes each, typed first, and reactions,
 * reads, going idle and reconnecting (`PER_MINUTE`). The times are drawn
 * before the run from a fixed seed, so two builds are asked for the same.
 *
 * It says how many frames each kind of event came to, how many writes carried
 * them, the CPU and event loop the server used, and how long a message took
 * to reach a device, an answer to come and a device to connect. With --herd
 * nobody acts: every connection drops and all come back within two seconds,
 * as after a restart. Compare builds by alternating several runs of each: the
 * CPU a run uses varies by a tenth or more on a busy machine.
 *
 *   pnpm --filter @ownbase/server exec tsx ../../scripts/measure-fanout.mts \
 *     [--people=200] [--channels=41] [--joined=8] [--seconds=20] [--rate=1] \
 *     [--only=typing,idle] [--herd] [--profile=server.cpuprofile] [--json]
 */
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Agent, request as httpRequest } from "node:http";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect as netConnect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTOCOL_VERSION } from "../packages/protocol/src/index.js";

const text = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const arg = (name: string, fallback: number) => Number(text(name) ?? fallback);
const people = arg("people", 200);
const channels = arg("channels", 41);
const joined = arg("joined", 8);
const seconds = arg("seconds", 20);
const rate = arg("rate", 1);
const only = text("only")?.split(",") ?? null;
const profile = text("profile") ?? null;
/** Instead of a busy hour: everyone's connection drops, and all come back at once. */
const herd = process.argv.includes("--herd");
/** How often each person does each thing, a minute, in a busy hour. */
const PER_MINUTE = {
  /** A message, said to be typed three times on the way. */
  post: 0.5,
  typing: 1.5,
  react: 0.2,
  read: 1,
  history: 0.5,
  idle: 0.1,
  reconnect: 0.05,
};

let state = 7;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dir = realpathSync(mkdtempSync(join(tmpdir(), "ownbase-fanout-")));
const child = fork(
  fileURLToPath(new URL("./measure-fanout-server.mts", import.meta.url)),
  [join(dir, "w")],
  {
    execArgv: process.execArgv,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  },
);
const replies: ((m: any) => void)[] = [];
child.on("message", (m) => replies.shift()?.(m));
const next = () => new Promise<any>((r) => replies.push(r));
const ask = (m: object) => {
  const p = next();
  child.send(m);
  return p;
};
try {
  const { port } = await next();
  const seeded = await ask({ type: "seed", people, channels, joined });
  const { tokens, channels: ids } = seeded as { tokens: string[]; channels: string[] };
  const joinedBy = seeded.joined as number[][];

  /** A masked client text frame. */
  const frame = (message: object, opcode = 0x81) => {
    const body = Buffer.from(JSON.stringify(message));
    const mask = randomBytes(4);
    const head =
      body.length < 126
        ? Buffer.from([opcode, 0x80 | body.length])
        : Buffer.from([opcode, 0x80 | 126, body.length >> 8, body.length & 255]);
    for (let i = 0; i < body.length; i++) body[i]! ^= mask[i & 3]!;
    return Buffer.concat([head, mask, body]);
  };
  const PONG = Buffer.from([0x8a, 0x80, 0, 0, 0, 0]);
  /** Devices that read and drop what they get, so this process costs little. */
  const devices: Socket[] = [];
  const joins: number[] = [];
  let refused = 0;
  /** Like a client, tries again after a wait when the server is too busy to take it. */
  const connect = (p: number, at = performance.now()): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const socket = netConnect(port, "127.0.0.1");
      socket.setNoDelay(true);
      let up = false;
      let joined = false;
      let bytes = 0;
      const timer = setTimeout(() => reject(new Error(`person ${p} not in`)), 20_000);
      socket.on("data", (data) => {
        bytes += data.length;
        if (!up) {
          if (!String(data.subarray(0, 12)).includes("101")) return reject(new Error(String(data)));
          up = true;
          socket.write(
            frame({
              type: "hello",
              token: tokens[p],
              lastSeq: null,
              protocolVersion: PROTOCOL_VERSION,
            }),
          );
        } else if (!joined && bytes > 1000) {
          joined = true;
          clearTimeout(timer);
          joins.push(performance.now() - at);
          resolve();
        }
      });
      socket.on("error", () => {
        if (up) return;
        clearTimeout(timer);
        refused++;
        void sleep(500 + random() * 1000)
          .then(() => connect(p, at))
          .then(resolve, reject);
      });
      socket.on("connect", () =>
        socket.write(
          `GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n\r\n`,
        ),
      );
      devices[p] = socket;
    });
  for (let p = 0; p < people; p += 20)
    await Promise.all(Array.from({ length: Math.min(20, people - p) }, (_, i) => connect(p + i)));
  const pongs = setInterval(() => devices.forEach((d) => d.writable && d.write(PONG)), 10_000);

  /** A real client, on whom delivery is timed. */
  const waiting = new Map<string, number>();
  const latencies: number[] = [];
  const watcher = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve) => {
    watcher.onopen = () =>
      watcher.send(
        JSON.stringify({
          type: "hello",
          token: tokens[people - 1],
          lastSeq: null,
          protocolVersion: PROTOCOL_VERSION,
        }),
      );
    watcher.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "synced") resolve();
      const words = m.envelope?.event.message?.text;
      const at = words && waiting.get(words);
      if (at) {
        latencies.push(performance.now() - at);
        waiting.delete(words);
      }
    };
  });

  const agent = new Agent({ keepAlive: true, maxSockets: 64 });
  let failed = 0;
  const answers: number[] = [];
  const call = (p: number, method: string, path: string, body?: unknown) =>
    new Promise<any>((resolve) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const at = performance.now();
      const req = httpRequest(
        {
          port,
          host: "127.0.0.1",
          agent,
          method,
          path,
          headers: {
            authorization: `Bearer ${tokens[p]}`,
            ...(data
              ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) }
              : {}),
          },
        },
        (res) => {
          let out = "";
          res.setEncoding("utf8").on("data", (d) => (out += d));
          res.on("end", () => {
            answers.push(performance.now() - at);
            if (res.statusCode! >= 400 && failed++ < 3)
              console.error(method, path, res.statusCode, out.slice(0, 200));
            resolve(out ? JSON.parse(out) : null);
          });
        },
      );
      req.on("error", (e) => (failed++, console.error(e.message), resolve(null)));
      req.end(data);
    });
  /** One of a person's conversations: 10% #general, 60% another channel, 30% a direct one. */
  const place = (p: number) => {
    const roll = random();
    if (roll < 0.1) return ids[0]!;
    const mine = joinedBy[p]!;
    if (roll < 0.7) return ids[mine[1 + Math.floor(random() * (mine.length - 1))]!]!;
    return ids[channels + Math.floor(p / 2)] ?? ids[0]!;
  };
  const recent: { id: string; channelId: string; p: number }[] = [];
  const idle = new Set<number>();
  let serial = 0;
  const WORDS =
    "the release plan needs one more look before friday and the budget is not settled yet either";
  const actions: Record<keyof typeof PER_MINUTE, (p: number) => unknown> = {
    async post(p) {
      const channelId = place(p);
      const words = `${WORDS.slice(0, 20 + Math.floor(random() * 70))} #${serial++}`;
      if (channelId !== ids[channels + Math.floor(p / 2)]) waiting.set(words, performance.now());
      const answer = await call(p, "POST", `/api/channels/${channelId}/messages`, { text: words });
      if (answer?.message) recent.push({ id: answer.message.id, channelId, p });
      if (recent.length > 200) recent.shift();
    },
    typing: (p) => devices[p]!.write(frame({ type: "typing", channelId: place(p) })),
    react(p) {
      const m = recent[Math.floor(random() * recent.length)];
      if (m)
        return call(
          m.p,
          "PUT",
          `/api/messages/${m.id}/reactions/${encodeURIComponent(random() < 0.5 ? "👍" : "🎉")}`,
        );
    },
    read: (p) => call(p, "POST", `/api/channels/${place(p)}/read`, { seq: 1 }),
    history: (p) => call(p, "GET", `/api/channels/${place(p)}/messages?limit=50`),
    idle(p) {
      const now = !idle.delete(p);
      if (now) idle.add(p);
      devices[p]!.write(frame({ type: "idle", idle: now }));
    },
    async reconnect(p) {
      devices[p]!.destroy();
      await sleep(500);
      await connect(p);
    },
  };
  await call(0, "GET", "/api/me");
  await sleep(500);
  await ask({ type: "begin", profile });
  const kinds = (Object.keys(PER_MINUTE) as (keyof typeof PER_MINUTE)[]).filter(
    (k) => !only || only.includes(k),
  );
  // Every action's time is drawn before the run, so a slow server is still asked for as much.
  const plan: { at: number; kind: keyof typeof PER_MINUTE; p: number }[] = [];
  for (const kind of kinds) {
    const perMs = (PER_MINUTE[kind] * people * rate) / 60_000;
    for (
      let at = -Math.log(1 - random()) / perMs;
      at < seconds * 1000;
      at += -Math.log(1 - random()) / perMs
    )
      plan.push({ at, kind, p: Math.floor(random() * (people - 2)) });
  }
  plan.sort((a, b) => a.at - b.at);
  const start = performance.now();
  joins.length = 0;
  refused = 0;
  let back = 0;
  if (herd) {
    plan.length = 0;
    for (const d of devices) d.destroy();
    await sleep(1000);
    const from = performance.now();
    await Promise.all(
      Array.from({ length: people }, async (_, p) => {
        await sleep(random() * 2000);
        await connect(p);
      }),
    );
    back = performance.now() - from;
    await sleep(500);
  }
  for (const step of plan) {
    const wait = step.at - (performance.now() - start);
    if (wait > 1) await sleep(wait);
    void actions[step.kind](step.p);
  }
  await sleep(300);
  const ended = await ask({ type: "end" });
  clearInterval(pongs);
  watcher.close();
  const q = (values: number[], p: number) =>
    +(
      [...values].sort((a, b) => a - b)[
        Math.min(values.length - 1, Math.floor(values.length * p))
      ] ?? 0
    ).toFixed(1);
  const total = Object.values(ended.sent as Record<string, { frames: number }>).reduce(
    (n, e) => n + e.frames,
    0,
  );
  const row = {
    people,
    only,
    actions: plan.length,
    failed,
    cpuMsPerS: +ended.cpuMsPerS.toFixed(1),
    userMsPerS: +ended.userMsPerS.toFixed(1),
    elu: +ended.elu.toFixed(3),
    framesPerS: Math.round(total / ended.seconds),
    writesPerS: Math.round(ended.writesPerS),
    deliver: {
      n: latencies.length,
      lost: waiting.size,
      p50: q(latencies, 0.5),
      p99: q(latencies, 0.99),
    },
    joins: { n: joins.length, p50: q(joins, 0.5), p99: q(joins, 0.99) },
    ...(herd
      ? {
          cpuMs: Math.round(ended.cpuMsPerS * ended.seconds),
          writes: Math.round(ended.writesPerS * ended.seconds),
          frames: total,
          backMs: Math.round(back),
          refused,
        }
      : {}),
    answer: { n: answers.length, p50: q(answers, 0.5), p99: q(answers, 0.99) },
    sent: Object.fromEntries(
      Object.entries(ended.sent as Record<string, any>)
        .sort((a, b) => b[1].frames - a[1].frames)
        .map(([k, e]) => [
          k,
          `${e.fanOuts}x -> ${e.frames} (${((100 * e.frames) / total).toFixed(1)}%), ${Math.round(e.bytes / Math.max(1, e.frames))} B`,
        ]),
    ),
  };
  console.log(process.argv.includes("--json") ? JSON.stringify(row) : row);
  for (const d of devices) d.destroy();
} finally {
  if (child.connected) child.send({ type: "stop" });
  await new Promise((r) => (child.exitCode !== null ? r(0) : child.once("exit", r)));
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);

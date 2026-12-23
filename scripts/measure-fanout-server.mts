/**
 * The server side of measure-fanout.mts, in a process of its own so its CPU
 * is the server's alone. Seeds people, sessions and channels straight into
 * the store, and between `begin` and `end` counts what the gateway sent, by
 * type, and the CPU it took; with --profile, where that CPU went.
 */
import { Session } from "node:inspector/promises";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { hashToken } from "../packages/server/src/auth.js";
import { createWorkspaceServer } from "../packages/server/src/index.js";

type Request =
  | { type: "seed"; people: number; channels: number; joined: number }
  | { type: "begin"; profile: string | null }
  | { type: "end" }
  | { type: "stop" };

const dataDir = process.argv[2];
if (!dataDir || !process.send) throw new Error("started by measure-fanout.mts with a data folder");
const send = (message: unknown) => process.send!(message);
const server = await createWorkspaceServer({
  dataDir,
  host: "127.0.0.1",
  port: 0,
  mdns: false,
  logger: false,
  rateLimits: false,
});

/** Fan-outs and frames by what was sent, since `begin`. */
let sent = new Map<string, { fanOuts: number; frames: number; bytes: number }>();
let writes = 0;
type Frame = { type: string; event?: { type: string }; envelope?: { event: { type: string } } };
const gateway = server.gateway as unknown as {
  fanOut(msg: Frame, ...rest: unknown[]): void;
  sendRaw(ws: unknown, frame: string | Buffer, ...rest: unknown[]): void;
  flush(): void;
  held: Set<unknown>;
};
let kind = "other";
const entry = () => {
  let e = sent.get(kind);
  if (!e) sent.set(kind, (e = { fanOuts: 0, frames: 0, bytes: 0 }));
  return e;
};
const fanOut = gateway.fanOut.bind(gateway);
gateway.fanOut = (msg, ...rest) => {
  const before = kind;
  kind = msg.event?.type ?? msg.envelope?.event.type ?? msg.type;
  entry().fanOuts++;
  fanOut(msg, ...rest);
  kind = before;
};
const sendRaw = gateway.sendRaw.bind(gateway);
gateway.sendRaw = (ws, frame, ...rest) => {
  const e = entry();
  e.frames++;
  e.bytes += frame.length;
  sendRaw(ws, frame, ...rest);
};
const flush = gateway.flush.bind(gateway);
gateway.flush = () => {
  writes += gateway.held.size;
  flush();
};

let cpu = process.cpuUsage();
let elu = performance.eventLoopUtilization();
let started = performance.now();
let inspector: Session | null = null;
let profileTo: string | null = null;

const answer = async (request: Request) => {
  if (request.type === "seed") {
    const store = server.store;
    const tokens: string[] = [];
    const ids: string[] = [];
    const channels: string[] = [];
    const joined: number[][] = [];
    store.transaction(() => {
      for (let p = 0; p < request.people; p++) {
        const user = store.people.create({
          handle: `person-${p}`,
          displayName: `Person ${p}`,
          passwordHash: "",
          salt: "",
          role: p === 0 ? "owner" : "member",
        });
        const token = `token-${p}-${"x".repeat(24)}`;
        store.accounts.createSession(hashToken(token), user.id);
        ids.push(user.id);
        tokens.push(token);
      }
      // #general has everyone; person p is in `joined` of the others, starting
      // at the one their number gives, so all are about as big.
      const others = request.channels - 1;
      for (let c = 0; c < request.channels; c++) {
        const members = ids.filter(
          (_, p) => c === 0 || (c - 1 + others - (p % others)) % others < request.joined,
        );
        channels.push(
          store.channels.create({
            type: "public",
            name: `channel-${c}`,
            creatorId: ids[0]!,
            memberIds: members,
          }).id,
        );
        for (const id of members) (joined[ids.indexOf(id)] ??= []).push(c);
      }
      for (let p = 0; p + 1 < request.people; p += 2)
        channels.push(
          store.channels.create({
            type: "dm",
            creatorId: ids[p]!,
            memberIds: [ids[p]!, ids[p + 1]!],
            dmKey: [ids[p]!, ids[p + 1]!].sort().join(":"),
          }).id,
        );
    });
    send({ type: "seeded", tokens, ids, channels, joined });
  } else if (request.type === "begin") {
    profileTo = request.profile;
    if (profileTo) {
      inspector = new Session();
      inspector.connect();
      await inspector.post("Profiler.enable");
      await inspector.post("Profiler.setSamplingInterval", { interval: 500 });
      await inspector.post("Profiler.start");
    }
    sent = new Map();
    writes = 0;
    cpu = process.cpuUsage();
    elu = performance.eventLoopUtilization();
    started = performance.now();
    send({ type: "begun" });
  } else if (request.type === "end") {
    const seconds = (performance.now() - started) / 1000;
    const used = process.cpuUsage(cpu);
    const loop = performance.eventLoopUtilization(elu);
    const out = {
      type: "ended",
      seconds,
      cpuMsPerS: (used.user + used.system) / 1000 / seconds,
      userMsPerS: used.user / 1000 / seconds,
      elu: loop.utilization,
      writesPerS: writes / seconds,
      sent: Object.fromEntries(sent),
    };
    if (inspector && profileTo) {
      const { profile } = await inspector.post("Profiler.stop");
      writeFileSync(profileTo, JSON.stringify(profile));
      inspector.disconnect();
      inspector = null;
    }
    send(out);
  } else if (request.type === "stop") {
    await server.stop();
    process.exit(0);
  }
};
process.on("message", (request: Request) => void answer(request));
send({ type: "ready", port: server.port });

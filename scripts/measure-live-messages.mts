/**
 * What each new message costs the client that hears it, in a large
 * workspace. Seeds `--members` accounts (2,000 by default) and `--channels`
 * public channels (300) of `--history` messages (20), each member in
 * `--joined` of them (30). Then it signs one member in through client-core,
 * as the web and desktop apps do, has them look at `--visited` of their
 * channels (1) and stay in the last, and has another member post `--posts`
 * messages (1,500) into that channel and then as many into a channel the
 * first has joined but not opened.
 *
 * It times how long the client's socket handler runs for each message, in
 * blocks of 250, so what changes once the open channel reaches its cap of
 * 300 held messages shows: from then on each new message lets the oldest go.
 * The handler is client-core alone; what React then draws is not counted.
 * Run with the server package's tsx:
 *
 *   pnpm --filter @ownbase/server exec tsx ../../scripts/measure-live-messages.mts \
 *     [--members=2000] [--channels=300] [--joined=30] [--history=20] [--visited=1] \
 *     [--posts=1500]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Api, WorkspaceClient } from "../packages/client-core/src/index.js";
import { endpoints } from "../packages/protocol/src/index.js";
import { addSqlFunctions } from "../packages/server/src/db.js";
import { createWorkspaceServer } from "../packages/server/src/index.js";

const arg = (name: string, fallback: number) =>
  Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const members = arg("members", 2000);
const channels = arg("channels", 300);
const joined = Math.min(arg("joined", 30), channels);
const posts = arg("posts", 1500);
const history = arg("history", 20);
const visited = Math.min(arg("visited", 1), joined);
const BLOCK = 250;

// Times every socket handler the client sets, which is where an event is applied.
let handlerMs = 0;
let handled = 0;
const Real = globalThis.WebSocket;
class TimedWebSocket extends Real {
  override set onmessage(handler: ((event: MessageEvent) => unknown) | null) {
    super.onmessage = handler
      ? (event: MessageEvent) => {
          const started = performance.now();
          try {
            return handler.call(this, event);
          } finally {
            handlerMs += performance.now() - started;
            handled++;
          }
        }
      : null;
  }
  override get onmessage() {
    return super.onmessage;
  }
}
globalThis.WebSocket = TimedWebSocket;

const uid = (n: number) => `U${String(n).padStart(6, "0")}`;
const cid = (n: number) => `C${String(n).padStart(6, "0")}`;
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const dir = mkdtempSync(join(tmpdir(), "ownbase-live-"));
const server = await createWorkspaceServer({
  dataDir: dir,
  host: "127.0.0.1",
  port: 0,
  mdns: false,
  logger: false,
  rateLimits: false,
});
let client: WorkspaceClient | undefined;
try {
  const base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const reader = await api.call(endpoints.register, {
    body: {
      handle: "reader",
      displayName: "Reader",
      password: "password123",
    },
  });
  const poster = await api.call(endpoints.register, {
    body: {
      handle: "poster",
      displayName: "Poster",
      password: "password123",
    },
  });

  // ---- seed, through a second connection; WAL lets the server see it ----
  const db = addSqlFunctions(new DatabaseSync(join(dir, "workspace.db")));
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("BEGIN");
  const addUser = db.prepare(
    `INSERT INTO users (id, handle, display_name, password_hash, salt, created_at, status_text)
     VALUES (?, ?, ?, '', '', 0, ?)`,
  );
  const addChannel = db.prepare(
    `INSERT INTO channels (id, type, name, topic, creator_id, dm_key, last_msg_seq, created_at)
     VALUES (?, 'public', ?, '', ?, NULL, 0, 0)`,
  );
  const lastSeq = db.prepare("UPDATE channels SET last_msg_seq = ? WHERE id = ?");
  const addMember = db.prepare(
    `INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at, last_read_seq, is_manager)
     VALUES (?, ?, 0, 0, 0)`,
  );
  const addMessage = db.prepare(
    `INSERT INTO messages (id, channel_id, user_id, text, seq, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let seq = server.store.currentSeq() + 1;
  let m = 0;
  for (let p = 0; p < members; p++)
    addUser.run(uid(p), uid(p).toLowerCase(), `Person ${uid(p)}`, "Working from home");
  for (let c = 0; c < channels; c++) {
    addChannel.run(cid(c), `channel-${c}`, reader.user.id);
    for (let i = 0; i < history; i++, seq++)
      addMessage.run(
        `M${String(m++).padStart(9, "0")}`,
        cid(c),
        reader.user.id,
        `m ${i}`,
        seq,
        seq,
      );
    lastSeq.run(seq - 1, cid(c));
  }
  for (let p = 0; p < members; p++)
    for (let j = 0; j < joined; j++) addMember.run(cid((p * 7 + j) % channels), uid(p));
  for (let j = 0; j < joined; j++) {
    addMember.run(cid(j), reader.user.id);
    addMember.run(cid(j), poster.user.id);
  }
  db.exec("COMMIT");
  db.close();

  console.log(
    `${members.toLocaleString("en")} members, ${channels} channels (${joined} joined each). ` +
      `${cpus()[0]?.model}, Node ${process.version}.`,
  );

  client = new WorkspaceClient(base, reader.token);
  client.connect();
  while (client.state.status !== "online") await settle(5);
  // Channels looked at earlier stay held (up to 20), and so do their messages.
  for (let c = visited - 1; c >= 1; c--) await client.history.loadTimeline(cid(c));
  const open = cid(0);
  await client.history.loadTimeline(open);
  client.focusConversation(open);
  await settle(300);

  const sender = new Api(base, poster.token);
  for (const [label, channelId] of [
    ["open channel", open],
    ["joined channel, not open", cid(joined - 1)],
  ] as const) {
    handlerMs = 0;
    handled = 0;
    let blockStart = 0;
    let held = 0;
    const blocks: string[] = [];
    for (let i = 1; i <= posts; i++) {
      await sender.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: `hello ${i}`, nonce: `${label} ${i}` },
      });
      if (i % BLOCK === 0) {
        await settle(50);
        blocks.push(((handlerMs - blockStart) / BLOCK).toFixed(3));
        if (i === posts && label === "open channel")
          held = Object.keys(client.state.messages).length;
        blockStart = handlerMs;
      }
    }
    await settle(300);
    if (handled < posts) throw new Error(`${label}: heard ${handled} of ${posts} messages`);
    console.log(
      `${posts} messages into the ${label}: ${(handlerMs / posts).toFixed(3)} ms each; ` +
        `per block of ${BLOCK}: ${blocks.join(", ")} ms${held ? `; ${held} messages held` : ""}`,
    );
  }
} finally {
  client?.destroy();
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
}

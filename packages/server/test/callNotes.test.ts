import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ReadySnapshot, type ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { CallNotes } from "../src/ai/notes.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/**
 * Call notes with everyone's consent (K30b). Nobody's voice is accepted until
 * they choose Include me, and only while they are in the call; the notes
 * posted when they end hold only the words of those who did. A stub on this
 * machine stands in for the transcription server and the model: it writes
 * down a piece of "audio" as the words it carries.
 */
let server: WorkspaceServer;
let base: string;
let root: string;
const sockets: WebSocket[] = [];

const KEY = "test-secret-" + "b".repeat(8);

let stub: Server;
let port: number;
let prompts: string[];
/** Pieces the transcription server answers 404 to, as one whose model has gone does. */
let gone: (words: string) => boolean;
let transcribed: { authorization: string | undefined; model: string; words: string }[];

function startStub(): Promise<void> {
  prompts = [];
  transcribed = [];
  gone = () => false;
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/audio/transcriptions") {
        const model = /name="model"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "";
        const words = /name="file"[^\r]*\r\nContent-Type: [^\r]*\r\n\r\n([\s\S]*?)\r\n--/.exec(
          body,
        )?.[1];
        transcribed.push({ authorization: req.headers.authorization, model, words: words ?? "" });
        if (gone(words ?? "")) {
          res.writeHead(404).end(JSON.stringify({ error: { message: `No such model, ${KEY}` } }));
          return;
        }
        res.end(JSON.stringify({ text: words ?? "" }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        const asked = JSON.parse(body) as { messages: { content: string }[] };
        prompts.push(asked.messages.at(-1)!.content);
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "We agreed to ship on Friday." } }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  return new Promise((resolve) =>
    stub.listen(0, "127.0.0.1", () => {
      port = (stub.address() as AddressInfo).port;
      resolve();
    }),
  );
}

async function request(path: string, auth: string | null, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: any = raw;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // not JSON
  }
  return { status: response.status, body: parsed };
}

const register = async (handle: string, displayName: string) => {
  const res = await request("/api/auth/register", null, {
    handle,
    displayName,
    password: "password123",
  });
  return { token: res.body.token as string, id: res.body.user.id as string };
};

async function connect(token: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  const settle = async () => {
    const from = frames.length;
    ws.send(JSON.stringify({ type: "ping" }));
    await expect.poll(() => frames.slice(from).some((f) => f.type === "pong")).toBe(true);
  };
  const send = async (message: object) => {
    ws.send(JSON.stringify({ channelId: general(), ...message }));
    await settle();
  };
  const notes = () =>
    frames.flatMap((f) =>
      f.type === "ephemeral" && f.event.type === "huddle.notes" ? [f.event.notes] : [],
    );
  const snapshot = frames.find((f) => f.type === "ready") as ReadySnapshot;
  return { ws, send, notes, snapshot };
}

const general = () => server.store.channels.byName("general")!.id;

/** A piece of "audio": the stub writes it down as the words it carries. */
const speak = (token: string, words: string, startedAt = Date.now()) =>
  request(`/api/huddles/${general()}/notes/audio`, token, {
    audio: Buffer.from(words, "utf8").toString("base64"),
    mime: "audio/webm",
    startedAt,
  });

async function setUp(transcriptionHost = "127.0.0.1") {
  ({ server, base } = await startServer({
    dataDir: root,
  }));
  const olive = await register("olive", "Olive Owner");
  const sam = await register("sam", "Sam Rivera");
  const priya = await register("priya", "Priya Shah");
  const on = await request(
    "/api/admin/workspace/ai",
    olive.token,
    {
      enabled: true,
      address: `http://127.0.0.1:${port}/v1`,
      model: "tiny",
      key: KEY,
      summaries: true,
      translation: true,
      transcriptionAddress: `http://${transcriptionHost}:${port}/v1`,
      transcriptionModel: "whisper-tiny",
    },
    "PUT",
  );
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  return { olive, sam, priya };
}

/** The notes the workspace's account posted in #general, once they come. */
async function postedNotes() {
  let found: { text: string; files: { id: string }[]; userId: string } | undefined;
  await expect
    .poll(
      () => {
        found = server.store.messages
          .forSummary({ channelId: general(), readerId: "nobody", limit: 20 })
          .find((m) => m.text.startsWith("*Call notes*"));
        return !!found;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return found!;
}

beforeEach(async () => {
  root = tempDir("notes");
  await startStub();
});

afterEach(async () => {
  closeSockets(sockets);
  await server?.stop();
  await new Promise((resolve) => stub.close(resolve));
  removeDir(root);
});

describe("call notes", () => {
  it("take no audio from anyone who did not choose Include me, and post only the words of those who did", async () => {
    const { olive, sam, priya } = await setUp();
    const o = await connect(olive.token);
    const s = await connect(sam.token);
    const p = await connect(priya.token);
    expect(s.snapshot.ai?.notes).toBe(true);
    await o.send({ type: "huddle.join", requestId: "o1" });
    await s.send({ type: "huddle.join", requestId: "s1" });

    // Someone outside the call cannot start them.
    await p.send({ type: "huddle.notes", on: true });
    expect(s.notes()).toEqual([]);

    await o.send({ type: "huddle.notes", on: true });
    await s.send({ type: "ping" });
    const started = s.notes().at(-1)!;
    expect(started).toMatchObject({
      startedBy: olive.id,
      host: `127.0.0.1:${port}`,
      included: [],
      leftOut: [],
    });
    // Everyone who can see the call is told, not only those in it.
    await p.send({ type: "ping" });
    expect(p.notes().at(-1)).toEqual(started);

    // Nobody has chosen yet: nothing is taken.
    expect((await speak(sam.token, "Words before choosing")).body.error).toBe("notes_not_included");
    await s.send({ type: "huddle.notesChoice", include: true });
    await o.send({ type: "huddle.notesChoice", include: false });
    expect(s.notes().at(-1)).toMatchObject({ included: [sam.id], leftOut: [olive.id] });

    const refused = await speak(olive.token, "Words someone kept out");
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("notes_not_included");
    expect((await speak(priya.token, "Words from outside the call")).status).toBe(403);
    expect((await speak(sam.token, "We ship on Friday")).status).toBe(200);
    expect(transcribed.map((t) => t.words)).toEqual(["We ship on Friday"]);
    // The model's own host: its key goes with the audio.
    expect(transcribed[0]).toMatchObject({ model: "whisper-tiny", authorization: `Bearer ${KEY}` });

    // Only whoever started them stops them while they are in the call.
    const beforeTheEnd = Date.now() - 1;
    await s.send({ type: "huddle.notes", on: false });
    expect(s.notes().at(-1)).not.toBeNull();
    await o.send({ type: "huddle.notes", on: false });
    await s.send({ type: "ping" });
    expect(s.notes().at(-1)).toBeNull();
    // Nothing begun after the end is taken; the piece Sam's device was
    // recording when they ended still comes in, and Olive's still does not.
    expect((await speak(sam.token, "Words after the end")).status).toBe(403);
    expect((await speak(olive.token, "Olive kept out", beforeTheEnd)).status).toBe(403);
    expect((await speak(sam.token, "Then we tested", beforeTheEnd)).status).toBe(200);

    const posted = await postedNotes();
    expect(posted.text).toContain("We agreed to ship on Friday.");
    expect(posted.text).toContain("In these notes: Sam Rivera.");
    expect(posted.text).toContain("Also joined: Olive Owner.");
    expect(prompts.at(-1)).toContain("Sam Rivera: We ship on Friday");
    expect(prompts.at(-1)).toContain("Sam Rivera: Then we tested");
    expect(prompts.join()).not.toContain("kept out");
    expect(posted.files).toHaveLength(1);
    const file = await fetch(`${base}/api/files/${posted.files[0]!.id}`, {
      headers: { authorization: `Bearer ${sam.token}` },
    });
    const transcript = await file.text();
    expect(transcript).toMatch(/^In these notes: Sam Rivera\. Also joined: Olive Owner\./);
    expect(transcript).toContain("Sam Rivera: We ship on Friday");
    expect(transcript).not.toContain("Words");
    expect(server.store.people.get(posted.userId)?.isBot).toBe(true);
  });

  it("show to a late joiner, end for whoever leaves, and are posted when the call ends", async () => {
    // Another host than the model's: the key stays behind.
    const { olive, sam, priya } = await setUp("localhost");
    let o = await connect(olive.token);
    const s = await connect(sam.token);
    await o.send({ type: "huddle.join", requestId: "o1" });
    await s.send({ type: "huddle.join", requestId: "s1" });
    await o.send({ type: "huddle.notes", on: true });

    const late = await connect(priya.token);
    expect(late.snapshot.huddleNotes).toEqual([
      expect.objectContaining({ channelId: general(), startedBy: olive.id }),
    ]);

    await s.send({ type: "huddle.notesChoice", include: true });
    expect((await speak(sam.token, "Hello from Sam")).status).toBe(200);
    expect(transcribed[0]!.authorization).toBeUndefined();
    // Changing one's mind takes back what was said before.
    await o.send({ type: "huddle.notesChoice", include: true });
    expect((await speak(olive.token, "Words taken back")).status).toBe(200);
    await o.send({ type: "huddle.notesChoice", include: false });
    const beforeLeaving = Date.now() - 1;
    await s.send({ type: "huddle.leave" });
    expect((await speak(sam.token, "Gone already")).status).toBe(403);
    // The piece Sam's device had when they left still comes in.
    expect((await speak(sam.token, "Bye for now", beforeLeaving)).status).toBe(200);

    // Olive, alone in the call now, reloads the page: the notes go on.
    const told = late.notes().length;
    o.ws.close(1001);
    o = await connect(olive.token);
    await o.send({ type: "huddle.join", requestId: "join-1" });
    await late.send({ type: "ping" });
    expect(late.notes()).toHaveLength(told);

    // Whoever started them left: anyone still in the call may stop them; here
    // nobody does, and the call ending ends them.
    await o.send({ type: "huddle.leave" });
    const posted = await postedNotes();
    expect(posted.text).toContain("In these notes: Sam Rivera.");
    expect(posted.text).toContain("Also joined: Olive Owner.");
    expect(prompts.at(-1)).toContain("Sam Rivera: Hello from Sam");
    expect(prompts.at(-1)).toContain("Sam Rivera: Bye for now");
    expect(prompts.at(-1)).not.toContain("taken back");
  });
});

describe("voices that could not be written down", () => {
  const noModel = () =>
    `The server at 127.0.0.1:${port} has no transcription model called whisper-tiny, or the address is wrong.`;

  /** Notes Olive started and stops, with Sam's voice in them. */
  async function withSam() {
    const { olive, sam } = await setUp();
    const o = await connect(olive.token);
    const s = await connect(sam.token);
    await o.send({ type: "huddle.join", requestId: "o1" });
    await s.send({ type: "huddle.join", requestId: "s1" });
    await o.send({ type: "huddle.notes", on: true });
    await s.send({ type: "huddle.notesChoice", include: true });
    return { sam, stop: () => o.send({ type: "huddle.notes", on: false }) };
  }

  it("are given their real reason in the notes", async () => {
    const { sam, stop } = await withSam();
    gone = () => true;
    expect((await speak(sam.token, "We ship on Friday")).status).toBe(502);
    await stop();
    const posted = await postedNotes();
    expect(posted.text).toBe(
      `*Call notes*\nThe voices could not be written down. ${noModel()}\n\n_Also joined: Olive Owner, Sam Rivera._`,
    );
    expect(posted.files).toEqual([]);
  });

  it("are said to be missing when only some failed", async () => {
    const { sam, stop } = await withSam();
    gone = (words) => words === "Then we tested";
    expect((await speak(sam.token, "We ship on Friday")).status).toBe(200);
    expect((await speak(sam.token, "Then we tested")).status).toBe(502);
    await stop();
    const posted = await postedNotes();
    expect(posted.text).toBe(
      `*Call notes*\nWe agreed to ship on Friday.\n\nSome of what was said is missing. ${noModel()}\n\n_In these notes: Sam Rivera. Also joined: Olive Owner._`,
    );
    expect(posted.files).toHaveLength(1);
  });

  it("are not told of when the person took their voice back", async () => {
    const { olive } = await setUp();
    const o = await connect(olive.token);
    await o.send({ type: "huddle.join", requestId: "o1" });
    await o.send({ type: "huddle.notes", on: true });
    await o.send({ type: "huddle.notesChoice", include: true });
    gone = () => true;
    expect((await speak(olive.token, "Words taken back")).status).toBe(502);
    await o.send({ type: "huddle.notesChoice", include: false });
    await o.send({ type: "huddle.notes", on: false });
    expect((await postedNotes()).text).toContain("Nobody's voice was included");
  });
});

describe("the moment after someone leaves", () => {
  it("takes a piece begun before they left only while it lasts", async () => {
    const seated = new Set(["U1"]);
    const notes = new CallNotes({
      setup: () => ({
        chat: { address: "http://127.0.0.1:9/v1", model: "tiny", key: null },
        transcription: { address: "http://127.0.0.1:9/v1", model: "whisper", key: null },
        host: "127.0.0.1:9",
      }),
      seated: (_channelId, userId) => seated.has(userId),
      participants: () => [...seated],
      tell: () => {},
      transcribe: async () => "words",
      finish: async () => {},
      graceMs: 50,
    });
    notes.toggle("C1", "U1", true);
    notes.choose("C1", "U1", true);
    const before = Date.now() - 1;
    seated.delete("U1");
    notes.left("C1", "U1", false);
    expect(notes.accepts("C1", "U1", before)).not.toBeNull();
    expect(notes.accepts("C1", "U1", Date.now() + 1)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(notes.accepts("C1", "U1", before)).toBeNull();
  });
});

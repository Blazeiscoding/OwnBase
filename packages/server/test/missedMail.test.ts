import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { linkIn, startSmtpSink, type SmtpSink } from "./smtpSink.js";
import * as harness from "./harness.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * Mail about what someone missed (item 37): direct messages and mentions an
 * account has not read a while after they came, for one that turned it on and
 * confirmed an address. It says how many and where, never what they say.
 */
const PUBLIC_URL = "https://chat.example.test";
const DELAY_MS = 150;
let server: WorkspaceServer | undefined;
let sink: SmtpSink;
let dataDir: string;
let base: string;
const sockets: WebSocket[] = [];

async function start(mail = true) {
  ({ server, base } = await startServer({
    dataDir,
    workspaceName: "Rocket Team",
    publicUrl: PUBLIC_URL,
    missedMailTiming: { delayMs: DELAY_MS, gapMs: 60_000 },
    ...(mail
      ? {
          mail: {
            smtpUrl: `smtp://rocket:password123@127.0.0.1:${sink.port}`,
            from: "Rocket Team <chat@example.test>",
          },
        }
      : {}),
  }));
}

async function call(path: string, token: string | null, body?: unknown, method = "POST") {
  const { status, body: data } = await harness.request(base, path, { body, method, token });
  return { status, data };
}

async function register(handle: string, displayName = handle) {
  const made = await call("/api/auth/register", null, {
    handle,
    displayName,
    password: "password123",
    ...(server!.claimCode ? { claimCode: server!.claimCode } : {}),
  });
  expect(made.status).toBe(201);
  return { token: made.data.token as string, id: made.data.user.id as string };
}

const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);

/** An account with a confirmed address, mailed about what it missed unless `on` is false. */
async function mailedPerson(handle: string, displayName: string, on = true) {
  const person = await register(handle, displayName);
  const before = sink.mails.length;
  const asked = await call("/api/me/email", person.token, {
    email: `${handle}@example.test`,
    password: "password123",
  });
  expect(asked.status).toBe(200);
  const mail = await sink.mail(before);
  const confirmed = await call("/api/auth/email/confirm", null, {
    token: tokenOf(linkIn(mail, PUBLIC_URL)),
  });
  expect(confirmed.status).toBe(200);
  if (on)
    expect((await call("/api/me/notify-email", person.token, { on: true }, "PUT")).data).toEqual({
      on: true,
    });
  return person;
}

const post = async (channelId: string, token: string, text: string) => {
  const sent = await call(`/api/channels/${channelId}/messages`, token, { text });
  expect(sent.status).toBe(201);
  return sent.data.message as { id: string; seq: number };
};

const directTo = async (token: string, otherId: string) =>
  (await call("/api/channels", token, { type: "dm", memberIds: [otherId] })).data.channel
    .id as string;

/** Waits past the delay, and for any mail it set off to arrive. */
async function waitPastDelay() {
  await new Promise((resolve) => setTimeout(resolve, DELAY_MS * 3));
  await server!.flushMail();
}

async function connect(auth: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  let ready = false;
  ws.on("message", (data) => {
    if ((JSON.parse(String(data)) as { type: string }).type === "ready") ready = true;
  });
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: auth,
        lastSeq: null,
        protocolVersion: PROTOCOL_VERSION,
      }),
    ),
  );
  await expect.poll(() => ready).toBe(true);
  return ws;
}

beforeEach(async () => {
  dataDir = tempDir("missed-mail");
  sink = await startSmtpSink();
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await server?.stop();
  server = undefined;
  await sink.stop();
  removeDir(dataDir);
});

describe("mail about what someone missed", () => {
  it("says how many direct messages and mentions are unread, and where, but not what they say", async () => {
    await start();
    const ann = await register("ann", "Ann Lee");
    const bob = await mailedPerson("bob", "Bob Ray");
    const dm = await directTo(ann.token, bob.id);
    const general = server!.store.channels.byName("general")!.id;
    const before = sink.mails.length;

    await post(dm, ann.token, "the launch code is 4417");
    await post(dm, ann.token, "are you there?");
    await post(general, ann.token, `<@${bob.id}> can you look at the deck`);
    // A message that names nobody is not one to mail about.
    await post(general, ann.token, "lunch is here");

    const mail = await sink.mail(before);
    expect(mail.to).toEqual(["bob@example.test"]);
    expect(mail.subject).toBe("3 messages for you in Rocket Team");
    expect(mail.text).toContain("- a direct message from Ann Lee: 2");
    expect(mail.text).toContain("- #general");
    expect(mail.text).toContain(PUBLIC_URL);
    for (const words of ["4417", "deck", "lunch"]) expect(mail.text).not.toContain(words);
    // One mail for the lot.
    await waitPastDelay();
    expect(sink.mails.length).toBe(before + 1);
  });

  it("counts replies in a thread the person started, but not in one they muted", async () => {
    await start();
    const ann = await register("ann", "Ann Lee");
    const bob = await mailedPerson("bob", "Bob Ray");
    const general = server!.store.channels.byName("general")!.id;
    const asked = await post(general, bob.token, "who has the deck?");
    const quiet = await post(general, bob.token, "retro notes");
    expect(
      (await call(`/api/messages/${quiet.id}/mute`, bob.token, { muted: true }, "PUT")).status,
    ).toBe(200);
    const before = sink.mails.length;

    const reply = (rootId: string, text: string) =>
      call(`/api/channels/${general}/messages`, ann.token, { text, threadRootId: rootId });
    expect((await reply(asked.id, "I do, sending it now")).status).toBe(201);
    expect((await reply(quiet.id, "added mine")).status).toBe(201);

    const mail = await sink.mail(before);
    expect(mail.to).toEqual(["bob@example.test"]);
    expect(mail.subject).toBe("1 message for you in Rocket Team");
    expect(mail.text).toContain("- #general");
  });

  it("is not sent for what was read in time, to someone with the app open, or to someone who did not turn it on", async () => {
    await start();
    const ann = await register("ann", "Ann Lee");
    const bob = await mailedPerson("bob", "Bob Ray");
    const cal = await mailedPerson("cal", "Cal Moss", false);
    const dee = await mailedPerson("dee", "Dee Park");
    const before = sink.mails.length;

    const toBob = await directTo(ann.token, bob.id);
    const read = await post(toBob, ann.token, "quick question");
    expect((await call(`/api/channels/${toBob}/read`, bob.token, { seq: read.seq })).status).toBe(
      200,
    );

    await post(await directTo(ann.token, cal.id), ann.token, "hello Cal");

    await connect(dee.token);
    await post(await directTo(ann.token, dee.id), ann.token, "hello Dee");

    await waitPastDelay();
    expect(sink.mails.length).toBe(before);
  });

  it("can be turned off again, and only turned on where the server sends email", async () => {
    await start();
    const ann = await register("ann", "Ann Lee");
    const bob = await mailedPerson("bob", "Bob Ray");
    expect((await call("/api/me/notify-email", bob.token, { on: false }, "PUT")).data).toEqual({
      on: false,
    });
    const before = sink.mails.length;
    await post(await directTo(ann.token, bob.id), ann.token, "hello");
    await waitPastDelay();
    expect(sink.mails.length).toBe(before);
    await server!.stop();

    await start(false);
    const answer = await call("/api/me/notify-email", bob.token, { on: true }, "PUT");
    expect(answer.status).toBe(403);
    expect(answer.data.error).toBe("email_off");
  });
});

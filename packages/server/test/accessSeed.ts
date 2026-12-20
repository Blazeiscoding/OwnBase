import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * One small workspace for the generated access tests (S2): an owner, a
 * member inside a private channel ("insider"), a member outside it
 * ("outsider") and a guest. The private channel holds a thread, a poll, a
 * pinned message with a reaction and a link preview, a file, and a scheduled
 * message; the owner and the insider also share a DM.
 *
 * Every word in the private places carries SECRET, so an answer that leaks
 * any of it is easy to find.
 */

export interface Account {
  token: string;
  id: string;
}

export interface Conversation {
  id: string;
  /** Every message in it, the root first. */
  messageIds: string[];
  rootId: string;
}

export interface Seed {
  server: WorkspaceServer;
  base: string;
  /** Stops the server and removes its folder. */
  stop: () => Promise<void>;
  owner: Account;
  insider: Account;
  outsider: Account;
  guest: Account;
  general: string;
  secret: Conversation & {
    pollId: string;
    replyId: string;
    fileId: string;
    previewId: string;
    scheduledId: string;
  };
  dm: Conversation;
  /** Texts that must not reach anyone outside the private places. */
  secrets: string[];
  /** Ids of things in the private places. */
  privateIds: string[];
}

export const SECRET_CHANNEL = "secret-room";
export const SECRET_FILE = "SECRET-plan.txt";

export interface Answer {
  status: number;
  text: string;
  data: any;
}

/** One request; `body` goes as JSON unless it is FormData or bytes. */
export async function call(
  base: string,
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  timeoutMs = 10_000,
): Promise<Answer> {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  let payload: RequestInit["body"];
  if (body instanceof FormData) payload = body;
  else if (body instanceof Uint8Array) {
    headers["content-type"] = "image/png";
    payload = body;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(base + path, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { status: response.status, text, data };
}

/** A one-file upload, as the client sends it. */
export function fileForm(name = "upload.txt"): FormData {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "text/plain" }), name);
  return form;
}

/** A 1×1 PNG, for routes that take a picture. */
export const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export async function seed(): Promise<Seed> {
  // A real folder, so uploads are kept and served.
  const dataDir = mkdtempSync(join(tmpdir(), "ownbase-access-"));
  const server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const ok = async (method: string, path: string, token: string | null, body?: unknown) => {
    const answer = await call(base, method, path, token, body);
    if (answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`);
    return answer.data;
  };
  const register = async (handle: string): Promise<Account> => {
    const data = await ok("POST", "/api/auth/register", null, {
      handle,
      displayName: handle,
      password: "password123",
    });
    return { token: data.token, id: data.user.id };
  };

  const owner = await register("owner");
  const insider = await register("insider");
  const outsider = await register("outsider");
  server.setAccessPolicy("guest_allowed");
  const guestData = await ok("POST", "/api/auth/guest", null, { displayName: "Visitor" });
  const guest = { token: guestData.token, id: guestData.user.id };
  const general = server.store.channels.all().find((c) => c.name === "general")!.id;

  const created = await ok("POST", "/api/channels", owner.token, {
    type: "private",
    name: SECRET_CHANNEL,
    topic: "SECRET topic",
    memberIds: [insider.id],
  });
  const room: string = created.channel.id;
  const send = async (channel: string, body: Record<string, unknown>, token = insider.token) =>
    (await ok("POST", `/api/channels/${channel}/messages`, token, body)).message.id as string;

  const rootId = await send(room, { text: "SECRET root https://news.example/launch" });
  const replyId = await send(room, { text: "SECRET reply", threadRootId: rootId });
  // From the owner, so the insider has something unread from someone else.
  const pollId = await send(
    room,
    { text: "SECRET question", poll: { options: ["SECRET yes", "SECRET no"] } },
    owner.token,
  );
  const upload = await fetch(`${base}/api/channels/${room}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${insider.token}` },
    body: fileForm(SECRET_FILE),
  });
  if (upload.status !== 201) throw new Error(`upload: ${upload.status}`);
  const fileId: string = ((await upload.json()) as any).file.id;
  const fileMessageId = await send(room, { text: "SECRET attachment", fileIds: [fileId] });
  await ok("PUT", `/api/messages/${rootId}/pin`, insider.token);
  await ok("PUT", `/api/messages/${rootId}/reactions/thumbsup`, insider.token);
  server.store.messages.addPreview(rootId, 0, {
    url: "https://news.example/launch",
    title: "SECRET preview",
    description: "SECRET description",
    siteName: "SECRET site",
    image: { bytes: Buffer.from(PNG), type: "image/png", width: 1, height: 1 },
  });
  const previewId: string = (
    server.store.db.prepare("SELECT id FROM link_previews WHERE message_id = ?").get(rootId) as {
      id: string;
    }
  ).id;
  const scheduledId: string = (
    await ok("POST", `/api/channels/${room}/scheduled`, insider.token, {
      text: "SECRET later",
      sendAt: Date.now() + 86_400_000,
    })
  ).scheduled.id;

  const dmChannel = await ok("POST", "/api/channels", owner.token, {
    type: "dm",
    memberIds: [insider.id],
  });
  const dmId: string = dmChannel.channel.id;
  const dmRoot = await send(dmId, { text: "SECRET whisper" }, owner.token);

  const secretMessages = [rootId, replyId, pollId, fileMessageId];
  return {
    server,
    base,
    stop: async () => {
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
    owner,
    insider,
    outsider,
    guest,
    general,
    secret: {
      id: room,
      rootId,
      messageIds: secretMessages,
      pollId,
      replyId,
      fileId,
      previewId,
      scheduledId,
    },
    dm: { id: dmId, rootId: dmRoot, messageIds: [dmRoot] },
    secrets: ["SECRET", SECRET_CHANNEL],
    privateIds: [room, dmId, ...secretMessages, dmRoot, fileId, previewId, scheduledId],
  };
}

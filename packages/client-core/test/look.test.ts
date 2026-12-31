import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOCKET_CLOSE } from "@ownbase/protocol";
import { WorkspaceClient } from "../src/index.js";

/** A socket the test opens, answers and closes itself. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  /** A dead connection does not say it closed; a try at connecting does. */
  close() {
    if (this.readyState === 0) this.end(1006);
    else this.readyState = 2;
  }
  end(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
    return this;
  }
  say(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  get pings() {
    return this.sent.filter((frame) => frame === '{"type":"ping"}').length;
  }
}

let client: WorkspaceClient;
const page = { hidden: false };
const sockets = () => FakeSocket.all.length;
const newest = () => FakeSocket.all.at(-1)!;
const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
/** A tab shown again tells both. */
const look = () => {
  window.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
};
/** Connected and up to date, a few seconds ago. */
const online = () => {
  const socket = newest().open();
  socket.say({ type: "synced", seq: 1 });
  pass(5);
  return socket;
};

beforeEach(() => {
  FakeSocket.all = [];
  page.hidden = false;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", page);
  client = new WorkspaceClient("http://here", "token");
  client.connect();
});
afterEach(() => {
  client.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a connection lost without a word", () => {
  it("is asked for an answer once a look, and kept when it says anything", () => {
    const socket = online();
    look();
    expect(socket.pings).toBe(1);
    pass(9);
    socket.say({ type: "synced", seq: 2 });
    pass(30);
    expect(sockets()).toBe(1);
    expect(client.state.status).toBe("online");
  });

  it("is replaced when it does not answer someone looking", () => {
    online();
    look();
    pass(10);
    expect(client.state.status).toBe("reconnecting");
    pass(1);
    expect(sockets()).toBe(2);
    newest().open().say({ type: "synced", seq: 2 });
    expect(client.state.status).toBe("online");
  });

  it("is found out after 45 quiet seconds with nobody looking", () => {
    const socket = online();
    pass(35);
    socket.say({ type: "pong" });
    pass(44);
    expect(socket.pings).toBe(0);
    pass(3);
    expect(socket.pings).toBe(1);
    pass(11);
    expect(sockets()).toBe(2);
  });

  it("is found out before its first snapshot too, which has longer to come", () => {
    const socket = newest().open();
    pass(47);
    expect(socket.pings).toBe(1);
    pass(19);
    expect(sockets()).toBe(1);
    pass(2);
    expect(sockets()).toBe(2);
  });

  it("is replaced within 11 s of the network coming back, as after a Wi-Fi switch", () => {
    const socket = online();
    window.dispatchEvent(new Event("online"));
    expect(socket.pings).toBe(1);
    pass(10);
    expect(client.state.status).toBe("reconnecting");
    pass(1);
    expect(sockets()).toBe(2);
  });

  it("is kept when it answers after the network comes back", () => {
    const socket = online();
    window.dispatchEvent(new Event("online"));
    pass(2);
    socket.say({ type: "pong" });
    pass(30);
    expect(sockets()).toBe(1);
    expect(client.state.status).toBe("online");
  });

  it("is not asked by a page being hidden, or by a client let go", () => {
    const socket = online();
    page.hidden = true;
    look();
    page.hidden = false;
    client.destroy();
    look();
    pass(60);
    expect(socket.pings).toBe(0);
    expect(sockets()).toBe(1);
  });
});

describe("a connection still to be made", () => {
  /** Tries until the wait for the next one is long. */
  const waitingLong = () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    online().end(1006);
    for (const seconds of [1, 2, 4, 8]) {
      pass(seconds);
      newest().close();
    }
    pass(2);
    return sockets();
  };

  it("is tried at once when someone looks, but not again within a second", () => {
    const before = waitingLong();
    look();
    expect(sockets()).toBe(before + 1);
    newest().close();
    look();
    expect(sockets()).toBe(before + 1);
  });

  it("is tried afresh when a try hangs: after 20 s, or 5 s for someone looking", () => {
    pass(4);
    look();
    expect(sockets()).toBe(1);
    pass(2);
    look();
    expect(sockets()).toBe(2);
    expect(FakeSocket.all[0]!.readyState).toBe(3);
    pass(19);
    expect(sockets()).toBe(2);
    pass(2);
    expect(sockets()).toBe(3);
  });

  it("is left alone once the server has refused this sign-in", () => {
    online().end(1006);
    pass(1);
    newest().open().end(SOCKET_CLOSE.auth_failed);
    expect(client.state.status).toBe("auth_failed");
    const before = sockets();
    pass(5);
    look();
    pass(60);
    expect(sockets()).toBe(before);
  });
});

describe("a socket handed over when connecting", () => {
  const startOn = (early: FakeSocket) => {
    client.destroy();
    FakeSocket.all = [early];
    client = new WorkspaceClient("http://here", "token");
    client.connect(early as unknown as WebSocket);
    return early;
  };
  const hellos = (socket: FakeSocket) => socket.sent.filter((f) => f.includes('"hello"')).length;

  it.each(["open already", "still opening"])("is signed in on once when it is %s", (state) => {
    const early = new FakeSocket();
    if (state === "open already") early.open();
    startOn(early);
    if (state === "still opening") early.open();
    expect(hellos(early)).toBe(1);
    early.say({ type: "synced", seq: 1 });
    expect(client.state.status).toBe("online");
    expect(sockets()).toBe(1);
    // It serves one connection: the next is the client's own.
    early.end(1006);
    pass(1);
    expect(sockets()).toBe(2);
  });

  it.each(["open", "opening"])("is replaced within 10 s when it was lost while %s", (state) => {
    const early = new FakeSocket();
    if (state === "open") early.open();
    startOn(early);
    pass(7);
    expect(sockets()).toBe(1);
    pass(2);
    expect(sockets()).toBe(2);
    // The client's own try has as long as any other.
    pass(19);
    expect(sockets()).toBe(2);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAiGate } from "../src/ai/gate.js";
import { HttpError } from "../src/httpError.js";

/**
 * The line to the workspace's model (K30): two with it at once, one for each
 * person, four waiting, and a refusal in words rather than a 90-second wait.
 */
const limits = { running: 2, perPerson: 1, waiting: 4, waitMs: 20_000 };

const refusal = async (admitted: Promise<unknown>) => {
  const err = await admitted.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  return err as HttpError;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the AI gate", () => {
  it("lets two in, lines up four, and refuses the next at once as busy", async () => {
    const gate = createAiGate(limits);
    const first = await gate.admit("a");
    await gate.admit("b");
    const waiting = ["c", "d", "e", "f"].map((id) => gate.admit(id));
    expect(gate.running()).toBe(2);
    expect(gate.waiting()).toBe(4);

    const busy = await refusal(gate.admit("g"));
    expect(busy.statusCode).toBe(503);
    expect(busy.code).toBe("ai_busy");
    expect(busy.message).toBe(
      "The workspace's AI is busy with other requests. Try again in a moment.",
    );

    // A finished request hands its turn to the first in line, and no one else gets in between.
    first();
    await waiting[0];
    expect(gate.running()).toBe(2);
    expect(gate.waiting()).toBe(3);
  });

  it("refuses a second request from someone whose first is still with the model or waiting", async () => {
    const gate = createAiGate(limits);
    const release = await gate.admit("a");
    const again = await refusal(gate.admit("a"));
    expect(again.statusCode).toBe(429);
    expect(again.message).toBe(
      "Your last request to the workspace's AI is still being answered. Try again when it finishes.",
    );
    await gate.admit("b");
    const waiting = gate.admit("c");
    expect((await refusal(gate.admit("c"))).statusCode).toBe(429);

    // Once theirs is answered, they may ask again.
    release();
    await waiting;
    expect(gate.running()).toBe(2);
    const next = gate.admit("a");
    expect(gate.waiting()).toBe(1);
    void next.catch(() => {});
  });

  it("refuses a request that waited too long, and lets the rest of the line move on", async () => {
    const gate = createAiGate(limits);
    const first = await gate.admit("a");
    await gate.admit("b");
    const late = refusal(gate.admit("c"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await late).code).toBe("ai_busy");
    expect(gate.waiting()).toBe(0);

    // The one who waited too long may line up again, and gets the next turn.
    const again = gate.admit("c");
    first();
    await again;
    expect(gate.running()).toBe(2);
  });

  it("gives every turn back, however many times a release runs", async () => {
    const gate = createAiGate(limits);
    const release = await gate.admit("a");
    release();
    release();
    expect(gate.running()).toBe(0);
    // A request the model fails still gives its turn back.
    await expect(
      gate.run("a", undefined, () => Promise.reject(new Error("no answer"))),
    ).rejects.toThrow("no answer");
    expect(await gate.run("a", undefined, async () => "answer")).toBe("answer");
    expect(gate.running()).toBe(0);
    await gate.admit("a");
    await gate.admit("b");
    expect(gate.running()).toBe(2);
  });

  it("stops waiting when the server stops", async () => {
    const gate = createAiGate(limits);
    await gate.admit("a");
    await gate.admit("b");
    const stopping = new AbortController();
    const waiting = gate.admit("c", stopping.signal).then(
      () => "admitted",
      () => "stopped",
    );
    stopping.abort(new Error("stopping"));
    expect(await waiting).toBe("stopped");
    expect(gate.waiting()).toBe(0);
    await expect(gate.admit("d", stopping.signal)).rejects.toThrow("stopping");
  });
});

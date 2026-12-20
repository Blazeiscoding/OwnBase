import { describe, expect, it } from "vitest";
import type { Store } from "../src/store.js";
import { textIn, textOut } from "../src/sharing/text.js";

/**
 * Server A shares one channel with B and another with C. A person of B's,
 * mentioned on A, reaches C by name only, and that name is B's to choose.
 */
function serverA(displayName: string): Store {
  return {
    people: { get: (id: string) => (id === "UB" ? { id, displayName, remote: true } : null) },
    sharing: { peerOf: () => "B", remoteId: () => null },
    channels: { get: () => null },
    groups: { get: () => null },
  } as unknown as Store;
}

/** C, where UC1 is one of its own people and A's UA1 is C's UC1. */
const serverC = {
  people: { get: (id: string) => (id === "UC1" ? { id, remote: false } : null) },
  sharing: { localId: (_peer: string, _kind: string, id: string) => (id === "UA1" ? "UC1" : null) },
} as unknown as Store;

describe("names between shared channels", () => {
  it("sends a remote person's name as plain words, whatever it holds", () => {
    for (const name of ["<@~UC1>", "<@UA1>", "<!channel>", "<#C1>", "<!subteam^G1|@all>"]) {
      const stored = textIn(serverC, "A", textOut(serverA(name), "C", "hi <@UB>"));
      expect(stored).not.toMatch(/[<>]/);
    }
  });
});

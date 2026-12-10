import { describe, expect, it } from "vitest";
import { refusalReason } from "../src/answers.js";
import { ApiError } from "../src/transport.js";

describe("why a request was refused", () => {
  it("says the server is out of disk space, not that it had a problem", () => {
    expect(refusalReason(new ApiError(507, "disk_full", "The server's disk is full."))).toBe(
      "The workspace's server is out of disk space. Ask whoever hosts it to free some.",
    );
  });
});

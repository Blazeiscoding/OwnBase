import { describe, expect, it } from "vitest";
import { compareVersions, isOffered } from "../src/versions.js";

/** The order releases come in, as the desktop app and a server's release notice read it. */
describe("release versions", () => {
  it("orders the alphas by their number, not as text", () => {
    expect(compareVersions("v0.2.0-alpha.186", "0.2.0-alpha.99")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0-alpha.9", "0.2.0-alpha.10")).toBeLessThan(0);
    expect(compareVersions("v0.2.0-alpha.186", "0.2.0-alpha.186")).toBe(0);
    expect(compareVersions("0.2.0-alpha.186", "0.2.0")).toBeLessThan(0);
    expect(compareVersions("0.2.0-alpha.186", "nightly")).toBeNull();
  });

  it("offers only a newer release, and an alpha only to an alpha", () => {
    expect(isOffered("v0.2.0-alpha.187", "0.2.0-alpha.186")).toBe(true);
    expect(isOffered("v0.2.0-alpha.186", "0.2.0-alpha.186")).toBe(false);
    expect(isOffered("v0.2.0-alpha.185", "0.2.0-alpha.186")).toBe(false);
    expect(isOffered("v0.3.0-alpha.1", "0.2.0")).toBe(false);
    expect(isOffered("v0.2.1", "0.2.0-alpha.186")).toBe(true);
  });
});

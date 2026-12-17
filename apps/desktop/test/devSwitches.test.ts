import { expect, it } from "vitest";
import { devSwitches } from "../src/main/devSwitches.js";

it("takes the dev page only from source, and fake media never in a release", () => {
  const page = "http://localhost:5173";
  const env = { ELECTRON_RENDERER_URL: page, OWNBASE_TEST: "1", OWNBASE_TEST_MEDIA: "1" };
  const dev = { packaged: false, release: false };
  const testBuild = { packaged: true, release: false };
  const release = { packaged: true, release: true };

  expect(devSwitches(env, dev)).toEqual({ rendererUrl: page, fakeMedia: true });
  expect(devSwitches(env, testBuild)).toEqual({ rendererUrl: null, fakeMedia: true });
  expect(devSwitches(env, release)).toEqual({ rendererUrl: null, fakeMedia: false });
  // The refused page does not count as development either.
  expect(devSwitches({ ...env, OWNBASE_TEST: undefined }, testBuild).fakeMedia).toBe(false);
  expect(devSwitches({}, dev)).toEqual({ rendererUrl: null, fakeMedia: false });
});

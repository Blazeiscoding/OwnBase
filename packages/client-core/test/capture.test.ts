import { describe, expect, it } from "vitest";
import { captureFailure } from "../src/capture.js";

/**
 * What someone is told when a huddle cannot reach their microphone, camera
 * or screen (CALL-01): nothing when they chose not to share, and otherwise
 * what to do about it rather than the browser's own words.
 */
const failure = (name: string, message = "") => new DOMException(message, name);

describe("a screen share that did not start", () => {
  it("says nothing when the picker was closed", () => {
    // Chromium, Electron's own picker and Firefox all call a closed picker this.
    expect(captureFailure("screen", failure("NotAllowedError", "Permission denied"))).toBeNull();
    expect(
      captureFailure(
        "screen",
        failure(
          "NotAllowedError",
          "The request is not allowed by the user agent or the platform in the current context.",
        ),
      ),
    ).toBeNull();
  });

  it("says where to allow it when the operating system refused", () => {
    expect(
      captureFailure("screen", failure("NotAllowedError", "Permission denied by system")),
    ).toBe(
      "Your system blocked screen sharing. Allow screen recording for this app in your system's privacy settings, then try again.",
    );
  });
});

describe("a camera that did not start", () => {
  it("tells a missing camera from one another app holds", () => {
    expect(captureFailure("camera", failure("NotFoundError"))).toBe(
      "No camera was found. Connect one, then try again.",
    );
    expect(
      captureFailure("camera", failure("NotReadableError", "Could not start video source")),
    ).toBe(
      "Your camera could not start. Another app may be using it. Close that app, then try again.",
    );
  });
});

describe("a microphone that did not start", () => {
  it("is always explained, since a huddle cannot be joined without one", () => {
    expect(captureFailure("microphone", failure("NotAllowedError", "Permission dismissed"))).toBe(
      "Joining a huddle needs your microphone, and access to it is blocked. Allow it in your browser or system settings, then try again.",
    );
    expect(captureFailure("microphone", failure("NotFoundError"))).toBe(
      "No microphone was found. Connect one, then try again.",
    );
    expect(captureFailure("microphone", failure("NotSupportedError"), false)).toBe(
      "Microphone access needs the desktop app, or a workspace address that starts with https://.",
    );
  });
});

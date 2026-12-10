import { describe, expect, it } from "vitest";
import { callKeyFromEvent, matchesCallKey, releasesCallKey } from "../src/callKeys.js";

const press = (
  code: string,
  mods: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {},
) => ({
  code,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
});

describe("call keys (K16)", () => {
  it("takes a key with Ctrl, ⌘ or Alt held, or a function key alone, and no key that types", () => {
    expect(callKeyFromEvent(press("KeyD", { ctrl: true, shift: true }))).toBe("Mod+Shift+KeyD");
    expect(callKeyFromEvent(press("KeyD", { meta: true, shift: true }))).toBe("Mod+Shift+KeyD");
    expect(callKeyFromEvent(press("Backquote", { alt: true }))).toBe("Alt+Backquote");
    expect(callKeyFromEvent(press("F9"))).toBe("F9");
    expect(callKeyFromEvent(press("KeyD"))).toBeNull();
    expect(callKeyFromEvent(press("KeyD", { shift: true }))).toBeNull();
    expect(callKeyFromEvent(press("Space"))).toBeNull();
    // A modifier on its own is still being pressed, not a key.
    expect(callKeyFromEvent(press("ControlLeft", { ctrl: true }))).toBeNull();
    expect(callKeyFromEvent(press("Numpad5", { ctrl: true }))).toBeNull();
  });

  it("matches a press with exactly the key's modifiers", () => {
    expect(matchesCallKey("Mod+Shift+Space", press("Space", { ctrl: true, shift: true }))).toBe(
      true,
    );
    expect(
      matchesCallKey("Mod+Shift+Space", press("Space", { ctrl: true, shift: true, alt: true })),
    ).toBe(false);
    expect(matchesCallKey("Mod+Shift+Space", press("Space", { ctrl: true }))).toBe(false);
  });

  it("ends a held key when it, or a modifier it needs, is let go", () => {
    expect(releasesCallKey("Mod+Alt+Space", { key: " ", code: "Space" })).toBe(true);
    expect(releasesCallKey("Mod+Alt+Space", { key: "Control", code: "ControlLeft" })).toBe(true);
    expect(releasesCallKey("Mod+Alt+Space", { key: "Alt", code: "AltRight" })).toBe(true);
    expect(releasesCallKey("Mod+Alt+Space", { key: "Shift", code: "ShiftLeft" })).toBe(false);
  });
});

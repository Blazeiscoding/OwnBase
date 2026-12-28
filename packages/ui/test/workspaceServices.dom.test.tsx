import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import { preloadable } from "../src/lib/preloadable.js";
import { useWorkspaceServices } from "../src/lib/workspaceServices.js";
import { renderPart, testPlatform } from "./workspaceParts.js";

describe("fetching the parts left out of the first download", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const platform = testPlatform();
  function Services() {
    useWorkspaceServices(platform, false);
    return null;
  }
  const open = () =>
    renderPart(
      new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential"),
      <Services />,
    );
  const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("waits a second after the workspace opens, so the messages come first", async () => {
    const fetch = vi.fn(async () => "a panel");
    preloadable(fetch);
    open();
    await later(999);
    expect(fetch).not.toHaveBeenCalled();
    await later(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("is called off when the workspace closes first", async () => {
    const fetch = vi.fn(async () => "a dialog");
    preloadable(fetch);
    const { unmount } = open();
    await later(500);
    unmount();
    await later(5_000);
    expect(fetch).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { ClientUpdateBanner } from "../src/components/ClientUpdate.js";
import { LazyDialog, LazyPanel, lazyView } from "../src/components/LazyView.js";
import {
  newerClientServed,
  onPrepareReload,
  page,
  reloadKeepingWork,
} from "../src/lib/clientUpdate.js";
import { accessibilityProblems } from "./accessibility.js";
import { renderPart, testPlatform } from "./workspaceParts.js";

/**
 * A browser tab opened before the server was updated (item 24): the server
 * says it hands out a client built from other files, so the tab offers a
 * reload, never reloads by itself, saves drafts first, and a view whose
 * files are gone offers that reload rather than trying again.
 */
const OWN = "own-build-inputs";
const NEWER = "newer-build-inputs";
const build = globalThis as { __OWNBASE_BUILD__?: { inputs: string } };

let reload: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  build.__OWNBASE_BUILD__ = { inputs: OWN };
  reload = vi.fn<() => void>();
  vi.spyOn(page, "reload").mockImplementation(reload);
});
afterEach(() => {
  delete build.__OWNBASE_BUILD__;
  vi.restoreAllMocks();
});

/** A workspace on the server this page came from, unless `server` says otherwise. */
function client(servedWebBuild: string | null, server = location.origin) {
  const workspace = new WorkspaceClient(server, "test-token-not-a-credential");
  workspace.store.setState({ status: "online", servedWebBuild });
  return workspace;
}

/** A view whose files the update took away. */
const gone = () =>
  lazyView(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));

describe("whether the server hands out a newer client", () => {
  const tab = { served: NEWER, own: OWN, surface: "web" as const, servesPage: true };
  it("is so only in a browser tab from that server, when both builds are known and differ", () => {
    expect(newerClientServed(tab)).toBe(true);
    expect(newerClientServed({ ...tab, served: OWN })).toBe(false);
    expect(newerClientServed({ ...tab, served: null })).toBe(false);
    expect(newerClientServed({ ...tab, own: null })).toBe(false);
    // The desktop app's client is its own, updated with the app.
    expect(newerClientServed({ ...tab, surface: "desktop" })).toBe(false);
    // Reloading would bring this page's client again, not the other server's.
    expect(newerClientServed({ ...tab, servesPage: false })).toBe(false);
  });
});

describe("the notice that the workspace was updated", () => {
  it("offers a reload, and reloads only when asked", async () => {
    const user = userEvent.setup();
    const { container } = renderPart(client(NEWER), <ClientUpdateBanner />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("OwnBase was updated. Reload to get the new version.");
    expect(await accessibilityProblems(container)).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("goes away on Later until the server is updated again", async () => {
    const user = userEvent.setup();
    const workspace = client(NEWER);
    renderPart(workspace, <ClientUpdateBanner />);
    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
    workspace.store.setState({ servedWebBuild: "newest-build-inputs" });
    expect(await screen.findByRole("status")).toHaveTextContent("OwnBase was updated.");
    expect(reload).not.toHaveBeenCalled();
  });

  it("says nothing while the tab is the client the server hands out, or did not say", () => {
    const same = renderPart(client(OWN), <ClientUpdateBanner />);
    expect(screen.queryByRole("status")).toBeNull();
    same.unmount();
    renderPart(client(null), <ClientUpdateBanner />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing for a workspace on another server than the page's", () => {
    renderPart(client(NEWER, "http://127.0.0.1:9"), <ClientUpdateBanner />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing in the desktop app, which cannot reload into the server's client", () => {
    renderPart(client(NEWER), <ClientUpdateBanner />, {
      shell: { platform: testPlatform("desktop") },
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("reloading for an update", () => {
  it("hands over what was typed, saves it, and only then reloads", async () => {
    const steps: string[] = [];
    const offCapture = onPrepareReload("capture", () => void steps.push("capture"));
    const offPersist = onPrepareReload("persist", async () => {
      await Promise.resolve();
      steps.push("persist");
    });
    reload.mockImplementation(() => steps.push("reload"));
    try {
      expect(await reloadKeepingWork()).toBe(true);
      expect(steps).toEqual(["capture", "persist", "reload"]);
    } finally {
      offCapture();
      offPersist();
    }
  });

  it("stays on the page when drafts could not be saved", async () => {
    const off = onPrepareReload("persist", () => Promise.reject(new Error("disk full")));
    try {
      expect(await reloadKeepingWork()).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });
});

describe("a view whose files went with an update", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("offers the reload in its panel instead of trying again", async () => {
    const user = userEvent.setup();
    const Settings = gone();
    const onClose = vi.fn();
    renderPart(
      client(NEWER),
      <LazyPanel name="Search" onClose={onClose}>
        <Settings />
      </LazyPanel>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "OwnBase was updated. Reload to open search.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("offers the reload in its dialog", async () => {
    const user = userEvent.setup();
    const Settings = gone();
    renderPart(
      client(NEWER),
      <LazyDialog loading="Loading workspace settings" onClose={() => {}}>
        <Settings />
      </LazyDialog>,
    );
    expect(await screen.findByRole("dialog", { name: "OwnBase was updated" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("still offers Try again when the server was not updated", async () => {
    const Settings = gone();
    renderPart(
      client(OWN),
      <LazyPanel name="Search" onClose={() => {}}>
        <Settings />
      </LazyPanel>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Search could not load.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { lazy, useLayoutEffect, type ComponentType } from "react";
import { act, screen } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { LazyDialog, LazyPanel, lazyView } from "../src/components/LazyView.js";

/** A view whose download the test finishes, or fails, when it chooses. */
function download() {
  let finish!: (view: ComponentType) => void;
  let fail!: (error: Error) => void;
  const loaded = new Promise<{ default: ComponentType }>((resolve, reject) => {
    finish = (view) => resolve({ default: view });
    fail = reject;
  });
  return { View: lazy(() => loaded), finish, fail };
}

afterEach(() => vi.restoreAllMocks());

describe("a panel loaded on first use", () => {
  it("says it is loading, can be closed meanwhile, and then shows the panel", async () => {
    const user = userEvent.setup();
    const { View, finish } = download();
    const onClose = vi.fn();
    render(
      <LazyPanel name="Scheduled messages" onClose={onClose}>
        <View />
      </LazyPanel>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading scheduled messages…");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => finish(() => <aside aria-label="Scheduled">Nothing queued</aside>));
    expect(screen.getByRole("complementary", { name: "Scheduled" })).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("a dialog loaded on first use", () => {
  it("is drawn as soon as it has downloaded, not after React's 300 ms of loading", async () => {
    // React holds the loading state up only as it draws in the app, not inside act().
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    onTestFinished(() => {
      env.IS_REACT_ACT_ENVIRONMENT = before;
    });
    let show!: () => void;
    const drawn = new Promise((resolve) => (show = () => resolve("drawn")));
    const People = () => {
      useLayoutEffect(() => show(), []);
      return <p>Everyone here</p>;
    };
    let finish!: () => void;
    const View = lazyView(
      () =>
        new Promise<{ default: ComponentType }>(
          (resolve) => (finish = () => resolve({ default: People })),
        ),
    );
    render(
      <LazyDialog loading="Loading people" onClose={() => {}}>
        <View />
      </LazyDialog>,
    );
    await screen.findByRole("dialog", { name: "Loading people" });
    finish();
    const late = new Promise((resolve) => setTimeout(() => resolve("still loading"), 200));
    expect(await Promise.race([drawn, late])).toBe("drawn");
  });

  it("says the view could not load, and still closes, when its download fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    const { View, fail } = download();
    const onClose = vi.fn();
    render(
      <LazyDialog loading="Loading channel details" onClose={onClose}>
        <View />
      </LazyDialog>,
    );
    await act(async () => fail(new Error("Failed to fetch dynamically imported module")));
    expect(screen.getByRole("dialog", { name: "This view could not load" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload app" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

import { act, renderHook } from "@testing-library/react";
import { ApiError } from "@ownbase/client-core";
import { describe, expect, it, vi } from "vitest";
import { preloadable, useArrived } from "../src/lib/preloadable.js";
import { useLoad } from "../src/lib/useLoad.js";

/** A server that answers only when told to, remembering each ask. */
function asker() {
  const asks: {
    id: string;
    signal: AbortSignal;
    answer: (value: string | ApiError) => Promise<void>;
    refuse: (error: unknown) => Promise<void>;
  }[] = [];
  const ask = (id: string, signal: AbortSignal) =>
    new Promise<string | ApiError>((resolve, reject) => {
      asks.push({
        id,
        signal,
        answer: (value) => act(async () => resolve(value)),
        refuse: (error) => act(async () => reject(error)),
      });
    });
  return { asks, ask };
}

function load(onValue?: (value: string) => void) {
  const { asks, ask } = asker();
  const hook = renderHook(
    ({ id, again }: { id: string | null; again?: number }) =>
      useLoad((signal) => (id === null ? null : ask(id, signal)), [id], { again, onValue }),
    { initialProps: { id: "a" } as { id: string | null; again?: number } },
  );
  return { asks, ...hook };
}

const refused = new ApiError(500, "internal", "No.");

describe("useLoad", () => {
  it("holds the answer, and says it is loading until then", async () => {
    const { asks, result } = load();
    expect(result.current).toMatchObject({ value: undefined, error: null, loading: true });
    await asks[0]!.answer("one");
    expect(result.current).toMatchObject({ value: "one", error: null, loading: false });
  });

  it("drops a late answer to an older ask, and never shows it for the newer one", async () => {
    const { asks, result, rerender } = load();
    await asks[0]!.answer("one");
    rerender({ id: "b" });
    // Gone in the same render, not one later.
    expect(result.current).toMatchObject({ value: undefined, loading: true });
    rerender({ id: "c" });
    expect(asks[1]!.signal.aborted).toBe(true);
    await asks[2]!.answer("three");
    await asks[1]!.answer("two");
    expect(result.current).toMatchObject({ value: "three", loading: false });
  });

  it("asks again on a new `again`, leaving the value up meanwhile", async () => {
    const { asks, result, rerender } = load();
    await asks[0]!.answer("one");
    rerender({ id: "a", again: 1 });
    expect(result.current).toMatchObject({ value: "one", loading: true });
    await asks[1]!.answer("two");
    expect(result.current).toMatchObject({ value: "two", loading: false });
  });

  it("keeps the value through a failed reload, and the failure until the next answer", async () => {
    const { asks, result } = load();
    await asks[0]!.answer("one");
    act(() => result.current.reload());
    const broken = new Error("offline");
    await asks[1]!.refuse(broken);
    expect(result.current).toMatchObject({ value: "one", error: broken, loading: false });
    act(() => result.current.reload());
    expect(result.current).toMatchObject({ value: "one", error: broken, loading: true });
    await asks[2]!.answer("two");
    expect(result.current).toMatchObject({ value: "two", error: null, loading: false });
  });

  it("is not loading while there is nothing to ask", () => {
    const { asks, result, rerender } = load();
    rerender({ id: null });
    expect(asks).toHaveLength(1);
    expect(result.current).toMatchObject({ value: undefined, error: null, loading: false });
  });

  it("puts a value in place without ending an ask still out", async () => {
    const { asks, result } = load();
    act(() => result.current.set("mine"));
    expect(result.current).toMatchObject({ value: "mine", loading: true });
    await asks[0]!.answer("one");
    act(() => result.current.set((now) => `${now}!`));
    expect(result.current).toMatchObject({ value: "one!", loading: false });
  });

  it("ignores a value set for something no longer asked for", async () => {
    const { asks, result, rerender } = load();
    await asks[0]!.answer("one");
    const { set } = result.current;
    rerender({ id: "b" });
    await asks[1]!.answer(refused);
    act(() => set("mine"));
    expect(result.current).toMatchObject({ value: undefined, error: refused, loading: false });
  });

  it("tells each answer once, and nothing after it is gone", async () => {
    const onValue = vi.fn();
    const { asks, result, unmount } = load(onValue);
    await asks[0]!.answer("one");
    act(() => result.current.set("mine"));
    expect(onValue.mock.calls).toEqual([["one"]]);
    act(() => result.current.reload());
    unmount();
    await asks[1]!.answer("two");
    expect(onValue).toHaveBeenCalledTimes(1);
  });
});

describe("useArrived", () => {
  it("draws the part once it comes, asking again when wanted anew after a failure", async () => {
    const fetches = vi.fn<() => Promise<string>>();
    fetches.mockRejectedValueOnce(new Error("offline")).mockResolvedValue("part");
    const part = preloadable(fetches);
    const onFail = vi.fn();
    const { result, rerender } = renderHook(
      ({ wanted }: { wanted: unknown }) => useArrived(part, wanted, onFail),
      { initialProps: { wanted: null as unknown } },
    );
    expect(fetches).not.toHaveBeenCalled();
    await act(async () => rerender({ wanted: "first" }));
    expect(result.current).toBeNull();
    expect(onFail).toHaveBeenCalledTimes(1);
    await act(async () => rerender({ wanted: "second" }));
    expect(result.current).toBe("part");
    expect(onFail).toHaveBeenCalledTimes(1);
  });
});

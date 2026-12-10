import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { Menu, type MenuItem } from "../src/components/Menu.js";
import { accessibilityProblems } from "./accessibility.js";

afterEach(() => vi.useRealTimers());

function actions(): { items: MenuItem[]; selected: (id: string) => void; calls: string[] } {
  const calls: string[] = [];
  const selected = (id: string) => calls.push(id);
  return {
    calls,
    selected,
    items: [
      { id: "promote", label: "Make admin", onSelect: () => selected("promote") },
      { id: "invite", label: "Allow inviting", disabled: true, onSelect: () => selected("invite") },
      {
        id: "deactivate",
        label: "Deactivate",
        destructive: true,
        onSelect: () => selected("deactivate"),
      },
    ],
  };
}

describe("a menu", () => {
  it("opens from its trigger as a named menu, with no automated accessibility problems", async () => {
    const { items } = actions();
    const user = userEvent.setup();
    render(<Menu label="Actions for Sam Rivera" items={items} />);
    await user.click(screen.getByRole("button", { name: "Actions for Sam Rivera" }));

    const menu = screen.getByRole("menu", { name: "Actions for Sam Rivera" });
    expect(menu).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Make admin" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Deactivate" })).toBeVisible();
    expect(await accessibilityProblems(menu)).toEqual([]);
  });

  it("moves with arrows past disabled items, and Enter chooses and returns focus", async () => {
    const { items, calls } = actions();
    const user = userEvent.setup();
    render(<Menu label="Actions for Sam Rivera" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions for Sam Rivera" });
    await user.click(trigger);

    // The disabled item is skipped: one step down lands on Deactivate.
    expect(screen.getByRole("menuitem", { name: "Make admin" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Deactivate" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Make admin" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Deactivate" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(calls).toEqual(["deactivate"]);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("chooses on click, and closes on Escape with focus back on the trigger", async () => {
    const { items, calls } = actions();
    const user = userEvent.setup();
    render(<Menu label="Actions for Sam Rivera" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions for Sam Rivera" });

    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Make admin" }));
    expect(calls).toEqual(["promote"]);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(calls).toEqual(["promote"]);
  });

  it("leaves on Tab rather than trapping it, with focus back where it started", async () => {
    const { items, calls } = actions();
    const user = userEvent.setup();
    render(<Menu label="Actions for Sam Rivera" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions for Sam Rivera" });
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeVisible();

    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(calls).toEqual([]);
  });
});

describe("a menu whose trigger has a hint", () => {
  function hinted() {
    const { items, calls } = actions();
    render(<Menu label="Actions for Sam Rivera" tooltip="More" items={items} />);
    return { calls, trigger: screen.getByRole("button", { name: "Actions for Sam Rivera" }) };
  }

  it("keeps its trigger while open, and Escape gives focus back to that very button", async () => {
    const user = userEvent.setup();
    const { trigger } = hinted();

    // Opened by pointer.
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeVisible();
    expect(trigger).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Sam Rivera" })).toBe(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    // Opened by keyboard, from where focus came back.
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menuitem", { name: "Make admin" })).toHaveFocus();
    expect(trigger).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe("a menu opened before its items have arrived", () => {
  afterEach(() => {
    vi.doUnmock("../src/components/MenuPanel.js");
    vi.resetModules();
  });

  /** Menu and the notices around it from one fresh copy, since the open menu reads their context. */
  async function freshMenu() {
    const [{ Menu }, { render }] = await Promise.all([
      import("../src/components/Menu.js"),
      import("./render.js"),
    ]);
    return { Menu, render };
  }

  it("opens once they have, with the first item chosen and focus back on the trigger after", async () => {
    // A copy of the module that has not fetched the open menu yet, as in the
    // first moment after the app starts.
    vi.resetModules();
    const fresh = await freshMenu();
    const { items } = actions();
    const user = userEvent.setup();
    fresh.render(<fresh.Menu label="Actions for Sam Rivera" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions for Sam Rivera" });
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    expect(await screen.findByRole("menu", { name: "Actions for Sam Rivera" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Make admin" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

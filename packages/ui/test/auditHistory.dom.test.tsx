import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { AuditEntry, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { AuditHistory } from "../src/components/AuditHistory.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

const owner: User = {
  id: "U_OWNER",
  handle: "owner",
  displayName: "Workspace Owner",
  role: "owner",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

const member: User = { ...owner, id: "U_MEMBER", handle: "member", displayName: "Member" };

type AuditPage = { entries: AuditEntry[]; nextCursor: string | null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function history() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: owner,
    users: { [owner.id]: owner, [member.id]: member },
    status: "online",
  });
  render(
    <ClientContext.Provider value={client}>
      <AuditHistory />
    </ClientContext.Provider>,
  );
  return { client, user: userEvent.setup() };
}

afterEach(() => vi.restoreAllMocks());

describe("Audit history list status", () => {
  it("moves focus from the opener, reports a first-load failure, and retries to a true empty state", async () => {
    const { client, user } = history();
    const firstLoad = deferred<AuditPage>();
    const retryLoad = deferred<AuditPage>();
    const listAudit = spyOnEndpoint(client.api, endpoints.listAudit)
      .mockImplementationOnce(() => firstLoad.promise)
      .mockImplementationOnce(() => retryLoad.promise);

    const opener = screen.getByRole("button", { name: "Show recent changes" });
    opener.focus();
    await user.click(opener);
    const region = screen.getByRole("region", { name: "Recent changes" });
    const status = within(region).getByRole("status");
    expect(region).toHaveFocus();
    expect(status).toHaveTextContent("Loading recent changes…");
    expect(within(region).queryByText("No changes yet.")).not.toBeInTheDocument();

    await act(async () => firstLoad.reject(new Error("offline")));
    expect(within(region).getByRole("alert")).toHaveTextContent(
      "Could not load recent changes. Check your connection and try again.",
    );
    expect(within(region).queryByText("No changes yet.")).not.toBeInTheDocument();

    const retry = within(region).getByRole("button", { name: "Retry" });
    retry.focus();
    await user.keyboard("{Enter}");
    expect(listAudit).toHaveBeenCalledTimes(2);
    expect(listAudit).toHaveBeenNthCalledWith(2, { query: { before: undefined } });
    expect(within(region).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Loading recent changes…");
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");

    await act(async () => retryLoad.resolve({ entries: [], nextCursor: null }));
    expect(within(region).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("No changes yet.");
    expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
    expect(status.parentElement).toHaveFocus();
    expect(await accessibilityProblems(region)).toEqual([]);
  });
});

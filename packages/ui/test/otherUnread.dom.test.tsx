import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Api, ApiError } from "@ownbase/client-core";
import { endpoints, type UnreadSummary } from "@ownbase/protocol";
import {
  OTHER_UNREAD_EVERY_MS,
  useOtherWorkspacesUnread,
  type UnreadSource,
} from "../src/lib/otherUnread.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Only the open workspace keeps a connection, so the rail asks the others what
 * waits there now and then: on a timer while the window is seen, at once when
 * it is focused again, and never for one that cannot answer.
 */
const design: UnreadSource = { url: "http://design.test", token: "test-token-design" };
const garden: UnreadSource = { url: "http://garden.test", token: "test-token-garden" };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A way to ask each workspace, answering what the test says it holds now. */
function answering(holds: Record<string, UnreadSummary | Error>) {
  const asked: string[] = [];
  const makeApi = (url: string, token: string) => {
    const api = new Api(url, token);
    spyOnEndpoint(api, endpoints.unreadSummary).mockImplementation(async () => {
      asked.push(url);
      const answer = holds[url];
      if (!answer || answer instanceof Error) throw answer ?? new ApiError(404, "not_found");
      return answer;
    });
    return api;
  };
  return { asked, makeApi };
}

const settle = () => act(async () => {});

describe("what waits in the workspaces not open", () => {
  it("is asked at once, then every so often, and kept by address", async () => {
    vi.useFakeTimers();
    const holds: Record<string, UnreadSummary | Error> = {
      [design.url]: { mentions: 2, unread: true },
      [garden.url]: { mentions: 0, unread: false },
    };
    const { asked, makeApi } = answering(holds);
    const { result } = renderHook(() => useOtherWorkspacesUnread([design, garden], makeApi));
    await settle();
    expect(result.current).toEqual({
      [design.url]: { mentions: 2, unread: true },
      [garden.url]: { mentions: 0, unread: false },
    });
    expect(asked).toEqual([design.url, garden.url]);

    holds[garden.url] = { mentions: 0, unread: true };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OTHER_UNREAD_EVERY_MS);
    });
    expect(result.current[garden.url]).toEqual({ mentions: 0, unread: true });
  });

  it("shows nothing for one that cannot answer: an older server, an ended sign-in, no connection", async () => {
    const { makeApi } = answering({
      [design.url]: new ApiError(401, "unauthorized"),
      [garden.url]: new TypeError("Failed to fetch"),
    });
    const { result } = renderHook(() => useOtherWorkspacesUnread([design, garden], makeApi));
    await settle();
    expect(result.current).toEqual({});
  });
});

import { vi, type Mock } from "vitest";
import type { AnswerOf, Endpoint } from "@ownbase/protocol";
import type { Api, CallArgs } from "@ownbase/client-core";

type Call<E extends Endpoint> = (...args: CallArgs<E>) => Promise<AnswerOf<E>>;

interface Routed {
  real: Api["call"];
  spies: Map<Endpoint, Mock>;
}

const routed = new WeakMap<Api, Routed>();

/**
 * A spy on one endpoint's calls through `api.call`, as `vi.spyOn` gives for
 * a method: it calls the server until told otherwise, and records the
 * call's input and options. Other endpoints still reach the server.
 */
export function spyOnEndpoint<E extends Endpoint>(api: Api, endpoint: E): Mock<Call<E>> {
  let route = routed.get(api);
  if (!route || !vi.isMockFunction(api.call)) {
    const real = api.call.bind(api) as Api["call"];
    const spies = new Map<Endpoint, Mock>();
    vi.spyOn(api, "call").mockImplementation(((asked: Endpoint, ...args: unknown[]) => {
      const spy = spies.get(asked);
      return spy ? spy(...args) : (real as (...a: unknown[]) => unknown)(asked, ...args);
    }) as Api["call"]);
    route = { real, spies };
    routed.set(api, route);
  }
  const real = route.real as unknown as (endpoint: E, ...args: CallArgs<E>) => Promise<AnswerOf<E>>;
  const spy = vi.fn<Call<E>>((...args) => real(endpoint, ...args));
  route.spies.set(endpoint, spy);
  return spy;
}

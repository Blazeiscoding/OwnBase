import { vi, type Mock } from "vitest";
import type { AnswerOf, Endpoint } from "@ownbase/protocol";
import type { Api, CallArgs } from "../src/index.js";

/** A call's input as a test reads it: its ids as strings, and its body or query there. */
type Read<I> = {
  [K in keyof I]-?: K extends "params" ? { [P in keyof I[K]]: string } : NonNullable<I[K]>;
};
type Call<E extends Endpoint> = (
  input: Read<NonNullable<CallArgs<E>[0]>>,
  opts?: CallArgs<E>[1],
) => Promise<E["answer"] extends { kind: "bytes" } ? Blob : AnswerOf<E>>;
type AnyCall = (this: Api, endpoint: Endpoint, ...args: unknown[]) => Promise<unknown>;

interface Routed {
  originals: { call: AnyCall; callBytes: AnyCall };
  spies: Map<Endpoint, Mock>;
}

const routed = new WeakMap<object, Routed>();

/**
 * A spy on one endpoint's calls through `api.call` or `api.callBytes`, as
 * `vi.spyOn` gives for a method: it calls the server until told otherwise,
 * and records the call's input and options. Other endpoints still reach the
 * server. Given `Api.prototype`, it spies on every client's calls.
 */
export function spyOnEndpoint<E extends Endpoint>(api: Api, endpoint: E): Mock<Call<E>> {
  let route = routed.get(api);
  if (!route || !vi.isMockFunction(api.call)) {
    if (vi.isMockFunction(api.call))
      throw new Error("Api.prototype is spied on already: spy on this endpoint there too");
    const originals = {
      call: api.call,
      callBytes: api.callBytes,
    } as unknown as Routed["originals"];
    const spies = new Map<Endpoint, Mock>();
    for (const way of ["call", "callBytes"] as const)
      vi.spyOn(api, way).mockImplementation(function (
        this: Api,
        asked: Endpoint,
        ...args: unknown[]
      ) {
        const spy = spies.get(asked);
        return spy ? spy.apply(this, args) : originals[way].call(this, asked, ...args);
      } as never);
    route = { originals, spies };
    routed.set(api, route);
  }
  const original = route.originals[endpoint.answer.kind === "bytes" ? "callBytes" : "call"];
  const spy = vi.fn(function (this: Api, ...args: unknown[]) {
    return original.call(this, endpoint, ...args);
  }) as unknown as Mock<Call<E>>;
  route.spies.set(endpoint, spy);
  return spy;
}

/** Calls one endpoint past any spy on it, for a stub that hands on to the server. */
export function pastSpies<E extends Endpoint>(api: Api, endpoint: E): Call<E> {
  const call = Object.getPrototypeOf(api).call as Api["call"];
  return (input, opts) =>
    call.apply(api, [endpoint, input, opts] as unknown as Parameters<Api["call"]>) as ReturnType<
      Call<E>
    >;
}

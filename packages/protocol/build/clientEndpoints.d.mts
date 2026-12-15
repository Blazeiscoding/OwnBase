/** Types for clientEndpoints.mjs, for the build configs and tests that use it. */
import type { Plugin } from "vite";

/** The fields of a route a client reads; the client builds drop the rest. */
export const CLIENT_FIELDS: ReadonlySet<string>;
export function clientEndpoints(): Plugin;

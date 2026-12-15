import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { parseSync, transformWithOxc } from "vite";
import { endpoints } from "@ownbase/protocol";
import {
  CLIENT_FIELDS,
  clientEndpoints,
} from "../../../packages/protocol/build/clientEndpoints.mjs";

// The client builds (apps/web, the desktop renderer) trim the endpoints table
// to what a client reads. These check the trimmed table route by route against
// the one the server uses.

const TABLE = resolve(import.meta.dirname, "../../../packages/protocol/src/endpoints.ts");

interface Node {
  type: string;
  [key: string]: unknown;
}

/** The table as the client builds see it: TypeScript made JavaScript, then trimmed. */
async function trimmedRoutes(): Promise<Map<string, Record<string, unknown>>> {
  const js = (await transformWithOxc(readFileSync(TABLE, "utf8"), TABLE)).code;
  const transform = clientEndpoints().transform as (
    this: unknown,
    code: string,
    id: string,
  ) => { code: string } | null;
  const out = transform.call(
    {
      parse: (code: string) => parseSync(TABLE.replace(/\.ts$/, ".js"), code).program,
      error: (message: string) => {
        throw new Error(message);
      },
    },
    js,
    TABLE,
  );
  if (!out) throw new Error("the plugin left the endpoints table alone");

  const routes = new Map<string, Record<string, unknown>>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as Node;
    if (n.type === "VariableDeclarator" && (n.id as { name?: string }).name === "endpoints") {
      for (const prop of (n.init as { properties: Node[] }).properties) {
        const name = (prop.key as { name: string }).name;
        const call = prop.value as { callee: { name: string }; arguments: Node[] };
        expect(call.callee.name, name).toBe("endpoint");
        const fields: Record<string, unknown> = {};
        for (const field of (call.arguments[0] as unknown as { properties: Node[] }).properties) {
          const value = field.value as Node;
          fields[(field.key as { name: string }).name] =
            value.type === "Literal" ? value.value : value.type;
        }
        routes.set(name, fields);
      }
      return;
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(parseSync(TABLE.replace(/\.ts$/, ".js"), out.code).program);
  return routes;
}

it("keeps how to call each route and who may, and nothing else", async () => {
  const routes = await trimmedRoutes();
  expect([...routes.keys()].sort()).toEqual(Object.keys(endpoints).sort());
  for (const [name, fields] of routes) {
    const route = endpoints[name as keyof typeof endpoints] as unknown as Record<string, unknown>;
    for (const field of Object.keys(fields)) expect(CLIENT_FIELDS.has(field), name).toBe(true);
    expect(fields.method, name).toBe(route.method);
    expect(fields.path, name).toBe(route.path);
    expect(fields.access, name).toBe(route.access);
    // A route that names its own wait keeps it; endpoint() fills in the rest.
    if (fields.timeoutMs !== undefined) expect(fields.timeoutMs, name).toBe(route.timeoutMs);
  }
});

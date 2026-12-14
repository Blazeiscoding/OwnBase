// A build plugin for the clients (apps/web, the desktop renderer). The
// endpoints table in src/endpoints.ts is shared with the server, which reads
// every field of a route; a client reads only how to call it (`method`, `path`,
// `timeoutMs`, in client-core's transport.ts) and who may (`access`, which
// client-core's selectors.ts uses to hide what a role cannot do). This drops
// the other fields from each `endpoint({ ... })` in the client's copy, which
// takes about 7 kB off the script every visit downloads
// (scripts/check-web-bundle.mjs).
// Types are untouched: it runs on the JavaScript the TypeScript became.

/**
 * The fields a client reads. Anything else in a route is the server's; a
 * client that starts reading another must add it here.
 */
export const CLIENT_FIELDS = new Set(["method", "path", "timeoutMs", "access"]);

const TABLE = /[\\/]packages[\\/]protocol[\\/]src[\\/]endpoints\.ts$/;

/** @returns {import("vite").Plugin} */
export function clientEndpoints() {
  return {
    name: "ownbase-client-endpoints",
    apply: "build",
    transform(code, id) {
      if (!TABLE.test(id.split("?")[0])) return null;
      const program = this.parse(code);
      /** @type {[number, number][]} */
      const cuts = [];
      let routes = 0;
      visit(program, (node) => {
        if (
          node.type !== "CallExpression" ||
          node.callee.type !== "Identifier" ||
          node.callee.name !== "endpoint" ||
          node.arguments.length !== 1 ||
          node.arguments[0].type !== "ObjectExpression"
        )
          return;
        routes++;
        const props = node.arguments[0].properties;
        props.forEach((prop, i) => {
          const name =
            prop.type === "Property" && !prop.computed
              ? prop.key.type === "Identifier"
                ? prop.key.name
                : prop.key.value
              : undefined;
          if (name === undefined) {
            this.error(
              `${id}: an endpoint has a spread or computed field, which this cannot judge`,
            );
          }
          if (CLIENT_FIELDS.has(name)) return;
          // From this field to the next one (or the closing brace), so the
          // comma after it goes too.
          const end = i + 1 < props.length ? props[i + 1].start : node.arguments[0].end - 1;
          cuts.push([prop.start, end]);
        });
      });
      if (routes === 0) this.error(`${id}: found no endpoint({ ... }) to trim`);
      let out = code;
      for (const [start, end] of cuts.sort((a, b) => b[0] - a[0])) {
        out = out.slice(0, start) + out.slice(end);
      }
      return { code: out, map: null };
    },
  };
}

function visit(node, fn) {
  if (!node || typeof node.type !== "string") return;
  fn(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) visit(child, fn);
    else if (value && typeof value === "object" && typeof value.type === "string") visit(value, fn);
  }
}

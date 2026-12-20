import { expect, it } from "vitest";
import { endpoints, extensionRoutes, type EndpointSpec } from "../src/index.js";

/**
 * Who may call each endpoint, one line each, checked against the copy in the
 * repository (S2). The role table is tested on its own; what no test catches
 * is one endpoint given the wrong level, such as `admin` mistyped as
 * `member`. Here that shows as a changed line in review.
 *
 * After a deliberate change, `pnpm exec vitest run test/accessSnapshot.test.ts -u`
 * in packages/protocol rewrites the file.
 */

function confirmWords(confirm: EndpointSpec["confirm"]): string {
  if (confirm === undefined) return "";
  if (confirm === true) return "confirm";
  if (confirm === false) return "no confirm";
  return `confirm with ${confirm.join(", ")}`;
}

it("matches the access table in the repository", async () => {
  // An extension's routes have no path of their own until it is mounted.
  const table = Object.entries<Omit<EndpointSpec, "path"> & { path?: string }>({
    ...endpoints,
    ...extensionRoutes,
  }).sort(([a], [b]) => (a < b ? -1 : 1));
  const width = Math.max(...table.map(([name]) => name.length));
  const lines = table.map(([name, e]) =>
    [
      name.padEnd(width),
      e.access.padEnd(6),
      confirmWords(e.confirm).padEnd(30),
      e.method.padEnd(6),
      e.path ?? "(extension)",
    ]
      .join("  ")
      .replace(/\s+$/, ""),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./endpointAccess.txt");
});

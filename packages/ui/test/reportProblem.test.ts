import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REPORT_WHERE, bugReportUrl } from "../src/lib/reportProblem.js";

/** The bug form's fields, read from the form itself, so a renamed one fails here. */
function bugForm() {
  const yml = readFileSync(
    new URL("../../../.github/ISSUE_TEMPLATE/bug_report.yml", import.meta.url),
    "utf8",
  );
  const ids = [...yml.matchAll(/^\s+id: (\S+)$/gm)].map((m) => m[1]);
  const where = yml.slice(
    yml.indexOf("id: where"),
    yml.indexOf("validations", yml.indexOf("id: where")),
  );
  const options = [...where.matchAll(/^\s+- (.+)$/gm)].map((m) => m[1]!.trim());
  return { ids, options };
}

describe("the link to the bug form", () => {
  it("fills the version, where and system fields, encoded", () => {
    const url = new URL(
      bugReportUrl({
        version: "Server: v0.2.0-alpha.37, protocol 2, build abc1234 & more",
        where: "Desktop app",
        system: "Windows, desktop app",
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://github.com/Blazeiscoding/OwnBase/issues/new",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      template: "bug_report.yml",
      version: "Server: v0.2.0-alpha.37, protocol 2, build abc1234 & more",
      where: "Desktop app",
      system: "Windows, desktop app",
    });
    // Nothing else from the report travels in the address.
    expect([...url.searchParams.keys()]).toHaveLength(4);
  });

  it("names only fields and options the form has", () => {
    const { ids, options } = bugForm();
    expect(ids).toEqual(expect.arrayContaining(["version", "where", "system"]));
    for (const where of REPORT_WHERE) expect(options).toContain(where);
  });
});

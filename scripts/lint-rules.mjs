// OwnBase's own lint rules, as an ESLint-style plugin that oxlint loads as
// "ownbase" (.oxlintrc.json's jsPlugins). They use only the parts of ESLint's
// rule API that oxlint's JavaScript plugins offer.
import { posix } from "node:path";
import serverAreas, { ASSEMBLY } from "./server-areas.mjs";
import allowances from "./test-sleep-allowances.mjs";

const SLEEP =
  "A test that sleeps waits on the clock: wait for what it needs (vi.waitFor, expect.poll, an event), or use fake timers. " +
  "A wait that is the point of the test gets a disable comment that says why.";
const OVER =
  "This file has {{found}} sleeps and its allowance in scripts/test-sleep-allowances.mjs is {{allowed}}: " +
  "wait for what the test needs instead of adding one.";

const LOOPS = new Set([
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
]);

/** True for 0, or no delay at all: one turn of the event loop, not a sleep. */
function isFlush(delay) {
  return !delay || (delay.type === "Literal" && delay.value === 0);
}

/** The executor's first parameter, if node is `new Promise((resolve) => ...)`. */
function resolverName(node) {
  if (node.type !== "NewExpression" || node.callee.type !== "Identifier") return null;
  if (node.callee.name !== "Promise") return null;
  const executor = node.arguments[0];
  if (!executor || !/FunctionExpression$/.test(executor.type)) return null;
  const first = executor.params[0];
  return first && first.type === "Identifier" ? first.name : null;
}

/** Inside a loop: a pause between polls of a condition, not a sleep. */
function inLoop(node) {
  for (let up = node.parent; up; up = up.parent) if (LOOPS.has(up.type)) return true;
  return false;
}

/** The file's path from the repository root, with forward slashes. */
function repoPath(context) {
  const file = (context.filename ?? context.getFilename()).replace(/\\/g, "/");
  const cwd = (context.cwd ?? context.getCwd()).replace(/\\/g, "/");
  return file.startsWith(cwd + "/") ? file.slice(cwd.length + 1) : file;
}

const noRealSleep = {
  meta: {
    type: "problem",
    docs: { description: "Disallow real sleeps in tests" },
    schema: [],
    messages: { sleep: SLEEP, over: OVER },
  },
  create(context) {
    const allowed = allowances[repoPath(context)]?.count ?? 0;
    const found = [];
    // Names that node:timers/promises' setTimeout was imported as.
    const promiseTimers = new Set();
    const sleep = (node) => {
      if (!inLoop(node)) found.push(node);
    };
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "node:timers/promises" && node.source.value !== "timers/promises")
          return;
        for (const s of node.specifiers) {
          if (s.type === "ImportSpecifier" && s.imported.name === "setTimeout")
            promiseTimers.add(s.local.name);
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        // Playwright's page.waitForTimeout(ms).
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.property.name === "waitForTimeout"
        ) {
          sleep(node);
          return;
        }
        if (callee.type !== "Identifier") return;
        // await setTimeout(ms) from node:timers/promises.
        if (promiseTimers.has(callee.name)) {
          if (!isFlush(node.arguments[0])) sleep(node);
          return;
        }
        // new Promise((resolve) => setTimeout(resolve, ms)).
        if (callee.name !== "setTimeout" || isFlush(node.arguments[1])) return;
        const callback = node.arguments[0];
        if (!callback || callback.type !== "Identifier") return;
        for (let up = node.parent; up; up = up.parent) {
          if (up.type === "NewExpression") {
            if (resolverName(up) === callback.name) sleep(node);
            return;
          }
        }
      },
      "Program:exit"() {
        if (found.length <= allowed) return;
        for (const node of found) {
          if (allowed === 0) context.report({ node, messageId: "sleep" });
          else
            context.report({
              node,
              messageId: "over",
              data: { found: String(found.length), allowed: String(allowed) },
            });
        }
      },
    };
  },
};

// zod's own `z` export (and its default) holds all of zod, locales included,
// so the single-file server would carry it in 64 languages (370 kB). The
// namespace import lets the bundler leave out what nobody uses.
const zodNamespace = {
  meta: {
    type: "problem",
    docs: { description: 'Import zod as `import * as z from "zod"`' },
    schema: [],
    messages: {
      zod: 'Write import * as z from "zod". Its own z holds all of zod, so the single-file server would carry it in 64 languages (370 kB).',
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "zod") return;
        for (const s of node.specifiers) {
          const whole =
            s.type === "ImportDefaultSpecifier" ||
            (s.type === "ImportSpecifier" && (s.imported.name ?? s.imported.value) === "z");
          if (whole) context.report({ node: s, messageId: "zod" });
        }
      },
    };
  },
};

// node-saml loads at the first SAML request, with import() where it is used.
// A value import anywhere else would load it as every server starts.
const nodeSamlTypesOnly = {
  meta: {
    type: "problem",
    docs: { description: "Import only types from node-saml" },
    schema: [],
    messages: {
      saml: "Import only types from node-saml here and load it with import() where it is used, or every server loads it as it starts.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        // Only `import type`: under verbatimModuleSyntax, `import { type X }`
        // stays in the output as `import {}`, which still loads the module.
        if (node.source.value === "@node-saml/node-saml" && node.importKind !== "type")
          context.report({ node, messageId: "saml" });
      },
    };
  },
};

// A feature of the server imports only the areas server-areas.mjs lists for it.
const SERVER = "packages/server/src/";
const serverAreasRule = {
  meta: {
    type: "problem",
    docs: { description: "Keep the server's areas to the imports listed for them" },
    schema: [],
    messages: {
      area: "{{from}} does not use {{to}}. Move what both need into core, or pass it in where the server is put together; if they belong together, add it in scripts/server-areas.mjs.",
      assembly:
        "{{file}} puts the server together, so {{from}} takes what it needs from it as an argument.",
    },
  },
  create(context) {
    const file = repoPath(context);
    const [from, inside] = file.startsWith(SERVER) ? file.slice(SERVER.length).split("/") : [];
    if (!inside) return {};
    const uses = serverAreas[from];
    const check = (node) => {
      const source = node.source?.value;
      if (typeof source !== "string" || !source.startsWith(".")) return;
      const target = posix.join(posix.dirname(file), source);
      if (!target.startsWith(SERVER)) return;
      const [to, within] = target.slice(SERVER.length).split("/");
      if (!within) {
        const { name } = posix.parse(to);
        // The command line starts the server, and naming one of its types loads nothing.
        if (from !== "cli" && node.importKind !== "type" && ASSEMBLY.includes(name))
          context.report({ node, messageId: "assembly", data: { from, file: `${name}.ts` } });
        return;
      }
      if (to === from || to === "core" || to === "events" || uses?.includes(to)) return;
      if (from === "events" && within === "events.js") return;
      context.report({ node, messageId: "area", data: { from, to } });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

export default {
  meta: { name: "ownbase" },
  rules: {
    "no-real-sleep": noRealSleep,
    "zod-namespace-import": zodNamespace,
    "node-saml-types-only": nodeSamlTypesOnly,
    "server-areas": serverAreasRule,
  },
};

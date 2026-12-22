// OwnBase's own lint rules, as an ESLint-style plugin that oxlint loads as
// "ownbase" (.oxlintrc.json's jsPlugins). They use only the parts of ESLint's
// rule API that oxlint's JavaScript plugins offer.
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

export default {
  meta: { name: "ownbase" },
  rules: {
    "no-real-sleep": noRealSleep,
    "zod-namespace-import": zodNamespace,
    "node-saml-types-only": nodeSamlTypesOnly,
  },
};

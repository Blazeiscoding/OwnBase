import { config } from "zod";

// Zod compiles a fast parser for each object schema with `new Function`, and
// probes for that once, as the first schema is built. The app's content
// security policy forbids eval, so in a browser the probe only fails, and
// Firefox reports it as a policy violation. Every schema here imports
// zod from this file, so the setting is in place before the first one.
// package.json names this file as having side effects: otherwise the bundler
// follows the re-export straight to zod and drops the setting. The server
// keeps the compiled parsers.
//
// Import it as `import * as z`, here and from "zod" itself. zod's own `z` is
// an object holding all of zod, so a bundler keeps every part of it, with its
// messages in 64 languages, where it drops what a namespace never names.
if ("document" in globalThis) config({ jitless: true });

export * from "zod";

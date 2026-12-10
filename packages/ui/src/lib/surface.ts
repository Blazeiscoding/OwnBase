/**
 * Which app this code was built into, stamped in at compile time by
 * apps/web/vite.config.ts ("web"), the desktop renderer's config ("desktop")
 * and packages/ui/vitest.config.ts ("web"). It is a literal in the build, so a
 * branch on it is dropped with everything only that branch imports: the
 * desktop download leaves out what only the browser client draws.
 *
 * `platform.kind` says the same at run time but keeps both branches. Check
 * both, since the desktop renderer opened in a plain browser (dev) falls back
 * to the web platform.
 */
declare global {
  const __OWNBASE_SURFACE__: "desktop" | "web";
}

export {};

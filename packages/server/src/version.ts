/**
 * The server's version, kept apart from the server itself so that what only
 * needs to name it (a backup's manifest, a discovery announcement) does not
 * load the HTTP server, sockets and discovery to do so (REV-07).
 */
export const SERVER_VERSION = "0.2.0";

/** Stamped in by the build (IMP-08); not defined when the server runs from source. */
declare const __OWNBASE_BUILD__:
  | { version: string; revision: string; dirty: boolean | null; inputs: string; builtAt: string }
  | undefined;

/** Which source this server was built from, or null when it runs from source. */
export const SERVER_BUILD =
  typeof __OWNBASE_BUILD__ === "undefined"
    ? null
    : { revision: __OWNBASE_BUILD__.revision, dirty: __OWNBASE_BUILD__.dirty };

/** Set when the Release workflow built this server (apps/server-cli/tsup.config.ts). */
declare const __OWNBASE_RELEASE__: boolean | undefined;

/**
 * The release this server is, such as 0.2.0-alpha.186, or null when the
 * Release workflow did not build it. Only a release looks for a newer one:
 * a build from source has no release to be behind.
 */
export const SERVER_RELEASE: string | null =
  typeof __OWNBASE_RELEASE__ !== "undefined" &&
  __OWNBASE_RELEASE__ &&
  typeof __OWNBASE_BUILD__ !== "undefined"
    ? __OWNBASE_BUILD__.version
    : null;

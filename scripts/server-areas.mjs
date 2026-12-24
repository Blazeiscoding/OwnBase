// Which areas of packages/server/src may import which: the lint rule
// ownbase/server-areas holds them to it. An area is a folder there. Each may
// use itself, `core`, `events` and the small files at the root; what else it
// uses is listed here, so a new tie between two features is a decision someone
// sees rather than an import. Type imports count: they tie two areas as well.

/** Files at the root that put the server together. An area takes only types from them. */
export const ASSEMBLY = ["extensionHost", "gateway", "index", "main", "server"];

/** What each area uses beyond that. `cli` starts the server and works on its files. */
export default {
  accounts: ["channels", "people", "welcome"],
  admin: ["backups", "files", "messages"],
  ai: ["huddles", "messages"],
  apps: ["gifs", "messages"],
  backups: ["files"],
  channels: ["scheduled"],
  cli: ["backups", "huddles", "import"],
  core: [],
  email: ["accounts", "people"],
  emoji: ["import"],
  // The registry gathers every feature's events, from its events.ts alone.
  events: [],
  files: ["backups"],
  gifs: [],
  groups: [],
  huddles: ["cli", "messages"],
  import: ["backups", "emoji", "people"],
  messages: ["files", "gifs"],
  people: ["scheduled"],
  polls: [],
  push: [],
  reminders: ["messages"],
  saved: ["messages"],
  scheduled: ["messages"],
  search: ["messages"],
  sharing: ["files", "messages"],
  threads: ["messages"],
  welcome: ["messages"],
};

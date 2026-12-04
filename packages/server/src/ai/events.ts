import type { EphemeralRegistry } from "../events/registry.js";

/** Whether AI is on and which features (K30), told to everyone signed in, whose menus offer them. */
export const aiEphemeral = {
  "workspace.ai": "everyone",
} as const satisfies Partial<EphemeralRegistry>;

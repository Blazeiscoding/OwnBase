import type { ID } from "./entities.js";

// A file of its own so the app fetches it with the welcome message's settings,
// not on its first screen.

/**
 * `#name` written as a word, for each channel given by that name, turned into
 * its `<#id>` link (K26): an admin writes the welcome message as people read
 * it, and the link follows the channel through a rename. Names are matched
 * without regard to case; a name no channel has stays as written.
 */
export function linkChannelNames(text: string, channels: { id: ID; name?: string }[]): string {
  const byName = new Map<string, ID>();
  for (const channel of channels)
    if (channel.name) byName.set(channel.name.toLowerCase(), channel.id);
  return text.replaceAll(/(^|[\s(])#([\p{L}\p{N}_-]+)/gu, (whole, before: string, name: string) => {
    const id = byName.get(name.toLowerCase());
    return id ? `${before}<#${id}>` : whole;
  });
}

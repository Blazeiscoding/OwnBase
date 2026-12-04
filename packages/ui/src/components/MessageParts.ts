/*
 * What only some messages carry, fetched as the workspace opens rather than in
 * the first download: a note about a call nobody answered (E10), a GIF (K21),
 * a slash command's private answer, a forward (E1) and a linked message's card.
 */
export { CallNote } from "./CallNote.js";
export { GifImage } from "./GifImage.js";
export { DroppedEphemeralsNotice, EphemeralRow } from "./EphemeralRows.js";
export { ForwardCard } from "./ForwardCard.js";
export { LinkedMessageCard } from "./LinkedMessageCard.js";

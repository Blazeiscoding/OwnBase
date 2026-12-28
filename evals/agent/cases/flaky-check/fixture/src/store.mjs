import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

/** Keeps notes in one JSON file, written beside it first so a crash never leaves half a file. */
export function openStore(file) {
  let saves = 0;
  return {
    async save(notes) {
      const next = `${file}.${++saves}`;
      // A virus scanner now and then holds the file for a moment.
      if (Math.random() < 0.15) await wait(12);
      writeFileSync(next, JSON.stringify(notes));
      renameSync(next, file);
    },
    async load() {
      return JSON.parse(readFileSync(file, "utf8"));
    },
  };
}

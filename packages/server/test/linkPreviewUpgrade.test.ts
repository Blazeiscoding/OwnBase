import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openDbAtVersion } from "../src/db.js";
import { Store } from "../src/store.js";

/**
 * Upgrading to link preview pictures kept once (v81). Before it, each preview
 * row held its own copy of its picture; after it, each different picture is
 * kept once and every preview that showed it points at it.
 */
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ownbase-preview-upgrade-"));
  file = join(dir, "workspace.db");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const LOGO = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(5000, 1)]);
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(8000, 2)]);
/** A preview's picture as the store reads it, its bytes as a Buffer to compare. */
const pictureOf = (store: Store, id: string) => {
  const image = store.messages.previewImage(id);
  return image ? { bytes: Buffer.from(image.bytes), type: image.type } : null;
};

function seedAtV80() {
  const older = openDbAtVersion(file, 80);
  older.exec(`
    INSERT INTO users (id, handle, display_name, password_hash, salt, created_at)
      VALUES ('U1', 'owner', 'Owner', '', '', 0);
    INSERT INTO channels (id, type, name, creator_id, created_at)
      VALUES ('C1', 'public', 'general', 'U1', 0);
  `);
  const message = older.prepare(
    "INSERT INTO messages (id, channel_id, user_id, text, seq, created_at) VALUES (?, 'C1', 'U1', ?, ?, 0)",
  );
  const preview = older.prepare(
    `INSERT INTO link_previews (id, message_id, position, url, title, description, site_name,
       image, image_type, image_width, image_height, removed, created_at)
     VALUES (?, ?, 0, ?, 'Title', '', 'Site', ?, ?, ?, ?, ?, 0)`,
  );
  const rows: [string, Buffer | null, string | null, number][] = [
    ["P1", LOGO, "image/png", 0],
    ["P2", LOGO, "image/png", 0],
    ["P3", LOGO, "image/png", 0],
    ["P4", PHOTO, "image/jpeg", 0],
    ["P5", null, null, 0],
    ["P6", null, null, 1],
  ];
  rows.forEach(([id, image, type, removed], i) => {
    message.run(`M${i}`, `https://site.example/${i}`, i + 1);
    const sized = image ? 100 : null;
    preview.run(id, `M${i}`, `https://site.example/${i}`, image, type, sized, sized, removed);
  });
  const stored = older
    .prepare("SELECT COUNT(image) AS count, SUM(length(image)) AS bytes FROM link_previews")
    .get() as { count: number; bytes: number };
  older.close();
  return stored;
}

describe("upgrading to link preview pictures kept once", () => {
  it("keeps each different picture once, shown by every preview that had it", () => {
    const before = seedAtV80();
    expect(before).toEqual({ count: 4, bytes: 3 * LOGO.length + PHOTO.length });

    const db = openDb(file, undefined, { backupBeforeUpgrade: false });
    try {
      const after = db
        .prepare("SELECT COUNT(*) AS count, SUM(length(image)) AS bytes FROM link_preview_images")
        .get();
      expect(after).toEqual({ count: 2, bytes: LOGO.length + PHOTO.length });
      const columns = (db.prepare("PRAGMA table_info(link_previews)").all() as { name: string }[])
        .map((c) => c.name)
        .filter((name) => name.startsWith("image"));
      expect(columns.sort()).toEqual(["image_height", "image_id", "image_width"]);

      const store = new Store(db);
      for (const id of ["P1", "P2", "P3"])
        expect(pictureOf(store, id)).toEqual({ bytes: LOGO, type: "image/png" });
      expect(pictureOf(store, "P4")).toEqual({ bytes: PHOTO, type: "image/jpeg" });
      expect(pictureOf(store, "P5")).toBeNull();
      expect(pictureOf(store, "P6")).toBeNull();

      // The logo stays while a preview shows it, and goes with the last one.
      db.exec("DELETE FROM link_previews WHERE id IN ('P1', 'P2')");
      expect(pictureOf(store, "P3")).toEqual({ bytes: LOGO, type: "image/png" });
      db.exec("DELETE FROM messages WHERE id = 'M2'");
      expect(db.prepare("SELECT image_type FROM link_preview_images ORDER BY id").all()).toEqual([
        { image_type: "image/jpeg" },
      ]);
    } finally {
      db.close();
    }
  });
});

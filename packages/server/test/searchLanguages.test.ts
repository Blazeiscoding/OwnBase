import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseSearchQuery } from "@ownbase/protocol";
import { openDb } from "../src/db.js";
import { Store } from "../src/store.js";

/**
 * Chinese, Japanese and Thai put no spaces between words, and Korean often
 * runs a compound together. A search for a word from the middle of such a
 * sentence finds it, and English and accented words are found as before.
 */
let directory: string;
let db: DatabaseSync;
let store: Store;
let reader: string;
let channel: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ownbase-search-languages-"));
  db = openDb(join(directory, "workspace.db"));
  store = new Store(db);
  reader = store.people.create({
    handle: "ana",
    displayName: "Ana",
    passwordHash: "",
    salt: "",
    role: "member",
  }).id;
  channel = store.channels.create({
    type: "public",
    name: "general",
    creatorId: reader,
    memberIds: [reader],
  }).id;
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function post(text: string): string {
  return store.messages.create({
    channelId: channel,
    userId: reader,
    text,
    threadRootId: null,
    nonce: null,
  });
}

/** The words of every message the search finds, newest first. */
function find(query: string): string[] {
  return store.search
    .search(reader, parseSearchQuery(query, { timeZone: "UTC" }), 50)
    .map((m) => m.text);
}

describe("words inside a sentence written without spaces", () => {
  it.each([
    ["Chinese", "我们明天部署新版本", ["部署", "版本", "明天"]],
    ["Japanese", "明日新しいバージョンをデプロイします", ["デプロイ", "バージョン", "新しい"]],
    ["Korean", "신규버전을 배포합니다", ["버전", "배포"]],
    ["Thai", "พรุ่งนี้เราจะปรับใช้เวอร์ชันใหม่", ["ปรับใช้", "เวอร์ชัน"]],
  ])("finds a %s message by a word from its middle", (_, text, words) => {
    post(text);
    post("something else entirely");
    for (const word of words) expect(find(word), word).toEqual([text]);
  });
});

describe("other forms of a word", () => {
  it("finds an accented word searched without the accent", () => {
    post("meet at the café at noon");
    expect(find("cafe")).toEqual(["meet at the café at noon"]);
  });
});

describe("the index follows every change to a message", () => {
  it("as it is posted, edited and deleted", () => {
    const id = post("我们明天部署新版本");
    expect(find("部署")).toHaveLength(1);
    store.messages.edit(id, "明日新しいバージョンをデプロイします");
    expect(find("部署")).toEqual([]);
    expect(find("デプロイ")).toEqual(["明日新しいバージョンをデプロイします"]);
    store.messages.delete(id);
    expect(find("デプロイ")).toEqual([]);
  });

  it("when retention removes it", () => {
    post("พรุ่งนี้เราจะปรับใช้เวอร์ชันใหม่");
    expect(find("ปรับใช้")).toHaveLength(1);
    store.messages.purgeBefore(Date.now() + 1000);
    expect(find("ปรับใช้")).toEqual([]);
  });
});

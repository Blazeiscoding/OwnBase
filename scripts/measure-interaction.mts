/**
 * How the web client feels while it is in use, on a slow computer: the built
 * client in headless Chromium with its processor slowed (`--throttle`), in a
 * workspace of 200 people and 60 channels with a long, mixed busy channel.
 *
 *  - typing: a key press to the frame that shows it, with and without the
 *    mention list open;
 *  - switch: a click in the sidebar to the first messages painted, for a
 *    conversation not seen yet and for one seen before;
 *  - receive, receiveLong: main-thread time per message at five a second, in
 *    the open channel (50 rows on screen, or the 300 it holds at most) and in
 *    others;
 *  - scroll: back through about 1,000 messages: long tasks, slow frames,
 *    nodes and heap;
 *  - open: the quick switcher, search, the emoji and reaction pickers and
 *    People, the first time and after, and a key press in the ones with a field.
 *
 * The workspace is seeded once into `--data` and copied for each run, so runs
 * compare. Needs `pnpm --filter @ownbase/web build` first.
 *
 *   pnpm --filter @ownbase/server exec tsx ../../scripts/measure-interaction.mts \
 *     [--data=<folder>] [--only=typing,switch] [--throttle=4] [--rounds=1] \
 *     [--web=<build>] [--trace=<folder>] [--out=interaction.json]
 *
 * `--trace` writes a trace of each stage there, to open in DevTools, which
 * slows it down: do not compare those figures with a run without it.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type CDPSession, type Page } from "@playwright/test";
import { createWorkspaceServer, type WorkspaceServer } from "../packages/server/src/index.js";
import { pngFromRows } from "../tests/e2e/support/server.js";
import { check } from "./build-identity.mjs";

const value = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const throttle = Number(value("throttle") ?? 4);
const rounds = Number(value("rounds") ?? 1);
const only = value("only")?.split(",");
const traces = value("trace");
const out = value("out");
/** Another build of the client, such as an unminified one for reading profiles. */
const given = value("web");
const WEB = given ? resolve(given) : resolve(import.meta.dirname, "../apps/web/dist");
const PASSWORD = "password123";
const PEOPLE = 200;
const CHANNELS = 60;
const DIRECT = 15;
const HISTORY = 2000;
/** Channels with a page of history or more, for switching between. */
const VISITED = 12;

const say = (text: string) => process.stderr.write(`${text}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let state = 7;
/** A small seeded generator, so every seeding makes the same workspace. */
const random = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return state / 2 ** 32;
};
const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
const WORDS =
  "the release plan design review ship friday numbers budget customer bug fix deploy staging meeting notes draft proposal roadmap sprint launch photo sketch mockup".split(
    " ",
  );
const sentence = (length: number) => Array.from({ length }, () => pick(WORDS)).join(" ");

interface Seeded {
  /** The signed-in reader, and everyone who writes. */
  reader: string;
  writers: { id: string; token: string }[];
  busy: string;
  /** Name, id and newest message of each channel to switch to. */
  visits: { name: string; id: string; newest: string }[];
}

/** Calls the server at `base`, answering its JSON. */
const caller =
  (base: string) =>
  async <T = any,>(method: string, path: string, token?: string, body?: unknown): Promise<T> => {
    const form = body instanceof FormData || body instanceof Blob;
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body instanceof Blob ? { "content-type": body.type } : {}),
        ...(body === undefined || form ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : form ? (body as BodyInit) : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  };

function picture(width: number, height: number) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  const hue = Math.floor(random() * 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows[at] = (hue + (x >> 3) + Math.floor(random() * 16)) & 255;
      rows[at + 1] = y & 255;
      rows[at + 2] = 255 - hue;
    }
  return new Blob([new Uint8Array(pngFromRows(width, height, rows, 6))], { type: "image/png" });
}

async function seed(base: string): Promise<Seeded> {
  const call = caller(base);
  const register = (handle: string, displayName: string) =>
    call("POST", "/api/auth/register", undefined, { handle, displayName, password: PASSWORD });
  const owner = await register("reader", "Reader");
  const people = [];
  for (let from = 0; from < PEOPLE - 1; from += 2)
    people.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(2, PEOPLE - 1 - from) }, (_, i) =>
          register(
            `person${from + i}`,
            `${pick(["Ana", "Ben", "Chen", "Dana", "Eli", "Fatima"])} ${pick(["Moss", "Okafor", "Silva", "Tanaka"])} ${from + i}`,
          ),
        ),
      )),
    );
  const writers = people.slice(0, 30).map((p) => ({ id: p.user.id as string, token: p.token }));
  for (const name of ["shipit", "party", "thanks"])
    await call("POST", `/api/emoji?name=${name}`, owner.token, picture(64, 64));

  const channels: { name: string; id: string }[] = [];
  for (let i = 0; i < CHANNELS; i++) {
    const name = i === 0 ? "busy" : `${pick(WORDS)}-${i}`;
    const { channel } = await call("POST", "/api/channels", owner.token, { type: "public", name });
    channels.push({ name, id: channel.id });
  }
  for (const [i, channel] of channels.entries())
    if (i <= VISITED + 20)
      for (const writer of writers.slice(0, i === 0 ? 30 : 8))
        await call("POST", `/api/channels/${channel.id}/join`, writer.token, {});

  const text = (i: number) => {
    const kind = i % 20;
    if (kind === 3) return `Look at https://example.com/${pick(WORDS)}/${i} ${sentence(8)}`;
    if (kind === 7)
      return `${sentence(5)}\n\`\`\`ts\nconst ${pick(WORDS)} = await fetch("/api/${i}");\nif (!answer.ok) throw new Error("no");\nreturn answer.json();\n\`\`\``;
    if (kind === 9 || kind === 15) return `<@${pick(writers).id}> ${sentence(9)} :shipit:`;
    if (kind === 11) return `*${sentence(3)}* and _${sentence(2)}_ with \`${pick(WORDS)}\` 🎉`;
    if (kind === 13) return `- ${sentence(4)}\n- ${sentence(5)}\n- ${sentence(3)}`;
    return sentence(4 + (i % 25));
  };
  const fill = async (channel: string, count: number, by: typeof writers) => {
    let writer = pick(by);
    let last = "";
    for (let i = 0; i < count; i++) {
      if (random() < 0.65) writer = pick(by);
      const fileIds: string[] = [];
      if (i % 100 === 50) {
        const form = new FormData();
        form.append("file", picture(640, 480), `photo-${i}.png`);
        fileIds.push(
          (await call("POST", `/api/channels/${channel}/files`, writer.token, form)).file.id,
        );
      }
      const { message } = await call("POST", `/api/channels/${channel}/messages`, writer.token, {
        text: text(i),
        ...(fileIds.length ? { fileIds } : {}),
      });
      last = message.id;
      if (i % 8 === 0)
        for (const reactor of by.slice(0, 1 + (i % 5)))
          await call(
            "PUT",
            `/api/messages/${last}/reactions/${encodeURIComponent(pick(["👍", "🎉", ":party:"]))}`,
            reactor.token,
          );
      if (i % 25 === 0)
        for (let r = 0; r < 3; r++)
          await call("POST", `/api/channels/${channel}/messages`, pick(by).token, {
            text: sentence(6),
            threadRootId: last,
          });
    }
    return last;
  };
  const busy = channels[0]!.id;
  await fill(busy, HISTORY, writers);
  const visits = [];
  for (const channel of channels.slice(1, 1 + VISITED))
    visits.push({ ...channel, newest: await fill(channel.id, 80, writers.slice(0, 8)) });
  for (const channel of channels.slice(1 + VISITED, 21 + VISITED))
    await fill(channel.id, 3, writers.slice(0, 8));
  for (const writer of writers.slice(0, DIRECT)) {
    const { channel } = await call("POST", "/api/channels", writer.token, {
      type: "dm",
      memberIds: [owner.user.id],
    });
    await call("POST", `/api/channels/${channel.id}/messages`, writer.token, { text: sentence(5) });
  }
  // Read everything, or a long channel would open at its first unread.
  const { channels: all } = await call("GET", "/api/channels", owner.token);
  for (const channel of all) {
    const { messages } = await call(
      "GET",
      `/api/channels/${channel.id}/messages?limit=1`,
      owner.token,
    );
    if (messages[0])
      await call("POST", `/api/channels/${channel.id}/read`, owner.token, { seq: messages[0].seq });
  }
  return { reader: owner.token, writers, busy, visits };
}

const listen = (dataDir: string) =>
  createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: false,
    webDistPath: WEB,
  });

/** Long tasks, slow frames, and the time from an input to the frame that shows it. */
const PROBE = () => {
  const w = window as any;
  w.__probe = { long: [], frames: [], keys: [] };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) w.__probe.long.push(e.duration);
  }).observe({ type: "longtask" });
  /** Notes how long each frame took, from now on; asking for every frame costs time itself. */
  w.__frames = () => {
    let last = performance.now();
    const frame = (now: number) => {
      w.__probe.frames.push(now - last);
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  /** Runs once the frame being made now has been painted. */
  w.__painted = (done: () => void) =>
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = done;
      port2.postMessage(0);
    });
  addEventListener(
    "keydown",
    (event) => w.__painted(() => w.__probe.keys.push(performance.now() - event.timeStamp)),
    true,
  );
  /** From the next press or click until `ready` is true and painted. */
  w.__until = (ready: string) =>
    new Promise<number>((done) => {
      const test = new Function(`return ${ready}`);
      let from = 0;
      const start = (event: Event) => {
        if (from) return;
        from = event.timeStamp;
        const look = () =>
          test() ? w.__painted(() => done(performance.now() - from)) : requestAnimationFrame(look);
        look();
      };
      for (const kind of ["keydown", "click", "measure"])
        addEventListener(kind, start, { capture: true, once: true });
    });
};

const results: Record<string, number[]> = {};
const note = (name: string, ...values: number[]) => (results[name] ??= []).push(...values);
const at = (sorted: number[], q: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;

const kept = value("data");
const data = kept ? resolve(kept) : mkdtempSync(join(tmpdir(), "ownbase-interaction-"));
const run = mkdtempSync(join(tmpdir(), "ownbase-interaction-run-"));
let server: WorkspaceServer | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const stale = given ? [] : check(["web"]);
  if (stale.length) throw new Error(`the web client is not built:\n${stale.join("\n")}`);
  const seededFile = join(data, "seeded.json");
  if (!existsSync(seededFile)) {
    say("seeding…");
    mkdirSync(data, { recursive: true });
    const seeding = await listen(join(data, "workspace"));
    const seeded = await seed(`http://127.0.0.1:${seeding.port}`);
    await seeding.stop();
    writeFileSync(seededFile, JSON.stringify(seeded));
  }
  const seeded = JSON.parse(readFileSync(seededFile, "utf8")) as Seeded;
  cpSync(join(data, "workspace"), join(run, "workspace"), { recursive: true });
  server = await listen(join(run, "workspace"));
  const base = `http://127.0.0.1:${server.port}`;
  const call = caller(base);
  browser = await chromium.launch();
  // A stage that cannot find its way fails soon, not after half a minute.
  const PATIENCE = 10_000;

  const viewport = { width: 1280, height: 800 };
  const setup = await browser.newContext({ viewport });
  const signIn = await setup.newPage();
  await signIn.goto(base);
  await signIn.getByLabel("Username", { exact: true }).waitFor();
  const tab = signIn.getByRole("tab", { name: "Sign in", exact: true }).first();
  if (await tab.isVisible().catch(() => false)) await tab.click();
  await signIn.getByLabel("Username", { exact: true }).fill("reader");
  await signIn.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await signIn.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await signIn.locator("textarea").waitFor();
  const storageState = await setup.storageState({ indexedDB: true });
  await setup.close();

  let current = "";
  /** A fresh page in the busy channel, settled and then slowed down. */
  const open = async () => {
    const context = await browser!.newContext({ storageState, viewport });
    // tsx names the functions it compiles with a helper the page does not have.
    await context.addInitScript("window.__name = (f) => f");
    await context.addInitScript(PROBE);
    const page = await context.newPage();
    page.setDefaultTimeout(PATIENCE);
    page.on("pageerror", (error) => say(`page: ${error}`));
    await page.goto(`${base}/#/c/${seeded.busy}`);
    await page.getByRole("textbox", { name: "Message #busy", exact: true }).waitFor();
    await page.locator("[data-mid]").nth(40).waitFor({ state: "attached" });
    await sleep(1500);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    if (traces) {
      mkdirSync(traces, { recursive: true });
      await browser!.startTracing(page, {
        path: join(traces, `${current}.json`),
        categories: [
          "devtools.timeline",
          "disabled-by-default-v8.cpu_profiler",
          "blink.user_timing",
        ],
      });
    }
    const close = async () => {
      if (traces) await browser!.stopTracing();
      await context.close();
    };
    return { page, cdp, close };
  };
  const metrics = async (cdp: CDPSession) =>
    Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
    ) as Record<string, number>;
  /** Main-thread milliseconds spent while `work` runs, by kind. */
  const spent = async (cdp: CDPSession, work: () => Promise<unknown>) => {
    const before = await metrics(cdp);
    await work();
    const after = await metrics(cdp);
    const ms = (name: string) => (after[name]! - before[name]!) * 1000;
    return {
      task: ms("TaskDuration"),
      script: ms("ScriptDuration"),
      layout: ms("LayoutDuration"),
      style: ms("RecalcStyleDuration"),
    };
  };
  const probe = (page: Page) =>
    page.evaluate(() => {
      const w = window as any;
      const seen = w.__probe;
      w.__probe = { long: [], frames: [], keys: [] };
      return seen as { long: number[]; frames: number[]; keys: number[] };
    });
  const type = async (page: Page, text: string, gap = 60) => {
    for (const key of text) {
      await page.keyboard.press(key === " " ? "Space" : key);
      await sleep(gap);
    }
    await sleep(150);
  };
  /** How long from doing `act` until `ready` holds in the page and is painted. */
  const until = async (page: Page, ready: string, act: () => Promise<unknown>) => {
    const waiting = page.evaluate((r) => (window as any).__until(r) as Promise<number>, ready);
    await sleep(50);
    await act();
    return Promise.race([
      waiting,
      sleep(20_000).then(() => {
        throw new Error(`never ready: ${ready}`);
      }),
    ]);
  };

  /** Five messages a second for six seconds, and what each cost the page. */
  const stream = async (
    page: Page,
    cdp: CDPSession,
    label: string,
    channelOf: (i: number) => string,
  ) => {
    const COUNT = 30;
    const idle = await spent(cdp, () => sleep(1500));
    await probe(page);
    const began = Date.now();
    const cost = await spent(cdp, async () => {
      for (let i = 0; i < COUNT; i++) {
        const writer = seeded.writers[i % 8]!;
        await Promise.all([
          call("POST", `/api/channels/${channelOf(i)}/messages`, writer.token, {
            text: sentence(12),
          }),
          sleep(200),
        ]);
      }
      await sleep(300);
    });
    const quiet = (idle.task / 1500) * (Date.now() - began);
    note(`receive: main thread per idle second, ${label}`, idle.task / 1.5);
    note(`receive: main thread per message, ${label}`, (cost.task - quiet) / COUNT);
    note(`receive: script per message, ${label}`, cost.script / COUNT);
    note(`receive: layout per message, ${label}`, cost.layout / COUNT);
    note(`receive: style per message, ${label}`, cost.style / COUNT);
    note(`receive: longest task, ${label}`, Math.max(0, ...(await probe(page)).long));
  };

  const stages: Record<string, () => Promise<void>> = {
    async typing() {
      const { page, cdp, close } = await open();
      const box = page.getByRole("textbox", { name: "Message #busy", exact: true });
      await box.click();
      await type(page, "warm up ");
      await probe(page);
      const typed = "the numbers for the design review are ready now";
      const cost = await spent(cdp, () => type(page, typed));
      note("typing: key to paint", ...(await probe(page)).keys);
      note("typing: main thread per key", cost.task / typed.length);
      for (const name of ["an", "be", "si"]) {
        await type(page, " @");
        await probe(page);
        const named = await spent(cdp, () => type(page, name));
        note("typing: key to paint, mention list", ...(await probe(page)).keys);
        note("typing: main thread per key, mention list", named.task / name.length);
        await page.keyboard.press("Escape");
      }
      await close();
    },
    async switch() {
      const { page, close } = await open();
      const visit = async (kind: string, { id, newest }: Seeded["visits"][number]) => {
        const row = page.locator(`[data-conversation="${id}"] .channel-row`);
        await probe(page);
        const ms = await until(page, `!!document.querySelector('[data-mid="${newest}"]')`, () =>
          // As a pointer does it: the row takes focus as it is pressed.
          row.evaluate((el) => {
            (el as HTMLElement).focus();
            (el as HTMLElement).click();
          }),
        );
        await sleep(400);
        note(`switch: ${kind}`, ms);
        note(`switch: ${kind}, longest task`, Math.max(0, ...(await probe(page)).long));
      };
      for (const place of seeded.visits) await visit("first visit", place);
      for (const place of seeded.visits) await visit("return visit", place);
      await close();
    },
    async receive() {
      const { page, cdp, close } = await open();
      await stream(page, cdp, "open channel, 50 rows", () => seeded.busy);
      await stream(page, cdp, "other channels, 80 rows", (i) => seeded.visits[i % VISITED]!.id);
      await close();
    },
    async receiveLong() {
      const { page, cdp, close } = await open();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      // Up until the window holds all it will, then back to the newest.
      const history = page.getByLabel("Message history");
      for (let i = 0; i < 40 && (await page.locator("[data-mid]").count()) < 280; i++) {
        await history.evaluate((el) => (el.scrollTop = 0));
        await sleep(250);
      }
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await sleep(800);
      note("receive: rows held", await page.locator("[data-mid]").count());
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
      await sleep(500);
      await stream(page, cdp, "open channel, long", () => seeded.busy);
      await stream(page, cdp, "other channels, long", (i) => seeded.visits[i % VISITED]!.id);
      await close();
    },
    async scroll() {
      const { page, cdp, close } = await open();
      const before = await metrics(cdp);
      note("scroll: nodes before", before.Nodes!);
      note("scroll: heap before, MiB", before.JSHeapUsedSize! / 2 ** 20);
      await probe(page);
      await page.evaluate(() => (window as any).__frames());
      // A flick at a time, one frame each, until 1,000 messages have gone by.
      const cost = await spent(cdp, () =>
        page.evaluate(async () => {
          const el = document.querySelector<HTMLElement>('[aria-label="Message history"]')!;
          const seen = new Set<string>();
          const frame = () => new Promise(requestAnimationFrame);
          for (let i = 0; i < 6000 && seen.size < 1000; i++) {
            el.scrollBy(0, -120);
            await frame();
            if (i % 5 === 0)
              for (const row of el.querySelectorAll<HTMLElement>("[data-mid]"))
                seen.add(row.dataset.mid!);
          }
        }),
      );
      const seen = await probe(page);
      const slow = seen.frames.filter((f) => f > 50);
      note("scroll: main thread, all", cost.task);
      note("scroll: script, all", cost.script);
      note("scroll: layout and style, all", cost.layout + cost.style);
      note("scroll: long tasks", seen.long.length);
      note(
        "scroll: long tasks, total",
        seen.long.reduce((a, b) => a + b, 0),
      );
      note("scroll: longest task", Math.max(0, ...seen.long));
      note("scroll: frames over 50 ms", slow.length);
      note("scroll: frame time", ...seen.frames);
      await cdp.send("HeapProfiler.collectGarbage");
      const after = await metrics(cdp);
      note("scroll: nodes after", after.Nodes!);
      note("scroll: heap after, MiB", after.JSHeapUsedSize! / 2 ** 20);
      note("scroll: rows held", await page.locator("[data-mid]").count());
      await close();
    },
    async open() {
      const { page, close } = await open();
      const dialog = (inside: string) =>
        `!!document.querySelector('[role=dialog] ${inside}, dialog ${inside}')`;
      const gone = async () => {
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await sleep(400);
      };
      for (const visit of ["first", "again", "again"]) {
        note(
          `open: quick switcher, ${visit}`,
          await until(page, dialog('[aria-label="Channel or person"]'), () =>
            page.keyboard.press("Control+k"),
          ),
        );
        await probe(page);
        await type(page, "ben");
        note("open: key in the quick switcher", ...(await probe(page)).keys);
        await gone();
        note(
          `open: search, ${visit}`,
          await until(page, dialog('[aria-label="Search messages"]'), () =>
            page.keyboard.press("Control+f"),
          ),
        );
        await gone();
        const emoji = page.getByRole("button", { name: "Insert emoji", exact: true });
        note(
          `open: emoji picker, ${visit}`,
          await until(
            page,
            `document.querySelectorAll('[data-section] [data-i]').length > 20`,
            () => emoji.click(),
          ),
        );
        await page.getByLabel("Search emoji", { exact: true }).click();
        await probe(page);
        await type(page, "smi");
        note("open: key in the emoji picker", ...(await probe(page)).keys);
        await page.keyboard.press("Escape");
        await page.getByLabel("Search emoji", { exact: true }).waitFor({ state: "detached" });
        await sleep(400);
        await page.locator("[data-mid]").last().hover();
        const react = page.getByRole("button", { name: "Add a reaction", exact: true }).last();
        await react.waitFor();
        await sleep(300);
        note(
          `open: reaction picker, ${visit}`,
          await until(
            page,
            `document.querySelectorAll('[data-section] [data-i]').length > 20`,
            () => react.evaluate((el) => (el as HTMLElement).click()),
          ),
        );
        await gone();
        note(
          `open: People, ${visit}`,
          await until(
            page,
            `document.querySelectorAll('[role=dialog] li, dialog li').length > 100`,
            () =>
              page.evaluate((hash) => {
                window.dispatchEvent(new Event("measure"));
                location.hash = hash;
              }, `#/c/${seeded.busy}/d/people`),
          ),
        );
        await page.getByPlaceholder("Search by name or handle").click();
        await probe(page);
        await type(page, "ben");
        note("open: key in People", ...(await probe(page)).keys);
        // The first Escape clears what was typed.
        await page.keyboard.press("Escape");
        await gone();
      }
      await close();
    },
  };

  for (let round = 0; round < rounds; round++)
    for (const [name, stage] of Object.entries(stages)) {
      if (only && !only.includes(name)) continue;
      say(`${name} (${round + 1}/${rounds})`);
      current = name;
      await stage();
    }

  const table = Object.fromEntries(
    Object.entries(results).map(([name, values]) => {
      const sorted = [...values].sort((a, b) => a - b);
      const round = (n = NaN) => +n.toFixed(1);
      return [
        name,
        {
          n: sorted.length,
          p50: round(at(sorted, 0.5)),
          p95: round(at(sorted, 0.95)),
          min: round(sorted[0]),
          max: round(sorted.at(-1)),
        },
      ];
    }),
  );
  if (out)
    writeFileSync(
      out,
      JSON.stringify({ throttle, rounds, cpu: cpus()[0]?.model, results: table }, null, 2) + "\n",
    );
  console.table(table);
} finally {
  await browser?.close();
  await server?.stop();
  rmSync(run, { recursive: true, force: true });
  if (!kept) rmSync(data, { recursive: true, force: true });
}

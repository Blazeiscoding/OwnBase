import { test, expect, type Page } from "@playwright/test";
import { base, claimCode, eachScenarioHasAWorkspace } from "../support/workspace.js";
import { register, signIn } from "../support/auth.js";
import { skipDeviceCheck, mediaContext, silentMicrophone, trackPeers } from "../support/media.js";
import { savedToken } from "../support/device.js";

// Huddles and calls between browsers: sound, cameras, WebRTC and ringing.

eachScenarioHasAWorkspace();

test("two people in a huddle hear each other and see a camera, in every browser @smoke", async ({
  browser,
  browserName,
}) => {
  const a = await mediaContext(browser, browserName);
  const b = await mediaContext(browser, browserName);
  try {
    const alice = await a.newPage();
    const bobby = await b.newPage();
    for (const page of [alice, bobby]) {
      await trackPeers(page);
      await skipDeviceCheck(page);
    }
    await signIn(alice, "alice");
    await signIn(bobby, "bobby");
    test.skip(
      await alice.evaluate(() => typeof RTCPeerConnection === "undefined"),
      "This build of the browser has no WebRTC (Playwright's WebKit on Windows).",
    );
    await alice.getByRole("button", { name: "Start a huddle", exact: true }).click();
    await expect(alice.getByText("Huddle in #general", { exact: true })).toBeVisible();
    await bobby.getByRole("button", { name: "Join the huddle with alice", exact: true }).click();
    for (const page of [alice, bobby]) {
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as any).peers.some((p: RTCPeerConnection) => p.connectionState === "connected"),
          ),
        )
        .toBe(true);
      await expect
        .poll(() =>
          page.evaluate(async () => {
            let bytes = 0;
            for (const pc of (window as any).peers as RTCPeerConnection[])
              (await pc.getStats()).forEach((r) => {
                if (r.type === "inbound-rtp" && r.kind === "audio") bytes += r.bytesReceived;
              });
            return bytes;
          }),
        )
        .toBeGreaterThan(0);
    }
    await alice.getByRole("button", { name: "Camera", exact: true, pressed: false }).click();
    await expect
      .poll(() =>
        bobby
          .locator("video")
          .evaluateAll((videos) => videos.some((v) => (v as HTMLVideoElement).videoWidth > 0)),
      )
      .toBe(true);
    const stage = bobby.getByRole("region", { name: "Huddle call" });
    await expect(stage.getByRole("group", { name: "alice", exact: true })).toBeVisible();
    await alice.getByRole("button", { name: "Leave", exact: true }).click();
    await bobby.getByRole("button", { name: "Leave", exact: true }).click();
    await expect
      .poll(() =>
        alice.evaluate(() =>
          (window as any).peers.every((p: RTCPeerConnection) => p.connectionState === "closed"),
        ),
      )
      .toBe(true);
  } finally {
    await a.close().catch(() => {});
    await b.close().catch(() => {});
  }
});

test("someone who reloads during a call and joins again sees and is heard within seconds @smoke", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Tried in Chromium and Firefox only.");
  const a = await mediaContext(browser, browserName);
  const b = await mediaContext(browser, browserName);
  try {
    const alice = await a.newPage();
    const bobby = await b.newPage();
    for (const page of [alice, bobby]) {
      await trackPeers(page);
      await skipDeviceCheck(page);
    }
    await signIn(alice, "alice");
    await signIn(bobby, "bobby");
    const join = bobby.getByRole("button", { name: /^Join the huddle with / });
    const seesCamera = () =>
      bobby
        .locator("video")
        .evaluateAll((videos) => videos.some((v) => (v as HTMLVideoElement).videoWidth > 0));
    await alice.getByRole("button", { name: "Start a huddle", exact: true }).click();
    await alice.getByRole("button", { name: "Camera", exact: true, pressed: false }).click();
    await join.click();
    await expect.poll(seesCamera).toBe(true);

    // The new page has none of the last one's connections, and Alice's end of
    // the one between them still looks fine to her for another 15 seconds.
    await bobby.reload();
    await join.click();
    const soon = { timeout: 5_000 };
    await Promise.all([
      expect.poll(seesCamera, soon).toBe(true),
      expect
        .poll(
          () =>
            alice.evaluate(async () => {
              // Only the connection made after the reload: Firefox never
              // answers getStats on one that closes meanwhile, as the first does.
              const [, fresh] = (window as any).peers as RTCPeerConnection[];
              if (!fresh) return false;
              let bytes = 0;
              for (const report of (await fresh.getStats()).values())
                if (report.type === "inbound-rtp" && report.kind === "audio")
                  bytes += report.bytesReceived;
              return bytes > 0;
            }),
          soon,
        )
        .toBe(true),
    ]);
  } finally {
    await a.close().catch(() => {});
    await b.close().catch(() => {});
  }
});

for (const broken of [false, true])
  test(`a silent microphone ${
    broken ? "does not hide a broken noise filter" : "does not hold up joining"
  }, and is heard once it speaks`, async ({ browser, browserName }) => {
    const a = await mediaContext(browser, browserName);
    const b = await mediaContext(browser, browserName);
    try {
      const alice = await a.newPage();
      const bobby = await b.newPage();
      for (const page of [alice, bobby]) await skipDeviceCheck(page);
      await trackPeers(alice);
      await silentMicrophone(bobby);
      // A filter that runs but gives out only silence, as one whose model did not load.
      if (broken)
        await bobby.addInitScript(() => {
          const filter = AudioWorkletNode.prototype as any;
          const connect = filter.connect;
          filter.connect = function (this: AudioWorkletNode, to: AudioNode) {
            const nothing = this.context.createGain();
            nothing.gain.value = 0;
            connect.call(this, nothing);
            return nothing.connect(to);
          };
        });
      await signIn(alice, "alice");
      await signIn(bobby, "bobby");
      await alice.getByRole("button", { name: "Start a huddle", exact: true }).click();
      await bobby.getByRole("button", { name: /^Join the huddle with / }).click();
      await expect(bobby.getByRole("button", { name: "Leave", exact: true })).toBeVisible();

      const opened: { browserSuppression: boolean; joinedAfter?: number }[] = await bobby.evaluate(
        () => (window as any).microphones,
      );
      expect(opened.map((microphone) => microphone.browserSuppression)).toEqual(
        broken ? [false, true] : [false],
      );
      // It waited 3 s for the microphone to make a sound.
      if (!broken) expect(opened[0]!.joinedAfter).toBeLessThan(2500);

      /** How much sound has reached Alice so far. */
      const heard = () =>
        alice.evaluate(async () => {
          let energy = 0;
          for (const pc of (window as any).peers as RTCPeerConnection[])
            for (const report of (await pc.getStats()).values())
              if (report.type === "inbound-rtp" && report.kind === "audio")
                energy += report.totalAudioEnergy ?? 0;
          return energy;
        });
      await bobby.evaluate(() => (window as any).speak());
      await expect.poll(heard).toBeGreaterThan(0.001);
    } finally {
      await a.close().catch(() => {});
      await b.close().catch(() => {});
    }
  });

test(
  "two people register, chat, become friends, reconnect, and exchange real WebRTC media",
  { tag: "@unowned" },
  async ({ browser }, info) => {
    const a = await browser.newContext({
      permissions: ["microphone", "camera"],
      viewport: { width: 1280, height: 820 },
    });
    const b = await browser.newContext({
      permissions: ["microphone", "camera"],
      viewport: { width: 1280, height: 820 },
    });
    const alice = await a.newPage();
    const bob = await b.newPage();
    const errors: string[] = [];
    for (const page of [alice, bob]) {
      page.on("pageerror", (err) => errors.push(err.message));
      // A blocked resource is reported to the console rather than thrown, so it
      // would slip past the page-error check above on its own.
      page.on("console", (m) => {
        if (m.text().includes("Content Security Policy")) errors.push(m.text());
      });
      await page.addInitScript(() => {
        const Original = window.RTCPeerConnection;
        (window as any).peers = [];
        window.RTCPeerConnection = class extends Original {
          constructor(config?: RTCConfiguration) {
            super(config);
            (window as any).peers.push(this);
          }
        };
        // The fake microphone plays a tone, not speech, and strong noise
        // suppression takes a tone out as noise. The browser's own leaves it
        // for the level meter to report. Taken in once, as a saved choice.
        localStorage.setItem(
          "ownbase:call-preferences",
          JSON.stringify({ joinMuted: false, noiseFilter: false, devicesChecked: true }),
        );
      });
    }
    try {
      // A reverse proxy removes the localhost claim bypass. The owner can still
      // complete setup in the browser, including correcting an invalid code.
      await expect.poll(() => claimCode.length).toBeGreaterThan(0);
      await alice.route("**/api/**", (route) =>
        route.continue({
          headers: { ...route.request().headers(), "x-forwarded-for": "192.0.2.10" },
        }),
      );
      await register(alice, "alice", claimCode);
      await alice.unroute("**/api/**");
      await register(bob, "bobby");
      await alice.locator("textarea").fill("Hello from Alice — live delivery");
      await alice.locator("textarea").press("Enter");
      await expect(
        bob.getByText("Hello from Alice — live delivery", { exact: true }),
      ).toBeVisible();
      // A screen reader hears a message as it arrives in the open conversation.
      const bobHears = bob.getByRole("log", { name: "New messages", exact: true });
      await expect(bobHears).toHaveText("alice: Hello from Alice — live delivery");
      await alice.getByRole("button", { name: "Friends", exact: true }).click();
      await alice.getByRole("tab", { name: "Add friends", exact: true }).click();
      await alice.getByRole("button", { name: "Add friend", exact: true }).click();
      await bob.getByRole("button", { name: "Friends, 1 new" }).click();
      await bob.getByRole("tab", { name: "Requests (1)", exact: true }).click();
      await bob.getByRole("button", { name: "Accept", exact: true }).click();
      await alice.getByRole("tab", { name: "Friends", exact: true }).click();
      await expect(alice.getByRole("button", { name: "Remove friend" })).toBeVisible();
      await alice.keyboard.press("Escape");
      await bob.keyboard.press("Escape");
      await b.setOffline(true);
      await alice.locator("textarea").fill("Message while Bob is offline");
      await alice.locator("textarea").press("Enter");
      await b.setOffline(false);
      await expect(bob.getByText("Message while Bob is offline", { exact: true })).toBeVisible();
      await alice.getByRole("button", { name: "Start a huddle", exact: true }).click();
      await expect(alice.getByText("Huddle in #general", { exact: true })).toBeVisible();
      await bob.getByRole("button", { name: "Join the huddle with alice", exact: true }).click();
      for (const page of [alice, bob]) {
        await expect
          .poll(() =>
            page.evaluate(() =>
              (window as any).peers.some(
                (p: RTCPeerConnection) => p.connectionState === "connected",
              ),
            ),
          )
          .toBe(true);
        await expect
          .poll(() =>
            page.evaluate(async () => {
              let bytes = 0;
              for (const pc of (window as any).peers as RTCPeerConnection[])
                (await pc.getStats()).forEach((r) => {
                  if (r.type === "inbound-rtp" && r.kind === "audio") bytes += r.bytesReceived;
                });
              return bytes;
            }),
          )
          .toBeGreaterThan(0);
      }
      // The fake capture device plays a tone, so the level meter has something
      // real to report: each side should see the other light up as talking.
      for (const page of [alice, bob]) {
        await expect
          .poll(() => page.locator(".ring-online").count(), { timeout: 15_000 })
          .toBeGreaterThan(0);
      }
      await alice.getByRole("button", { name: "Camera", exact: true, pressed: false }).click();
      await expect
        .poll(() =>
          bob
            .locator("video")
            .evaluateAll((videos) => videos.some((v) => (v as HTMLVideoElement).videoWidth > 0)),
        )
        .toBe(true);
      // The video opens the call, with Alice named on her tile.
      const bobStage = bob.getByRole("region", { name: "Huddle call" });
      await expect(bobStage.getByRole("group", { name: "alice", exact: true })).toBeVisible();
      await alice.getByRole("button", { name: "Mute microphone", pressed: false }).click();
      await expect(
        alice.getByRole("button", { name: "Mute microphone", pressed: true }),
      ).toBeVisible();
      // Muting is signalled, not guessed: Bob's copy of Alice says so.
      await expect(
        bobStage.getByRole("group", { name: "alice, muted", exact: true }),
      ).toBeVisible();
      await alice.screenshot({ path: info.outputPath("workspace.png") });
      await alice.getByRole("button", { name: "Leave", exact: true }).click();
      await bob.getByRole("button", { name: "Leave", exact: true }).click();
      await expect
        .poll(() =>
          alice.evaluate(() =>
            (window as any).peers.every((p: RTCPeerConnection) => p.connectionState === "closed"),
          ),
        )
        .toBe(true);
      expect(errors).toEqual([]);
    } finally {
      for (const [name, page] of [
        ["alice", alice],
        ["bob", bob],
      ] as const) {
        const diagnostics = await page
          .evaluate(async () =>
            Promise.all(
              ((window as any).peers ?? []).map(async (pc: RTCPeerConnection) => ({
                connection: pc.connectionState,
                senders: pc.getSenders().map((s) => ({
                  kind: s.track?.kind,
                  enabled: s.track?.enabled,
                  state: s.track?.readyState,
                })),
                stats: [...(await pc.getStats()).values()].filter((r) =>
                  ["inbound-rtp", "outbound-rtp", "media-source"].includes(r.type),
                ),
              })),
            ),
          )
          .catch(() => null);
        await info.attach(`${name}-rtc`, {
          body: JSON.stringify(diagnostics, null, 2),
          contentType: "application/json",
        });
      }
      await a.close().catch(() => {});
      await b.close().catch(() => {});
    }
  },
);

test("a huddle in a direct message rings the other browser, which can decline, answer or miss it (E10)", async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000);
  const a = await mediaContext(browser, browserName);
  const b = await mediaContext(browser, browserName);
  try {
    const alice = await a.newPage();
    const bob = await b.newPage();
    for (const page of [alice, bob]) await skipDeviceCheck(page);
    await signIn(alice, "alice");
    await signIn(bob, "bobby");
    test.skip(
      await alice.evaluate(() => typeof RTCPeerConnection === "undefined"),
      "This build of the browser has no WebRTC (Playwright's WebKit on Windows).",
    );
    const headers = { authorization: `Bearer ${await savedToken(alice)}` };
    const { users } = (await (await fetch(`${base}/api/users`, { headers })).json()) as {
      users: { id: string; handle: string }[];
    };
    const made = await fetch(`${base}/api/channels`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        type: "dm",
        memberIds: [users.find((u) => u.handle === "bobby")!.id],
      }),
    });
    const channelId = ((await made.json()) as { channel: { id: string } }).channel.id;
    await alice.evaluate((id) => (location.hash = `#/c/${id}`), channelId);
    const bar = (page: Page) => page.getByRole("region", { name: "Active huddle", exact: true });
    const prompt = (page: Page, from: string) =>
      page.getByRole("region", { name: `${from} is calling`, exact: true });
    const start = () => alice.getByRole("button", { name: "Start a huddle", exact: true }).click();

    // Bobby, in #general, is rung and says no; Alice hears it and stays, alone.
    await start();
    await expect(prompt(bob, "alice")).toContainText("Huddle with you");
    await expect(bar(alice).getByRole("status")).toHaveText("Ringing bobby…");
    await prompt(bob, "alice").getByRole("button", { name: "Decline", exact: true }).click();
    await expect(prompt(bob, "alice")).toHaveCount(0);
    await expect(bar(alice).getByRole("status")).toHaveText("bobby declined");
    await bar(alice).getByRole("button", { name: "Leave", exact: true }).click();

    // Rung again, he answers from the prompt, which takes him to the conversation.
    await start();
    await prompt(bob, "alice").getByRole("button", { name: "Join", exact: true }).click();
    await expect(prompt(bob, "alice")).toHaveCount(0);
    await expect(bar(alice).getByRole("status")).toHaveText("With bobby");
    await expect(bar(bob).getByRole("status")).toHaveText("With alice");
    for (const page of [bob, alice])
      await bar(page).getByRole("button", { name: "Leave", exact: true }).click();

    // Alice gives up before he answers: he missed it, and calls her back from its note.
    await start();
    await expect(prompt(bob, "alice")).toBeVisible();
    await bar(alice).getByRole("button", { name: "Leave", exact: true }).click();
    await expect(prompt(bob, "alice")).toHaveCount(0);
    await expect(alice.getByRole("article").filter({ hasText: "No answer" })).toBeVisible();
    const note = bob.getByRole("article").filter({ hasText: "Missed huddle" });
    await note.getByRole("button", { name: "Call back", exact: true }).click();
    await expect(prompt(alice, "bobby")).toContainText("Huddle with you");
    await expect(bar(bob).getByRole("status")).toHaveText("Ringing alice…");
  } finally {
    await a.close().catch(() => {});
    await b.close().catch(() => {});
  }
});

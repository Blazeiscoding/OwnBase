import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNREAD, solidPng, freePort } from "../support/server.js";
import { base, eachScenarioHasAWorkspace } from "../support/workspace.js";
import { register, signIn, takesTyping } from "../support/auth.js";
import { savedToken } from "../support/device.js";

// Sending, editing and sharing messages, mentions, app forms, the demo seed
// and file access.

eachScenarioHasAWorkspace();

test("two people trade messages, edit and delete one, share a picture that opens full size, and sign out @smoke", async ({
  browser,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "ownbase-picture-"));
  const picture = join(folder, "mock.png");
  writeFileSync(picture, solidPng(320, 200));
  const aliceContext = await browser.newContext();
  const bobbyContext = await browser.newContext();
  const alice = await aliceContext.newPage();
  const bobby = await bobbyContext.newPage();
  const errors: string[] = [];
  for (const page of [alice, bobby]) {
    page.on("pageerror", (error) => errors.push(error.message));
    // A blocked resource or eval is reported to the console, not thrown.
    // Chromium writes "Content Security Policy", Firefox "Content-Security-Policy".
    page.on("console", (m) => {
      if (/Content.Security.Policy/.test(m.text())) errors.push(m.text());
    });
  }
  try {
    await signIn(alice, "alice");
    await signIn(bobby, "bobby");
    await alice.locator("textarea").fill("Morning, Bobby");
    await alice.locator("textarea").press("Enter");
    await expect(bobby.getByRole("article").filter({ hasText: "Morning, Bobby" })).toBeVisible();
    await takesTyping(bobby.locator("textarea"));
    await bobby.locator("textarea").fill("Morning! Coffee?");
    await bobby.locator("textarea").press("Enter");
    await expect(alice.getByRole("article").filter({ hasText: "Morning! Coffee?" })).toBeVisible();

    // Alice edits her message, and Bobby's copy follows.
    const sent = alice.getByRole("article").filter({ hasText: "Morning, Bobby" });
    await alice.mouse.move(0, 0);
    await sent.hover();
    await sent.getByRole("button", { name: "Edit message", exact: true }).click();
    const editor = alice.getByRole("textbox", { name: "Edit message", exact: true });
    await editor.fill("Morning, Bobby, and welcome back");
    await editor.press("Enter");
    await expect(bobby.getByText("Morning, Bobby, and welcome back")).toBeVisible();
    // Bobby can see the edit before Alice's editor closes, which waits for
    // the server's answer; until then she has two text boxes.
    await expect(editor).toBeHidden();

    // One sent by mistake goes, from both screens.
    await takesTyping(alice.locator("textarea"));
    await alice.locator("textarea").fill("Wrong channel, sorry");
    await alice.locator("textarea").press("Enter");
    const mistake = alice.getByRole("article").filter({ hasText: "Wrong channel, sorry" });
    // The rows, not any text: a screen reader's live log keeps the last arrival.
    const mistakeForBobby = bobby.getByRole("article").filter({ hasText: "Wrong channel, sorry" });
    await expect(mistakeForBobby).toBeVisible();
    await alice.mouse.move(0, 0);
    await mistake.hover();
    await mistake.getByRole("button", { name: "More actions", exact: true }).click();
    await alice.getByRole("menuitem", { name: /^Delete message/ }).click();
    await alice
      .getByRole("dialog", { name: "Delete this message?", exact: true })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(mistake).toHaveCount(0);
    await expect(mistakeForBobby).toHaveCount(0);

    // A picture from the + menu reaches Bobby, and opens full size.
    await takesTyping(alice.locator("textarea"));
    const chooser = alice.waitForEvent("filechooser");
    await alice.getByRole("button", { name: "Add to message", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Upload a file", exact: true }).click();
    await (await chooser).setFiles(picture);
    await alice.locator("textarea").fill("The new mock");
    await alice.locator("textarea").press("Enter");
    const preview = bobby.getByRole("button", { name: "Open image mock.png", exact: true });
    await expect
      .poll(() => preview.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(320);
    await preview.click();
    const viewer = bobby.getByRole("dialog", { name: "Image mock.png", exact: true });
    await expect
      .poll(() =>
        viewer
          .locator("img")
          .first()
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(320);
    await bobby.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    // Account settings open and close. They load the forms' checks, which
    // once asked the browser for eval and were refused.
    await bobby.getByRole("button", { name: /, your account$/ }).click();
    await bobby.getByRole("menuitem", { name: "Account settings", exact: true }).click();
    const settings = bobby.getByRole("dialog", { name: "Account settings" });
    await expect(settings.getByRole("searchbox", { name: "Search settings" })).toBeVisible();
    await bobby.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // Signed out, Bobby is back at the sign-in card.
    await bobby.getByRole("button", { name: /, your account$/ }).click();
    await bobby.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await bobby
      .getByRole("dialog", { name: "Sign out of this workspace?", exact: true })
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await expect(bobby.getByLabel("Username", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await aliceContext.close().catch(() => {});
    await bobbyContext.close().catch(() => {});
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the composer shows mentions as names while typing, and sends them as ids @smoke", async ({
  page,
  browserName,
}) => {
  await signIn(page, "alice");
  const composer = page.getByRole("textbox", { name: "Message #general", exact: true });
  const login = (await (
    await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "bobby", password: "password123" }),
    })
  ).json()) as { token: string; user: { id: string } };
  const bobby = login.user.id;
  const { channels } = await (
    await fetch(`${base}/api/channels`, { headers: { authorization: `Bearer ${login.token}` } })
  ).json();
  const general = channels.find((c: { name: string }) => c.name === "general");
  /** What the server holds as the latest message in #general. */
  const latest = async () => {
    const { messages } = await (
      await fetch(`${base}/api/channels/${general.id}/messages`, {
        headers: { authorization: `Bearer ${login.token}` },
      })
    ).json();
    return (messages as { text: string; seq: number }[]).toSorted((a, b) => b.seq - a.seq)[0]?.text;
  };

  // Chosen from the list, @here reads as @here and is sent as <!here>, with
  // the caret after it.
  await composer.pressSequentially("Lunch @he", { delay: 10 });
  // Its code may still be on the way this soon after signing in.
  await expect(page.getByRole("listbox", { name: "Mentions", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(composer).toHaveValue("Lunch @here ");
  await composer.pressSequentially("now?", { delay: 10 });
  await expect(composer).toHaveValue("Lunch @here now?");
  await page.keyboard.press("Enter");
  await expect.poll(latest).toBe("Lunch <!here> now?");
  // The server can hold the message before this device has kept the send;
  // until it has, the box refuses what is typed next.
  await takesTyping(composer);

  // The completion is the browser's own edit: Undo takes it back to what was
  // typed, and Redo brings back the mention, not the letters of its name.
  await composer.pressSequentially("ask @bo", { delay: 10 });
  await page.keyboard.press("Tab");
  await expect(composer).toHaveValue("ask @bobby ");
  await page.keyboard.press("Control+z");
  await expect(composer).toHaveValue("ask @bo");
  await page.keyboard.press("Control+Shift+z");
  await expect(composer).toHaveValue("ask @bobby ");
  expect(await composer.evaluate((el) => (el as HTMLTextAreaElement).selectionStart)).toBe(11);

  // An input method composes after the mention without disturbing it.
  // Only Chromium lets a test drive one (through CDP); elsewhere the words
  // arrive as typing does.
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", {
      text: "にほん",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await cdp.send("Input.insertText", { text: "日本" });
  } else {
    await page.keyboard.insertText("日本");
  }
  await expect(composer).toHaveValue("ask @bobby 日本");
  await page.keyboard.press("Enter");
  await expect.poll(latest).toBe(`ask <@${bobby}> 日本`);
  await takesTyping(composer);

  // Backspace takes a whole mention, and bolding one keeps it a mention.
  await composer.pressSequentially("@bo", { delay: 10 });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(composer).toHaveValue("");
  await composer.pressSequentially("hey @bo", { delay: 10 });
  await page.keyboard.press("Tab");
  await composer.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(4, 10));
  await page.keyboard.press("Control+b");
  await expect(composer).toHaveValue("hey *@bobby* ");
  expect(
    await composer.evaluate((el) => {
      const box = el as HTMLTextAreaElement;
      return [box.selectionStart, box.selectionEnd];
    }),
  ).toEqual([5, 11]);
  await page.keyboard.press("Control+z");
  await expect(composer).toHaveValue("hey @bobby ");
  await page.keyboard.press("Control+Shift+z");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect.poll(latest).toBe(`hey *<@${bobby}>*`);

  // Editing the sent message shows the name, and saving keeps the id.
  // The toolbar of the message hovered, not of one that showed its own earlier.
  const sent = page.getByRole("article").filter({ hasText: "hey" }).last();
  await sent.hover();
  await sent.getByRole("button", { name: "Edit message", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit message", exact: true });
  await expect(editor).toHaveValue("hey *@bobby*");
  await editor.press("End");
  await editor.pressSequentially(" please", { delay: 10 });
  await editor.press("Enter");
  await expect.poll(latest).toBe(`hey *<@${bobby}>* please`);
});

test("a button opens the app's form, and what you type reaches the app", async ({
  browser,
}, info) => {
  // The app: verifies its URL, opens a modal when its button is pressed, and
  // records the submission.
  let botToken = "";
  const submissions: string[] = [];
  let refuseOnce = true;
  const stub: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        if (raw.startsWith("{")) {
          // The url_verification handshake.
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ challenge: JSON.parse(raw).challenge }));
        }
        const payload = JSON.parse(new URLSearchParams(raw).get("payload")!);
        if (payload.type === "block_actions") {
          await fetch(`${base}/api/views.open`, {
            method: "POST",
            headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json" },
            body: JSON.stringify({
              trigger_id: payload.trigger_id,
              view: {
                type: "modal",
                callback_id: "deploy_form",
                title: { type: "plain_text", text: "Deploy" },
                submit: { type: "plain_text", text: "Ship it" },
                blocks: [
                  { type: "section", text: { type: "mrkdwn", text: "Where is this going?" } },
                  {
                    type: "input",
                    block_id: "where",
                    label: { type: "plain_text", text: "Environment" },
                    element: {
                      type: "static_select",
                      action_id: "env",
                      options: [
                        { text: { type: "plain_text", text: "Staging" }, value: "staging" },
                        { text: { type: "plain_text", text: "Production" }, value: "production" },
                      ],
                    },
                  },
                  {
                    type: "input",
                    block_id: "why",
                    label: { type: "plain_text", text: "Reason" },
                    element: { type: "plain_text_input", action_id: "notes" },
                  },
                ],
              },
            }),
          });
          res.writeHead(200, { "content-type": "application/json" });
          return res.end("");
        }
        submissions.push(raw);
        res.writeHead(200, { "content-type": "application/json" });
        // Refuse the first answer, the way an app that validates would.
        if (refuseOnce) {
          refuseOnce = false;
          return res.end(
            JSON.stringify({
              response_action: "errors",
              errors: { where: "Not to production on a Friday." },
            }),
          );
        }
        res.end("");
      })();
    });
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  const stubUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}/interactions`;

  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // A blocked resource is reported to the console rather than thrown, so it
  // would slip past the page-error check above on its own.
  page.on("console", (m) => {
    if (m.text().includes("Content Security Policy")) errors.push(m.text());
  });
  try {
    const login = await (
      await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "alice", password: "password123" }),
      })
    ).json();
    const admin = { authorization: `Bearer ${login.token}`, "content-type": "application/json" };
    const created = await (
      await fetch(`${base}/api/apps`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({ name: "Form Bot", scopes: ["chat:write", "chat:write.public"] }),
      })
    ).json();
    botToken = created.token;
    await fetch(`${base}/api/apps/${created.app.id}/interactivity`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ url: stubUrl }),
    });

    await register(page, "erin");
    const channels = await (await fetch(`${base}/api/channels`, { headers: admin })).json();
    const general = channels.channels.find((c: { name: string }) => c.name === "general");
    await fetch(`${base}/api/chat.postMessage`, {
      method: "POST",
      headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        channel: general.id,
        text: "Ready to deploy",
        blocks: [
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: "open",
                style: "primary",
                text: { type: "plain_text", text: "Deploy…" },
              },
            ],
          },
        ],
      }),
    });

    // Pressing the button opens the app's form.
    await page.getByRole("button", { name: "Deploy…", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Deploy" });
    await expect(modal).toBeVisible();
    await expect(modal.getByText("Where is this going?")).toBeVisible();

    await modal.getByLabel("Environment").selectOption("production");
    await modal.getByLabel("Reason").fill("hotfix for the login bug");
    await page.screenshot({ path: info.outputPath("modal.png") });
    await modal.getByRole("button", { name: "Ship it", exact: true }).click();

    // The app refused it, so the form stays open with its reason attached.
    await expect(modal.getByText("Not to production on a Friday.")).toBeVisible();
    await expect(modal).toBeVisible();

    // Answering again is accepted, and the form closes.
    await modal.getByLabel("Environment").selectOption("staging");
    await modal.getByRole("button", { name: "Ship it", exact: true }).click();
    await expect(modal).toHaveCount(0);

    expect(submissions).toHaveLength(2);
    const last = JSON.parse(new URLSearchParams(submissions[1]!).get("payload")!);
    expect(last.type).toBe("view_submission");
    expect(last.view.callback_id).toBe("deploy_form");
    expect(last.view.state.values.where.env.selected_option.value).toBe("staging");
    expect(last.view.state.values.why.notes.value).toBe("hotfix for the login bug");
    expect(errors).toEqual([]);
  } finally {
    await context.close().catch(() => {});
    await new Promise<void>((r) => stub.close(() => r()));
  }
});

test("the demo seed fills a new workspace with something to try, and leaves one in use alone", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  // A workspace of its own, invite-only and with the usual limits, so the seed
  // has to let its people in with a code and stay inside the rationing.
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const demoData = mkdtempSync(join(tmpdir(), "ownbase-e2e-demo-"));
  const demoServer = spawn(
    process.execPath,
    [
      "apps/server-cli/dist/ownbase-server.js",
      "--data",
      demoData,
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--no-mdns",
      "--name",
      "Demo Team",
      "--invite-only",
    ],
    UNREAD,
  );
  const seed = () =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ["scripts/seed-demo.mjs", origin, "--password", "password123"],
        { windowsHide: true, stdio: "pipe" },
      );
      let output = "";
      child.stdout!.on("data", (chunk) => (output += String(chunk)));
      child.stderr!.on("data", (chunk) => (output += String(chunk)));
      child.once("exit", (code) => resolve({ code, output }));
    });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  try {
    await expect
      .poll(async () => {
        try {
          return (await fetch(`${origin}/api/health`)).status;
        } catch {
          return 0;
        }
      })
      .toBe(200);

    const first = await seed();
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain("They all use the password password123");
    // A second run would be adding strangers to a workspace people now use.
    const again = await seed();
    expect(again.code, again.output).toBe(1);
    expect(again.output).toContain("Demo Team already has 4 accounts");

    const page = await context.newPage();
    await page.goto(origin);
    await page.getByRole("tab", { name: "Sign in", exact: true }).click();
    await page.getByLabel("Username", { exact: true }).fill("maya");
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByLabel("Password", { exact: true }).press("Enter");
    const sidebar = page.getByRole("navigation");
    await expect(page.getByText(/^Welcome to OwnBase, everyone!/)).toBeVisible();
    // Read as who reacted, not only as an emoji and a number.
    await expect(page.getByRole("button", { name: /^🎉 3 reactions, from .+/ })).toBeVisible();

    // The image arrived whole, with its thread beside it.
    await sidebar.getByRole("button", { name: /^#\s*design\b/ }).click();
    const mockup = page.getByRole("img", { name: "sign-in-mockup.png", exact: true });
    await expect(mockup).toBeVisible();
    await expect
      .poll(() => mockup.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(640);
    await page.getByRole("button", { name: /^3 replies/ }).click();
    const thread = page.getByRole("complementary", { name: "Thread" });
    await expect(
      thread.getByText("Could the button be a little bigger?", { exact: false }),
    ).toBeVisible();

    // The checklist is pinned, and its code block is drawn as one.
    await sidebar.getByRole("button", { name: /^#\s*engineering\b/ }).click();
    await expect(page.getByText("Pinned to this channel", { exact: true })).toBeVisible();
    await expect(
      page.locator("code").filter({ hasText: "[ ] Smoke test on a clean machine" }),
    ).toBeVisible();
    await expect(page.getByText("@Maya Chen", { exact: true })).toBeVisible();

    // And a direct message is waiting for her.
    await sidebar.getByRole("button", { name: /Sam Rivera/ }).click();
    await expect(
      page.getByText("Morning! Could you look over the release checklist before Thursday?", {
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await context.close().catch(() => {});
    if (demoServer.exitCode === null) {
      const exited = new Promise((resolve) => demoServer.once("exit", resolve));
      demoServer.kill();
      await exited;
    }
    rmSync(demoData, { recursive: true, force: true });
  }
});

test("a browser refetches authenticated file bytes after access is revoked @smoke", async ({
  page,
}) => {
  const registerAccount = async (handle: string) => {
    const response = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { token: string; user: { id: string } };
  };
  const owner = await registerAccount("cacheowner");
  const viewer = await registerAccount("cacheviewer");
  const outsider = await registerAccount("cacheoutsider");
  const roomResponse = await fetch(`${base}/api/channels`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${owner.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ type: "private", name: "cache-access", memberIds: [viewer.user.id] }),
  });
  expect(roomResponse.status).toBe(201);
  const { channel } = (await roomResponse.json()) as { channel: { id: string } };
  const upload = new FormData();
  upload.append("file", new Blob(["private document"], { type: "text/plain" }), "private.txt");
  const uploadResponse = await fetch(`${base}/api/channels/${channel.id}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}` },
    body: upload,
  });
  expect(uploadResponse.status).toBe(201);
  const { file } = (await uploadResponse.json()) as { file: { id: string } };

  await page.goto(base);
  const fetchInBrowser = (token: string) =>
    page.evaluate(
      async ({ fileId, token }) => {
        const response = await fetch(`/api/files/${fileId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
          body: await response.text(),
        };
      },
      { fileId: file.id, token },
    );
  const first = await fetchInBrowser(viewer.token);
  expect(first.status).toBe(200);
  expect(first.body).toBe("private document");
  // Another account using the same browser must not inherit the first one's bytes.
  expect((await fetchInBrowser(outsider.token)).status).toBe(404);

  const removed = await fetch(`${base}/api/channels/${channel.id}/members/${viewer.user.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${owner.token}` },
  });
  expect(removed.status).toBe(200);
  // The server knows access is gone. A browser must not reuse its earlier bytes.
  const serverRefusal = await fetch(`${base}/api/files/${file.id}`, {
    headers: { authorization: `Bearer ${viewer.token}` },
  });
  expect(serverRefusal.status).toBe(404);
  expect((await fetchInBrowser(viewer.token)).status).toBe(404);
  expect(first.cacheControl).toBe("no-store");
});

/**
 * A PDF of black squares, one a page, with a correct cross-reference table.
 * `padding` bytes of comment follow each page's drawing, as a scan's would be.
 */
function squarePdf(pages = 1, padding = 0): Uint8Array<ArrayBuffer> {
  const content = `0 0 0 rg 40 40 120 120 re f\n%${"x".repeat(padding)}`;
  const numbers = Array.from({ length: pages }, (_, i) => 3 + i * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${numbers.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...numbers.flatMap((n) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${n + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(new TextEncoder().encode(body));
}

/** A room holding one PDF, `name`, opened in the conversation by someone new. */
async function pdfRoom(page: Page, handle: string, name: string, pdf: Uint8Array<ArrayBuffer>) {
  await page.goto(base);
  await register(page, handle);
  const token = await savedToken(page);
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const room = await fetch(`${base}/api/channels`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ type: "public", name: "pdf-room" }),
  });
  expect(room.ok).toBe(true);
  const { channel } = (await room.json()) as { channel: { id: string } };
  const upload = new FormData();
  upload.append("file", new Blob([pdf], { type: "application/pdf" }), name);
  const uploaded = await fetch(`${base}/api/channels/${channel.id}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: upload,
  });
  expect(uploaded.status).toBe(201);
  const { file } = (await uploaded.json()) as { file: { id: string } };
  const posted = await fetch(`${base}/api/channels/${channel.id}/messages`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "The square", fileIds: [file.id] }),
  });
  expect(posted.ok).toBe(true);

  await page.getByRole("navigation").getByRole("button", { name: "pdf-room" }).click();
}

/** The black square is there in the canvas's pixels. */
async function expectSquare(canvas: Locator) {
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const { data } = el.getContext("2d")!.getImageData(0, 0, el.width, el.height);
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i]! < 40 && data[i + 3]! > 200) dark++;
        return dark / (el.width * el.height);
      }),
    )
    .toBeGreaterThan(0.2);
}

test("a PDF opens in place and draws its page, with nothing refused by the page's policy", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => {
    if (/Content.Security.Policy/.test(m.text())) errors.push(m.text());
  });
  await pdfRoom(page, "pdfreader", "square.pdf", squarePdf());
  await page.getByRole("button", { name: "Show PDF square.pdf", exact: true }).click();
  await expect(page.getByText("Page 1 of 1", { exact: true })).toBeVisible();
  await expectSquare(page.getByRole("img", { name: "Page 1 of square.pdf" }));
  expect(errors).toEqual([]);
});

test("a large PDF opens from a few pieces, reads the next page early, and gets over a lost one", async ({
  page,
}) => {
  // Six pages of 600 kB, so each page's drawing is a piece of its own.
  const pdf = squarePdf(6, 600_000);
  const file = /\/api\/files\/[^/]+$/;
  const parts: number[] = [];
  page.on("response", async (response) => {
    if (!file.test(response.url())) return;
    // A whole file counts as one, and fails the total below.
    parts.push(Number(await response.headerValue("content-length")));
  });
  const read = () => parts.reduce((sum, bytes) => sum + bytes, 0);
  await pdfRoom(page, "scanreader", "scan.pdf", pdf);
  await page.getByRole("button", { name: "Show PDF scan.pdf", exact: true }).click();
  await expect(page.getByText("Page 1 of 6", { exact: true })).toBeVisible();
  await expectSquare(page.getByRole("img", { name: "Page 1 of scan.pdf" }));
  // The first page, the next one, and each page's entry: not the rest.
  await expect.poll(read).toBeGreaterThan(1_200_000);
  expect(read()).toBeLessThan(pdf.length * 0.7);

  // The line goes: the page read early still opens, and the one after says why it does not.
  await page.route(file, (route) => route.abort());
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expectSquare(page.getByRole("img", { name: "Page 2 of scan.pdf" }));
  await next.click();
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await page.unroute(file);
  await again.click();
  const third = page.getByRole("img", { name: "Page 3 of scan.pdf" });
  await expect(third).toBeVisible();
  await expectSquare(third);
});

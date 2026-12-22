import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { describe, expect, it, vi } from "vitest";
import { endpoints, offeredCommands } from "@ownbase/protocol";
import { runAppCommand } from "../src/lib/appCommands.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const person = (id: string, displayName: string) => ({ id, displayName }) as unknown as User;
const channel = (id: string, type: Channel["type"], name: string) =>
  ({ id, type, name, archived: false }) as unknown as Channel;

function workspace() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    users: { U_SAM: person("U_SAM", "Sam Rivera"), U_KAI: person("U_KAI", "Kai") },
    channels: { C1: channel("C1", "public", "design"), D1: channel("D1", "dm", "") },
  });
  return client;
}

describe("the commands the app runs", () => {
  const appTopic = { command: "topic", description: "", usageHint: "", builtin: false };

  it("are offered as the server lists them, without the built-in channel ones in a DM", () => {
    const builtin = (command: string) => ({
      command,
      description: "",
      usageHint: "",
      builtin: true,
    });
    const listed = [
      builtin("shrug"),
      builtin("invite"),
      builtin("leave"),
      builtin("mute"),
      appTopic,
    ];
    const names = (room: boolean) => offeredCommands(listed, room).map((c) => c.command);
    expect(names(true)).toEqual(["shrug", "invite", "leave", "mute", "topic"]);
    expect(names(false)).toEqual(["shrug", "mute", "topic"]);
  });

  it("set and clear a status, its emoji apart from its words", async () => {
    const client = workspace();
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({ user: { ...person("U_SAM", "Sam"), ...body } }) as never,
    );
    expect(await runAppCommand("status", "🌴 On holiday", { client, channelId: "C1" })).toEqual({
      ok: true,
      said: "Your status is now 🌴 On holiday.",
    });
    expect(updateMe).toHaveBeenLastCalledWith({
      body: {
        statusEmoji: "🌴",
        statusText: "On holiday",
        statusExpiresAt: null,
      },
    });
    await runAppCommand("status", "clear", { client, channelId: "C1" });
    expect(updateMe).toHaveBeenLastCalledWith({
      body: {
        statusEmoji: "",
        statusText: "",
        statusExpiresAt: null,
      },
    });
    expect((await runAppCommand("status", "", { client, channelId: "C1" })).ok).toBe(false);
  });

  it("add the people mentioned, and name who could not be added", async () => {
    const client = workspace();
    const invite = spyOnEndpoint(client.api, endpoints.inviteMember).mockImplementation(
      async ({ body: { userId: id } }) => {
        if (id === "U_KAI") throw new ApiError(403, "admin_only");
        return { ok: true };
      },
    );
    expect(
      await runAppCommand("invite", "<@U_SAM> and <@U_KAI> <@U_SAM>", { client, channelId: "C1" }),
    ).toEqual({ ok: false, said: "Added Sam Rivera. Could not add Kai to #design." });
    expect(invite).toHaveBeenCalledTimes(2);
    expect((await runAppCommand("invite", "Sam", { client, channelId: "C1" })).said).toMatch(
      /Mention the people/,
    );
  });

  it("say so when the server does not take a mute", async () => {
    const client = workspace();
    vi.spyOn(client.preferences, "setChannelPrefs").mockResolvedValue(
      new ApiError(0, "network_error", "offline"),
    );
    const muting = await runAppCommand("mute", "", { client, channelId: "C1" });
    expect(muting.ok).toBe(false);
    expect(muting.said).toMatch(/^#design was not muted\./);
    const unmuting = await runAppCommand("unmute", "", { client, channelId: "C1" });
    expect(unmuting.ok).toBe(false);
    expect(unmuting.said).toMatch(/^#design is still muted\./);
  });
});

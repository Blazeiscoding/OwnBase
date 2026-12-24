import { useRef, useState } from "react";
import { mayPostPoll, type ID, type InAppCommandName, type Role } from "@ownbase/protocol";
import type { ScheduledSends } from "@ownbase/client-core";
import { useClient } from "../context.js";
import type { CommandOutcome } from "../lib/appCommands.js";
import { preloadable } from "../lib/preloadable.js";
import { useToast } from "./Toast.js";

// Running a command the app answers itself, with the check one asks for
// before it acts; fetched as the workspace opens.
const appCommands = preloadable(() =>
  Promise.all([import("../lib/appCommands.js"), import("./CommandCheck.js")]).then(
    ([commands, check]) => ({ runAppCommand: commands.runAppCommand, ...check }),
  ),
);

/** Why someone cannot use one of the app's own commands here, or null when they can. */
export function commandRefusal(
  name: InAppCommandName,
  role: Role | undefined,
  shared: boolean,
): string | null {
  if (name === "poll") {
    if (!mayPostPoll(role)) return "Guests cannot make polls. Create an account to make one.";
    if (shared) return "Polls aren't available in channels shared with another workspace yet.";
    return null;
  }
  if (role === "guest") return `Guests cannot use /${name}. Create an account to use it.`;
  return null;
}

/** The commands that do something themselves; /poll and /gif open a window of their own. */
type RunCommand = Exclude<InAppCommandName, "poll" | "gif">;

interface Options {
  channelId: ID;
  draftKey: string;
  text: string;
  /** Schedules what /remind asks for. */
  schedules: ScheduledSends;
  /** Says why a command was not done; its words stay in the box. */
  refuse: (said: string) => void;
  /** Done, and the box still shows the conversation it was asked in. */
  onDone: () => void;
  onLeft?: () => void;
}

/** Runs the commands the app answers itself (U4), one at a time, for one composer. */
export function useInAppCommands({
  channelId,
  draftKey,
  text,
  schedules,
  refuse,
  onDone,
  onLeft,
}: Options) {
  const client = useClient();
  const toast = useToast();
  /** A command that says what it will do before it does it (/remind), for the words it was asked with. */
  const [check, setCheck] = useState<
    | (Extract<CommandOutcome, { ok: "ask" }> & { name: RunCommand; key: string; text: string })
    | null
  >(null);
  /** A command the app runs, still running: Enter again waits for it. */
  const running = useRef(false);
  /** The conversation the box writes to now, for a command that settles later. */
  const currentDraftKey = useRef(draftKey);
  currentDraftKey.current = draftKey;

  function finish(name: RunCommand, key: string, outcome: Promise<CommandOutcome>) {
    running.current = true;
    setCheck(null);
    void outcome
      .catch((): CommandOutcome => ({
        ok: false,
        said: `/${name} could not start. Check your connection and try again.`,
      }))
      .then((outcome) => {
        if (outcome.ok === "ask") return setCheck({ ...outcome, name, key, text });
        if (!outcome.ok) return refuse(outcome.said);
        toast({ message: outcome.said, kind: "success" });
        if (key === currentDraftKey.current) onDone();
        else client.setDraft(key, "");
        if (name === "leave") onLeft?.();
      })
      .finally(() => (running.current = false));
  }

  return {
    running: () => running.current,
    run(name: RunCommand, args: string) {
      finish(
        name,
        draftKey,
        appCommands
          .load()
          .then(({ runAppCommand }) => runAppCommand(name, args, { client, channelId, schedules })),
      );
    },
    /** What is being asked, gone once the words it was asked with change. */
    check: check?.key === draftKey && check.text === text ? check : null,
    /** Goes ahead with what `check` asks. */
    go() {
      if (running.current || !check) return;
      finish(check.name, check.key, check.go());
    },
    dropCheck: () => setCheck(null),
  };
}

/** What a command will do, above the box, for the person to agree to first. */
export function InAppCommandCheck({
  commands,
  onKeepEditing,
}: {
  commands: ReturnType<typeof useInAppCommands>;
  onKeepEditing: () => void;
}) {
  // Asked for only once the app's commands have arrived, so it has too.
  const CommandCheck = appCommands.loaded()?.CommandCheck;
  if (!CommandCheck || !commands.check) return null;
  return (
    <CommandCheck
      name={commands.check.name}
      said={commands.check.said}
      onGo={commands.go}
      onKeepEditing={() => {
        commands.dropCheck();
        onKeepEditing();
      }}
    />
  );
}

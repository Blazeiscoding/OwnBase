import { useEffect, useRef, useState } from "react";
import type { CallLogEntry, ServerInfo, WorkspaceStatus } from "@ownbase/protocol";
import { ApiError, selfIsAdministrator } from "@ownbase/client-core";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { failureMessage } from "../platform.js";
import { CALL_LOG_HEADING, diagnosticsFileName, diagnosticsReport } from "../lib/diagnostics.js";
import { useCopy } from "../lib/useCopy.js";
import { saveText } from "../lib/download.js";
import { bugReportUrl, reportSystem, reportVersion, reportWhere } from "../lib/reportProblem.js";
import { Dialog } from "./Dialog.js";
import { Swap } from "./Motion.js";
import { buttonClass } from "./Button.js";

type Failed = { error: string };
const failure = (err: unknown): Failed => ({ error: failureMessage(err, "no answer") });

/** The server's answer, or why it could not be read, in words for the report. */
function orWhy<T>(answer: T | ApiError): T | Failed {
  if (!(answer instanceof ApiError)) return answer;
  if (answer.status === 403) return { error: "only the owner and admins can read it" };
  return failure(answer);
}

/**
 * What to send whoever helps when something is wrong. It shows the whole
 * report before anything is copied or saved, and the report holds versions, the
 * connection and the device, never what anybody wrote. For the owner and
 * admins it also says how the server is keeping up (OPS-10): sizes, queues
 * and timings, never what is in them.
 */
export function DiagnosticsDialog({
  onClose,
  showCallLog,
}: {
  onClose: () => void;
  /** Opened to see why a call will not connect: start at the call log. */
  showCallLog?: boolean;
}) {
  const client = useClient();
  const platform = usePlatform();
  const admin = useWorkspace(selfIsAdministrator);
  const [report, setReport] = useState<{ text: string; taken: Date } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { copy, label } = useCopy(2500);
  const callLogStart = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (showCallLog && report) callLogStart.current?.scrollIntoView?.({ block: "start" });
  }, [showCallLog, report]);

  // One snapshot, taken when the server answers or fails to: what is shown is
  // exactly what is copied, however long the dialog stays open.
  useEffect(() => {
    let alive = true;
    const take = (
      server: ServerInfo | Failed,
      workspace?: WorkspaceStatus | Failed,
      calls?: CallLogEntry[] | Failed,
      appLog?: string[],
    ) => {
      const { status, huddle, pending, users, channels } = client.state;
      const taken = new Date();
      setReport({
        taken,
        text: diagnosticsReport({
          app: platform.kind,
          address: client.baseUrl,
          status,
          server,
          huddle,
          waitingToSend: pending.length,
          userAgent: navigator.userAgent,
          online: navigator.onLine,
          width: window.innerWidth,
          height: window.innerHeight,
          pixelRatio: window.devicePixelRatio,
          notifications:
            platform.kind === "desktop"
              ? "shown by the app"
              : typeof Notification === "undefined"
                ? "not supported"
                : Notification.permission,
          workspace,
          callLog: client.calls.callLog(),
          calls,
          appLog,
          // Handles, which say who is who in a call without a full name.
          names: {
            person: (id) => (users[id] ? `@${users[id].handle}` : id),
            conversation: (id) => {
              const channel = channels[id];
              return channel?.name ? `#${channel.name}` : "a direct message";
            },
          },
          now: taken,
        }),
      });
    };
    void Promise.all([
      client.serverInfo().then((info) => (info instanceof ApiError ? failure(info) : info)),
      admin ? client.admin.workspaceStatus().then(orWhy) : undefined,
      admin ? client.admin.callLog().then(orWhy) : undefined,
      // The desktop app's own log; a log that cannot be read says so in its place.
      platform
        .appLogTail?.()
        .catch((error: unknown) => [`Could not read it: ${failureMessage(error, "no answer")}`]),
    ]).then(
      ([server, workspace, calls, appLog]) => alive && take(server, workspace, calls, appLog),
    );
    return () => {
      alive = false;
    };
  }, [client, platform, admin]);

  return (
    <Dialog title="Diagnostics" onClose={onClose} width={560}>
      <p className="text-sm text-ink-dim">
        Send this to whoever is helping you. It shows which versions are running and how this device
        is connected.
        {admin ? " It also shows how the server is keeping up: sizes, queues and timings." : ""} The
        call log lists each step of your last huddle
        {admin ? ", and the server's call log lists recent huddles" : ""}. People appear by
        username. The report never includes messages, files or network addresses.
      </p>
      {report ? (
        <pre
          aria-label="Diagnostics report"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region takes a Tab stop so it can be scrolled from the keyboard
          tabIndex={0}
          className="mt-3 max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-edge bg-ground p-3 font-mono text-xs text-ink-dim"
        >
          {splitAt(report.text, CALL_LOG_HEADING).map((part, i) =>
            i === 1 ? (
              <span key={i} ref={callLogStart}>
                {part}
              </span>
            ) : (
              part
            ),
          )}
        </pre>
      ) : (
        <p role="status" className="mt-3 text-sm text-ink-faint">
          {admin ? "Asking the server how it is doing…" : "Asking the server for its version…"}
        </p>
      )}
      {report && (
        <p className="mt-3 text-xs text-ink-dim">
          Report a problem opens the project's bug form on GitHub with the version and system filled
          in. If you are happy to share it, paste the copied report into the form too: it names this
          workspace's address and people by username, and the form is public.
        </p>
      )}
      {saved && (
        <p role="status" className="mt-3 text-xs text-ink-dim">
          Saving as {saved}. Look in your downloads folder, or in the save dialog if one opened.
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {report && (
          <a
            className={`${buttonClass("secondary")} mr-auto`}
            href={bugReportUrl({
              version: reportVersion(report.text),
              where: reportWhere(platform.kind, navigator.userAgent),
              system: reportSystem(platform.kind, navigator.userAgent),
            })}
            target="_blank"
            rel="noreferrer"
          >
            Report a problem
          </a>
        )}
        <button
          className={buttonClass("secondary")}
          disabled={!report}
          onClick={() => {
            if (!report) return;
            const name = diagnosticsFileName(report.taken);
            saveText(report.text, name);
            setSaved(name);
          }}
        >
          Save as file
        </button>
        <button
          className={buttonClass("primary")}
          disabled={!report}
          onClick={() => report && void copy(report.text)}
        >
          <Swap text>
            {label("Copy diagnostics", "Copied", "Could not copy. Select the text instead")}
          </Swap>
        </button>
      </div>
    </Dialog>
  );
}

/** The text before `marker` and from it on; the whole text where it is absent. */
function splitAt(text: string, marker: string): string[] {
  const at = text.indexOf(marker);
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at)];
}

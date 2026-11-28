import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { WorkspaceClient } from "@ownbase/client-core";
import type { Platform } from "../platform.js";
import { useDeviceOffline } from "../lib/online.js";
import { protocolMismatch } from "../lib/connection.js";
import { signedOutHow, type SignedOutHow } from "../lib/signOut.js";
import {
  checkWorkspaceAddress,
  isSignedOut,
  trustWorkspaceAddress,
  type WorkspaceAddressAccess,
} from "@ownbase/client-core";
import { buttonClass } from "./Button.js";
import { ErrorBoundary } from "./ErrorBoundary.js";

// Asked only when a workspace answers at a new address, so fetched then.
const WorkspaceAddressDialog = lazy(() =>
  import("./WorkspaceAddressDialog.js").then((module) => ({
    default: module.WorkspaceAddressDialog,
  })),
);

interface Props {
  platform: Platform;
  client: WorkspaceClient;
  onLeaveWorkspace: () => void;
  onSignedOut: (how?: SignedOutHow) => void;
  children: ReactNode;
  /** Shown across the top while it waits, as the workspace would in its banner place. */
  banner?: ReactNode;
  /** Shown under what it is waiting for, such as this computer's hosting. */
  footer?: ReactNode;
}

interface Scope {
  client: WorkspaceClient;
  workspaceId: string;
  userId: string;
}

interface CheckState {
  scope: Scope;
  phase: "checking" | "approval" | "saving" | "allowed" | "error";
  access?: WorkspaceAddressAccess;
  error?: string;
}

/** Keeps every local-work consumer unmounted until this address is approved. */
export function WorkspaceStorageGate({
  platform,
  client,
  onLeaveWorkspace,
  onSignedOut,
  children,
  banner,
  footer,
}: Props) {
  const userId = useStore(client.store, (state) => state.self?.id);
  const workspaceId = useStore(client.store, (state) => state.workspaceId);
  const status = useStore(client.store, (state) => state.status);
  const serverProtocol = useStore(client.store, (state) => state.serverProtocolVersion);
  const deviceOffline = useDeviceOffline();
  const scope = useMemo<Scope | null>(
    () => (userId && workspaceId ? { client, workspaceId, userId } : null),
    [client, workspaceId, userId],
  );
  const [check, setCheck] = useState<CheckState | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const approve = useRef<(() => void) | null>(null);

  useEffect(() => {
    // Signing out is what leads back to the screen that can replace a password:
    // signing in again lands on it, holding the password it needs to replace.
    if (isSignedOut(status)) onSignedOut(signedOutHow(client, status));
  }, [status, onSignedOut, client]);

  useEffect(() => {
    if (!scope) return;
    let active = true;
    let busy = false;
    let access: WorkspaceAddressAccess | undefined;
    const run = (explicitApproval: boolean) => {
      if (busy) return;
      busy = true;
      setCheck({ scope, phase: explicitApproval ? "saving" : "checking", access });
      const operation = explicitApproval ? trustWorkspaceAddress : checkWorkspaceAddress;
      void operation(platform, scope.workspaceId, scope.userId, scope.client.baseUrl)
        .then((result) => {
          if (!active) return;
          access = result;
          setCheck({ scope, phase: result.allowed ? "allowed" : "approval", access });
        })
        .catch(() => {
          if (!active) return;
          retry.current = () => run(explicitApproval);
          setCheck({
            scope,
            phase: "error",
            access,
            error: explicitApproval
              ? "Could not save your answer on this device. Press Retry to try again."
              : "Could not read the workspace addresses saved on this device. Press Retry to try again.",
          });
        })
        .finally(() => {
          busy = false;
        });
    };
    const approveAddress = () => run(true);
    approve.current = approveAddress;
    retry.current = () => run(false);
    run(false);
    return () => {
      active = false;
      approve.current = null;
      retry.current = null;
    };
  }, [platform, scope]);

  const current = check?.scope === scope ? check : null;
  const signedOut = isSignedOut(status);
  if (!signedOut && userId && (!workspaceId || current?.phase === "allowed")) return children;

  const access = current?.access;
  const asking = current?.phase === "approval" || current?.phase === "saving";
  const waiting =
    status === "protocol_mismatch"
      ? protocolMismatch(serverProtocol).long
      : signedOut
        ? "Going back to sign in…"
        : userId
          ? "Checking the workspace address…"
          : // Opened with no network, or the server down, the app is here
            // until it answers; say why rather than seem to load forever.
            deviceOffline
            ? "This device is offline. The workspace opens once the network is back."
            : status === "reconnecting"
              ? `Can't reach the workspace at ${hostOf(client.baseUrl)}. OwnBase keeps trying, and opens it once it answers.`
              : "Connecting to the workspace…";

  // What it waits for, or what went wrong, with a way back.
  const said = (text: string, alert: boolean, retryable = false) => (
    <div className="max-w-md space-y-4 text-center">
      <p role={alert ? "alert" : "status"}>{text}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" className={buttonClass("quiet")} onClick={onLeaveWorkspace}>
          Back to workspaces
        </button>
        {retryable && (
          <button
            type="button"
            className={buttonClass("primary")}
            onClick={() => retry.current?.()}
          >
            Retry
          </button>
        )}
      </div>
      {footer}
    </div>
  );
  const failed = current?.phase === "error";

  return (
    <div className="flex h-full flex-col bg-ground text-ink">
      {banner}
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {asking && access ? (
          <ErrorBoundary
            fallback={said("Could not show the new address. Reload the app to try again.", true)}
          >
            <Suspense fallback={said(waiting, false)}>
              <WorkspaceAddressDialog
                access={access}
                saving={current?.phase === "saving"}
                onLeave={onLeaveWorkspace}
                onTrust={() => approve.current?.()}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          said(current?.error ?? waiting, failed, failed)
        )}
      </div>
    </div>
  );
}

/** The address as people type it, such as "chat.example.com" or "192.168.1.5:8543". */
function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

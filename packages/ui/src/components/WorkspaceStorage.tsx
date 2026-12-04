import { useEffect, useState } from "react";
import type { StorageUsage } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { formatBytes } from "../lib/format.js";
import { buttonClass } from "./Button.js";

/**
 * Workspace settings, Storage (F13): how much room everyone's uploads take,
 * the host's limit and the largest file the server takes. For the owner and
 * admins; each member sees their own uploads in Account settings instead.
 */
export function WorkspaceStorage() {
  const client = useClient();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void client.admin.storageUsage(controller.signal).then((usage) => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (usage instanceof ApiError)
        setError(failureText("Could not load storage use.", usage, "Try again."));
      else setUsage(usage);
    });
    return () => controller.abort();
  }, [client, attempt]);
  return (
    <section aria-labelledby="workspace-storage-title">
      <h3 id="workspace-storage-title" className="font-semibold">
        Workspace attachment storage
      </h3>
      <p className="mt-1 text-sm text-ink-dim">
        Files everyone in this workspace has uploaded, including uploads still in progress. The
        person who hosts the workspace sets the limit.
      </p>
      {usage && (
        <div className="my-3 text-sm">
          <p>
            {formatBytes(usage.usedBytes)} used ·{" "}
            {usage.limitBytes === null
              ? "No workspace limit"
              : `${formatBytes(usage.limitBytes)} limit`}
          </p>
          {usage.availableBytes !== null && <p>{formatBytes(usage.availableBytes)} available</p>}
          <p>{formatBytes(usage.maxFileBytes)} maximum per file</p>
          {usage.availableBytes === 0 && (
            <p role="status" className="mt-2 text-alert">
              Storage is full. Nobody can upload files until someone deletes some or the host raises
              the limit.
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="my-2 text-sm text-alert">
          {error}
        </p>
      )}
      <button
        className={buttonClass("secondary", "mt-2")}
        disabled={loading}
        onClick={() => setAttempt((n) => n + 1)}
      >
        {loading ? "Loading storage…" : error ? "Retry storage" : "Refresh storage"}
      </button>
    </section>
  );
}

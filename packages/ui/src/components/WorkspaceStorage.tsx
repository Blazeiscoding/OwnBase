import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { formatBytes } from "../lib/format.js";
import { useLoad } from "../lib/useLoad.js";
import { buttonClass } from "./Button.js";

/**
 * Workspace settings, Storage (F13): how much room everyone's uploads take,
 * the host's limit and the largest file the server takes. For the owner and
 * admins; each member sees their own uploads in Account settings instead.
 */
export function WorkspaceStorage() {
  const client = useClient();
  const {
    value: usage,
    error,
    loading,
    reload,
  } = useLoad((signal) => client.admin.storageUsage(signal), [client]);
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
      {error && !loading && (
        <p role="alert" className="my-2 text-sm text-alert">
          {failureText("Could not load storage use.", error, "Try again.")}
        </p>
      )}
      <button className={buttonClass("secondary", "mt-2")} disabled={loading} onClick={reload}>
        {loading ? "Loading storage…" : error ? "Retry storage" : "Refresh storage"}
      </button>
    </section>
  );
}

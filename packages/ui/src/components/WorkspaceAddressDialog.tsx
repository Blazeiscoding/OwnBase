import type { WorkspaceAddressAccess } from "@ownbase/client-core";
import { Dialog } from "./Dialog.js";
import { buttonClass } from "./Button.js";

/**
 * Asked when a workspace used on this device before answers at a new
 * address, which is rare, so it comes in a chunk of its own.
 */
export function WorkspaceAddressDialog(props: {
  access: WorkspaceAddressAccess;
  saving: boolean;
  onLeave: () => void;
  onTrust: () => void;
}) {
  const { access, saving, onLeave, onTrust } = props;
  return (
    <Dialog title="Confirm workspace address" onClose={onLeave} width={520}>
      <div className="space-y-4 text-sm">
        <p>
          A workspace you have used before now answers at a different address. Continue only if you
          know this address.
        </p>
        <div className="space-y-3 rounded-lg border border-edge bg-ground p-3">
          <div>
            <p className="mb-1 font-semibold">Addresses you used before</p>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-ink-dim">
              {access.addresses.map((address) => (
                <li key={address} className="break-all font-mono text-xs">
                  {address}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-1 font-semibold">New address</p>
            <p className="break-all font-mono text-xs">{access.address}</p>
          </div>
        </div>
        <p className="text-ink-dim">
          If you continue, this address gets the drafts and recent searches saved on this device.
          Messages waiting to send, and any message you were scheduling, may go to it.
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={buttonClass("quiet")} onClick={onLeave}>
            Back to workspaces
          </button>
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={saving}
            onClick={onTrust}
          >
            {saving ? "Saving…" : "Trust address and continue"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

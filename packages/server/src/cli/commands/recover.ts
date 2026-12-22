import { resolve } from "node:path";
import { listAccounts, recoverAccount } from "../../recover.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";

/** `recover`: lists the accounts, or issues one a temporary password. */
export async function recoverCommand({ values }: CommandContext): Promise<void> {
  try {
    if (!values.handle) {
      const accounts = listAccounts(resolve(values.data));
      if (accounts.length === 0) {
        console.log("\n  This workspace has no accounts yet.\n");
        return;
      }
      console.log("\n  Accounts in this workspace\n");
      for (const account of accounts) {
        const notes = [
          account.role,
          account.deactivated ? "deactivated" : null,
          account.mustChangePassword ? "must choose a new password" : null,
        ].filter(Boolean);
        console.log(`  ${account.handle.padEnd(20)} ${account.displayName} (${notes.join(", ")})`);
      }
      console.log(`
  Run again with --handle <handle> to issue a temporary password.
`);
      return;
    }
    const result = await recoverAccount({
      dataDir: resolve(values.data),
      handle: values.handle,
      makeOwner: values["make-owner"],
    });
    console.log(`
  Temporary password for "${values.handle}" (${result.role}):

      ${result.temporaryPassword}

  ${result.revokedSessions} existing ${result.revokedSessions === 1 ? "session was" : "sessions were"} ended.${
    result.twoStepCleared ? "\n  Two-step sign-in was turned off; they can set it up again." : ""
  }
  Signing in with this password leads straight to choosing a new one; nothing
  else in the workspace is reachable until then. It is not stored anywhere, so
  copy it now.
`);
  } catch (err) {
    refuse(messageOf(err));
  }
}

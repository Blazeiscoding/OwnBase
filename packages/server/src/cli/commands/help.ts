import type { CommandLineExtension } from "../../extensions.js";
import { SERVER_VERSION } from "../../version.js";
import { flagsHelp } from "../flags.js";

/** `text` without the newlines it ends with, if any. */
function withoutTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "\n") end--;
  return text.slice(0, end);
}

/** --help: every command and flag, then what the build's extensions add. */
export function printHelp(extensions: readonly CommandLineExtension[]): void {
  console.log(`ownbase-server v${SERVER_VERSION}

Usage: ownbase-server [options]
       ownbase-server backup  --data <dir> --out <dir>
       ownbase-server restore --from <dir or .zip> --data <dir>
       ownbase-server verify-backup --from <dir or .zip>
       ownbase-server check-files --data <dir>
       ownbase-server recover --data <dir> [--handle <handle>] [--make-owner]
       ownbase-server import-slack --from <export.zip> --data <new dir> --owner <username>
                                   [--name <name>] [--fetch-files]
       ownbase-server export --data <dir> --to <file.zip> [--everything]

${flagsHelp()}

Claiming a new workspace

  A new workspace has no owner. The first account made in it becomes the
  owner. Made from another computer, or with --public-url set, that account
  needs the claim code. The server makes the code when it starts and prints
  it, unless OWNBASE_CLAIM_CODE gives one. A host that sends people the link
  to claim the workspace sets that.

Backups

  backup          Copy a workspace to a new, empty directory: the database as
                  a consistent snapshot, every attachment, and a manifest with
                  checksums and the schema version. Stop the server first for a
                  backup that is certain to be complete.
  verify-backup   Check a backup's checksums and database without restoring it,
                  and list what starting it would reach outside itself: the
                  addresses of its apps, messages waiting to be posted, app
                  events not yet delivered and sign-ins it would accept.
  restore         Replace --data with a backup, after verifying it. The old
                  directory is renamed rather than deleted. Stop the server
                  before restoring. To check a backup without replacing
                  anything, restore it into a new directory and start that
                  with --isolated.
  check-files     List attachments whose file is missing from the workspace
                  folder or the wrong size, with where each was posted and
                  who sent it. A backup goes on without them and lists them
                  in its manifest as lost. Safe to run beside the server.

  restore and verify-backup take a backup folder, a copy the owner
  downloaded from Workspace settings, which is a zip of one, or an encrypted
  backup; it is unpacked beside itself while used.

Encrypted backups

  Set OWNBASE_BACKUP_PASSPHRASE, or --backup-passphrase-file <file>, and
  every backup taken from then on is one encrypted file ending in .encrypted:
  scheduled ones, the copies sent with --backup-offsite, and the backup
  command's (its --out is then that file). restore and verify-backup need
  the same passphrase to read one, and say when it is wrong or the file is
  damaged. Backups taken before stay as they were.

  If the passphrase is lost, so are those backups. Nobody can open them
  without it, OwnBase included, and there is no way round that. Keep it
  somewhere apart from the server, such as a password manager.

Recovery

  recover         Get back into a workspace nobody can sign in to. Run it on
                  this machine, with the server stopped. Without --handle it
                  lists the accounts; with one it issues a temporary password
                  for that account, ends its sessions, and requires a new
                  password at next sign-in. --make-owner also hands the
                  workspace to that account, which is the way back from an
                  owner who has left. This needs the workspace file, so it
                  gives away nothing that reading the file did not already.

Moving in from Slack, and taking your data out

  import-slack    Make a new workspace from a Slack export (Workspace settings,
                  Import and export data, in Slack). --data must be a new or
                  empty folder. People come in deactivated, with no password;
                  --owner names the Slack username that becomes the owner and
                  gets a temporary password, printed once. The owner brings the
                  others back from People. Slack's export holds links to files,
                  not the files: each message keeps a file's name, and
                  --fetch-files fetches the files through those links instead.
                  Join and leave notices are left out. Reads a zip of up to
                  64 GB and 2 million files, up to 256 MB in one JSON file and
                  100 MB in one attachment.
  export          Write a workspace out in Slack's export format, which tools
                  that read Slack's exports read, and import-slack reads back.
                  Public channels only; --everything adds private channels and
                  direct messages. The zip holds the files too. No passwords,
                  sessions or keys are in it. It can run while the server does.

Calls between networks

  Calls go straight between people's devices. Where their networks will not
  allow that, a TURN relay carries the call. Set one in the environment:
  OWNBASE_TURN_URLS and OWNBASE_TURN_SECRET for your own (coturn with
  use-auth-secret; each member is given a password that lasts a day), or
  OWNBASE_CLOUDFLARE_TURN_KEY_ID and OWNBASE_CLOUDFLARE_TURN_API_TOKEN for
  Cloudflare's. OWNBASE_ICE_SERVERS adds STUN servers, or a relay whose
  password every member may see.
${extensions.map((extension) => `\n${withoutTrailingNewlines(extension.help)}\n`).join("")}`);
}

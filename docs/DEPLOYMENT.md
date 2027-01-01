# Hosting OwnBase

## Windows and LAN

Build an installer with `pnpm build:win`.
The output is `apps/desktop/release/OwnBase-Setup-0.2.0.exe`. Local builds are
unsigned unless you supply a signing certificate; Windows may show SmartScreen.
A published release carries the installer, the server bundle and `SHA256SUMS`;
check a download with `Get-FileHash -Algorithm SHA256 <file>` against that list.
Releases from December 2026 on also have signed build provenance for each of
those files and for the container image, saying which workflow run and commit
built them: `gh attestation verify <file> --repo Blazeiscoding/OwnBase`, or
`gh attestation verify oci://ghcr.io/blazeiscoding/ownbase:<version> --repo
Blazeiscoding/OwnBase` for the image.
Its notes name the commit it was built and tested from, which Diagnostics in the
app and `/api/server-info` on a server also report. Release installers are not
code-signed yet.

On Linux, `pnpm build:linux` builds `OwnBase.AppImage` and
`ownbase_0.2.0_amd64.deb` for 64-bit Linux, beside the Windows output. Install
the `.deb` with `sudo apt install ./ownbase_0.2.0_amd64.deb`, or make the
AppImage runnable with `chmod +x OwnBase.AppImage` and open it. The AppImage
needs libfuse2 (`sudo apt install libfuse2t64` on Ubuntu 24.04). Chromium's
sandbox needs unprivileged user namespaces, which Ubuntu 24.04 and later allow
only to programs with an AppArmor profile. The `.deb` installs one; the AppImage
cannot, so on those versions use the `.deb`, or add a profile for the
AppImage's path yourself. The AppImage's launcher passes `--no-sandbox` where
the sandbox cannot start; OwnBase then says why and closes instead of opening
without it.

Every change to the app merged to `main` is built, tested and published as the
next alpha (`v0.2.0-alpha.4` after `v0.2.0-alpha.3`) by the Release workflow.
It is published as a normal release, not a pre-release, and marked Latest on
GitHub, so GitHub, the download buttons on the website and the desktop app's
updates all name the same newest version. A run by hand, or from a pushed
version tag, still leaves a draft to look over first, marked as a pre-release
when its tag has a hyphen.
Publishing that draft creates its tag, and a tag whose release is already out
builds nothing, so no second draft appears.

Releases were betas (`v0.1.0-beta.1` to `v0.1.0-beta.39`) until November 2026,
when they became alphas of 0.2.0 so the versions keep rising. A Windows copy of a
beta does not update to an alpha by itself, because electron-updater never moves
a beta down to an alpha; install the newest alpha from the website once.

Install, choose **Host a workspace on this computer**, name it, and create the
owner account. Allow incoming TCP on the displayed port through the host firewall.
Other desktop users can discover the workspace on the same LAN or connect using
`192.168.1.42:8543`. Browsers can use the same address for chat.

The host computer must stay running and awake. For temporary internet sharing,
use **Open to all** and Cloudflare Tunnel as described below. A VPN such as
Tailscale, a VPS, or a public IP with port forwarding are alternatives. An IP
address alone does not bypass NAT, CGNAT, or firewalls. LAN discovery does not
cross routers.

Each hosted workspace has its own folder under the app's user-data folder
(`%APPDATA%\OwnBase` on Windows, `~/Library/Application Support/OwnBase` on
macOS, `~/.config/OwnBase` on Linux), in `hosted/w-<random id>/`. The folder is fixed when the workspace is created and
does not follow its name, so two workspaces may share a name and renaming one
moves nothing; folders made by earlier versions, named after the workspace, are
adopted as they are. **Manage hosting** shows the running workspace's data folder.
Advanced deployments can set `OWNBASE_USER_DATA_DIR` to choose the desktop profile location.

### Closing the window, and quitting

While a workspace is hosted, or starting or stopping, closing OwnBase's window
does not stop it. The window goes to the system tray, whose icon offers **Open
OwnBase**, what is hosted and on which port, **Stop hosting** and **Stop
hosting and quit**. Neither asks first, since each already says that hosting
stops. Launching OwnBase again, or opening an `ownbase://`
link,
also brings the window back. On a desktop with no tray, closing minimizes the
window instead. With nothing hosted, closing the last window quits on Windows and
Linux; macOS keeps the app in the dock as usual.

A bar under a workspace you are hosting says so and offers **Manage hosting**: the
workspace's name, the addresses teammates connect to, its port and its data
folder. Its **Stop hosting** stops at once, as the tray's does, and disconnects
everyone connected. Quitting while hosting other than from the tray asks first.
Messages, files and accounts stay on disk. Quitting
waits for a start already under way, and for the server to finish what it is
doing. If stopping fails, OwnBase stays open and says so. If it fails while
quitting, you can keep OwnBase open or quit anyway; quitting anyway ends at
once and may lose changes still being written, but never deletes workspace data.

If the last-used hosting settings cannot be saved, the workspace keeps running and
Manage hosting shows a warning.

### Reopening, renaming and starting with the computer

Every workspace hosted on this computer is listed under **Hosted on this
computer** in the host dialog, where each can be started again with its messages,
renamed, given a different port or backed up. The join screen offers the most
recently hosted one back with one click. Use the list to reopen a workspace:
creating a new one under the same name starts a separate, empty workspace, and
the dialog says so. The workspace's owner and administrators can also rename it
from **Workspace settings** while it runs, and the list takes the new name.

While a workspace is running, **When this computer starts** offers two choices:
**Start hosting it when OwnBase opens**, and, where the system supports it,
**Open OwnBase when you sign in to this computer**. With both on, the workspace
is back for teammates once the computer restarts and someone signs in, and
OwnBase waits in the tray. Only one workspace can be chosen. Starting this way
hosts on the network; a temporary **Open to all** link is never reopened by
itself, since its address changes every time. When a stable address is set up (see
below), a third choice appears: **Also reopen it when the workspace starts with
OwnBase**. It is kept for that workspace and that address only. After starting,
OwnBase opens the address the usual way, checking that it reaches this
workspace, and new accounts need an invite. If the address has changed, cannot be
reached or fails the check, the workspace keeps running on the network and the
reason is shown the next time the window is opened. A restored workspace still held
from a backup is never started this way. If the chosen workspace cannot
start, the reason is shown the next time the window is opened.

A port you chose for a workspace, when creating it or with Change port, is kept:
if another program holds it, the workspace does not start and says so, rather
than moving to another port. A workspace left on the usual port moves to a free
one and Manage hosting says where.

While nothing is running, the same section appears above the list whenever a
workspace is chosen to start, a start failed, or OwnBase opens at sign-in, so
a workspace that cannot start can be taken off starting with OwnBase, and
OwnBase off sign-in, without starting it first or removing it from the list.

Current limit: opening at sign-in has not been tried on an installed macOS system.
If macOS holds the registration for approval, the dialog says to allow OwnBase
under Login Items in System Settings.

On Linux, OwnBase adds `ownbase.desktop` to `~/.config/autostart` (or
`$XDG_CONFIG_HOME/autostart`), which desktops that follow the XDG autostart
spec open at sign-in. It starts the AppImage the setting was turned on from, and
OwnBase writes the entry again at each start while it is on, so it follows an
AppImage you move. Turned off in the desktop's own startup settings, it counts as
off. It has not been tried on a real Linux desktop.

### Backing up from the desktop

**Back up now** copies a hosted workspace into a new folder you choose, and
**Automatic backups** does the same every day or week into one folder, keeping
the newest few. Each copy hard-links the attachments the newest earlier copy in
that folder already holds, so a folder of copies takes about the room of one
plus what changed (see [Backups on a schedule](#backups-on-a-schedule)). A copy
is kept only if it holds the same workspace as the one listed, retention never removes the copy it has just made, and an older copy
counts toward the number kept only after it passes the same check as
`verify-backup`. A failed automatic copy keeps its error across restarts and waits
one hour before retrying; repeated failures double that delay up to 24 hours.
**Back up now** can make an immediate copy, and choosing an automatic backup
folder explicitly resets the delay. **Try the backup again** in the tray or
hosting window also retries immediately. Failed captures never trigger removal of
older verified backups. An attachment already missing from the workspace's folder
does not stop a copy: it is listed as lost in the copy's manifest, the hosting
window says how many were left out, and the newest older copy that still has
the file is kept past the number kept. See
[Attachments missing from the workspace folder](#attachments-missing-from-the-workspace-folder).

**Restore from a backup…** checks a backup, then restores it as a hosted
workspace without starting it; it will not restore over a workspace already
hosted here. A restored workspace is held until you put it back in use, and the
hold survives restarting OwnBase. While held, it is listed as "Restored, not
in use yet", is taken off starting with OwnBase, and **Look inside** starts
it on this computer only: nothing it had queued is sent, no app is called, it is
not announced on the network and it cannot be opened to all. After restoring,
the dialog says what the backup would bring back: sign-ins it still accepts,
scheduled messages waiting, app events not yet delivered and the apps it calls.
**Put back in use…** asks first, then starts it as the workspace itself, which
clears the hold for good.

Only Windows has been checked. The packaged tests close the window while hosting,
read the tray menu, stop hosting from the tray and from Manage hosting, quit from
the tray, and quit with nothing hosted; the system's own
quit confirmation is answered by the test, never shown. Whether a
tray appears on Linux depends on the desktop environment: GNOME shows one only
with an extension such as AppIndicator. CI starts the Linux app under a virtual
display with no tray, and macOS has not been run.

## Temporary internet sharing with Cloudflare Tunnel

OwnBase's **Open to all** button creates a
[Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)
from a random `https://…trycloudflare.com` address to the workspace on this
computer. It needs no Cloudflare account, domain, inbound firewall rule, port
forward, or public IP. `cloudflared` makes an outbound connection to Cloudflare;
friends use the public address while that connector is already running.

![A friend's browser opens the trycloudflare.com link at Cloudflare's edge. The tunnel that cloudflared opened outbound from the host computer carries it to cloudflared, which passes the web app, API requests and WebSockets to the workspace at 127.0.0.1.](diagrams/public-link.svg)

### Install cloudflared

The desktop app can install it for you: when it is missing, **Manage hosting →
Share on the internet** offers **Install cloudflared**. OwnBase uses winget on
Windows (for your account only, without an administrator) or Homebrew on macOS
and Linux. Without either, or when that fails, it downloads Cloudflare's latest
release from GitHub into its own folder, and keeps it only when it matches the
SHA-256 digest GitHub publishes for it.

To install it yourself instead, use Cloudflare's [official downloads](https://developers.cloudflare.com/tunnel/downloads/),
then check the installed version. On Windows, run these commands in PowerShell:

```powershell
$msi = Join-Path $env:TEMP "cloudflared-windows-amd64.msi"
Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.msi" -OutFile $msi
Start-Process msiexec.exe -Verb RunAs -Wait -ArgumentList @("/i", "`"$msi`"")
```

Open a new PowerShell window and verify the installation:

```powershell
cloudflared --version
```

On macOS with Homebrew:

```sh
brew install cloudflared
cloudflared --version
```

On Debian, Ubuntu, or another Debian-based distribution, use
[Cloudflare's package repository](https://pkg.cloudflare.com/):

```sh
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install cloudflared
cloudflared --version
```

If `cloudflared` is elsewhere, set `OWNBASE_CLOUDFLARED` to its full path
before starting OwnBase.

### Open and share the desktop workspace

1. In OwnBase, choose **Host a workspace on this computer**, open it, and
   create its owner account while it is still local.
2. Open **Manage hosting** and select **Open to all**. Leave **Require an invite
   link to create an account** selected unless everyone who learns the public
   address should be able to create an account.
3. Wait for OwnBase to show the `https://…trycloudflare.com` address. The app
   starts and monitors `cloudflared`; a Cloudflare account is not required.
4. Open **Workspace → Invite people**, generate an invite, then choose **Copy
   link** under **Browser link**. Send that complete link to a friend. It opens
   the browser client with the invite code filled in; the friend does not
   install `cloudflared`.
5. Keep the host computer awake and keep OwnBase running. **Close public
   link**, **Stop hosting**, or quitting OwnBase ends the connector and makes
   that address unusable. Opening it again creates a different address, so send
   a new invite link.

The public HTTPS address carries the browser client, API requests, and
WebSockets used for chat. Opening the invite link on another computer sends the
request to Cloudflare's edge, which forwards it through the tunnel that the host
already opened. A click cannot open a tunnel on a host that is offline.
While that connector is active, the embedded server accepts Cloudflare's
visitor-address header only from a loopback peer so its unauthenticated limits
remain separate per visitor. It stops trusting that header as soon as the public
link closes; LAN and other network peers cannot supply it.

**Open to all** adds Cloudflare's STUN service for peer-to-peer huddles. That is
enough for most networks, but some, such as mobile data and strict office
networks, will not let two people reach each other directly: chat works while
their call stays on **Connecting…**. Calls between them need a TURN relay. Add
one in **Manage hosting**, under **Calls from other networks**:

- **Cloudflare**: a TURN key's ID and API token, from the Realtime section of the
  Cloudflare dashboard. The token stays on the host computer, encrypted by the
  operating system; each call is given a password from Cloudflare that lasts a
  day.
- **Another TURN server**: its `turn:` or `turns:` addresses, username and
  password. Everyone in a call is given that username and password.

**Test** checks that the relay gives this computer a route before anyone
depends on it. A change reaches calls that start afterwards; a call stuck on
**Connecting…** picks it up when it retries. If Cloudflare later refuses the key,
the card says so.

### Use an address you already have

A Quick Tunnel gives a different address every time it opens, so every invite
link has to be sent again. If something already carries a public HTTPS address
to this computer, give that address to OwnBase instead and **Open to all**
verifies and uses the same one every time.

Open **Manage hosting**, put the address under **Your own address**, and save.
OwnBase starts no connector in this mode. It checks that the address reaches
this workspace, publishes it into browser, invite and message links, and keeps
checking while the link is open. OwnBase itself needs no domain or Cloudflare
account for this mode, although the outside service you choose can have its own
account or domain requirements.

The outside service remains in charge of public access. **Close public link**
stops OwnBase from monitoring and putting the address into new links, but it
cannot stop a Funnel, proxy, or tunnel that OwnBase did not start. As long as
that service and the hosted workspace are running, the address remains
reachable. Stop the outside service, or stop hosting, when the workspace must no
longer be public. An old invite link keeps the stable base address, but its code
can still expire or reach its use limit.

The carrier must forward every HTTP path and WebSocket upgrade to
`http://127.0.0.1:<port>`; forwarding only the home page is not enough for the
API or live chat. A Tailscale Funnel, a WebSocket-capable reverse proxy, a VPS
with a reverse tunnel, or another tunnel can do this. Use the actual port
**Manage hosting** shows for the workspace; it can differ from 8543 when that
port was already occupied.

Holding a port is not the same as owning it. On Windows a program already
listening on `127.0.0.1:8543` does not stop OwnBase binding `0.0.0.0:8543`,
and loopback requests then go to that program rather than the workspace, so a
carrier forwarding there reaches the wrong thing. OwnBase checks this when
hosting starts and says so in **Manage hosting**; stop the other program and
start hosting again, or host on a different port. **Open to all** refuses
either way, because the address has to answer as this workspace before it is
published.

#### With Tailscale Funnel

[Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) gives a
stable HTTPS name with a real certificate and no domain to buy. It is available
on every Tailscale plan; Tailscale's Personal plan is free but is for
non-commercial use, and caps how many people share a tailnet. That cap counts
Tailscale accounts, not workspace members: a Funnel is open to the internet, so
teammates join OwnBase through the address in a browser and need no Tailscale
account at all. Funnel is currently beta and has non-configurable bandwidth
limits. It also needs
MagicDNS, HTTPS certificates, and the Funnel node attribute in the tailnet
policy. The first command can open Tailscale's approval page to enable those
settings; the person approving it needs the appropriate tailnet role.

Install Tailscale and sign in. On Windows, open PowerShell as Administrator and
run the command with the port shown by OwnBase (8543 is only the usual
value):

```powershell
$port = 8543
tailscale funnel $port
```

That form runs in the foreground. Keep the PowerShell window open while people
use the workspace, and press Ctrl+C to stop the Funnel. To let Tailscale keep it
running in the background instead, use:

```powershell
tailscale funnel --bg $port
```

Stop all Funnel routes on that computer when sharing is finished:

```powershell
tailscale funnel reset
```

On Linux, use the same commands through `sudo` unless that user was configured
as Tailscale's operator:

```sh
port=8543
sudo tailscale funnel "$port"
# Or keep it in the background:
sudo tailscale funnel --bg "$port"
# Later, remove the public Funnel configuration:
sudo tailscale funnel reset
```

Funnel prints a name like `https://box.tail1234.ts.net`; paste it into **Your own
address**. The public HTTPS listener can use only port 443 (the default), 8443,
or 10000. The `8543` above is the local OwnBase target, not the public
listener. On macOS, forwarding a port needs one of the GUI builds — Tailscale
documents the Standalone system extension for this, and the open-source
`tailscaled` build is what its file-sharing rule is about, not ports. Check
[which macOS variant you have](https://tailscale.com/docs/concepts/macos-variants)
if `tailscale funnel` refuses the port.

OwnBase does not sign in to Tailscale or change the tailnet policy. Those
steps belong to Tailscale's own client and approval page, and the Windows command
needs Administrator rights. OwnBase takes only the finished public address;
it never receives Tailscale account credentials.

#### Setting it outside the app

`OWNBASE_PUBLIC_URL` sets the same address from the environment, for a
service or a scripted install. An address set
that way is shown in **Manage hosting** but cannot be edited there, since the
app does not own it. A saved address takes precedence over both, so an old
variable in a shell cannot quietly replace one somebody typed into the app.

The address has to be a public HTTPS origin, the same rule described below. If
it stops answering as this workspace, OwnBase gives it up after several
checks in a row fail, removes it from new links, and says so in **Manage
hosting**. A brief network blip does not invalidate the links you have sent.
This does not shut down the outside carrier; use its own stop command when the
address itself must stop accepting connections.

### A stable address OwnBase runs for you

If you own a domain on Cloudflare, OwnBase can run the connector itself
rather than leaving it to you. Open to all then starts and stops a Cloudflare
named tunnel with the workspace, at an address that does not change. This needs
a domain; the section above needs none.

Create a **remotely managed** tunnel in Cloudflare's
[Tunnels dashboard](https://one.dash.cloudflare.com/), then add a Published
application route whose hostname is your public address and whose service URL is
`http://127.0.0.1:8543`, replacing 8543 with the port **Manage hosting** shows.
Do not use `cloudflared tunnel create` for this flow: that command creates a
locally managed tunnel with a credentials JSON file, while OwnBase's
`--token-file` flow requires a remotely managed tunnel.

In the tunnel's dashboard page, choose **Add a replica** and copy the connector
token (the `eyJ…` value in Cloudflare's installation command) into a file
readable only by your account. OwnBase never reads its contents; it passes
the path to [`cloudflared --token-file`](https://developers.cloudflare.com/tunnel/reference/run-parameters/#token-file).
That option requires `cloudflared` 2025.4.0 or later, so check
`cloudflared --version` and update it first when needed.

Environment variables belong to the process that starts OwnBase. On Windows,
set both in PowerShell and launch the installed app from that same window so it
inherits them:

```powershell
$env:OWNBASE_TUNNEL_URL = "https://chat.example.org"
$env:OWNBASE_TUNNEL_TOKEN_FILE = "C:\Users\sam\.cloudflared\chat-token.txt"
Start-Process "$env:LOCALAPPDATA\Programs\OwnBase\OwnBase.exe"
```

If OwnBase was installed elsewhere, replace the last path with the path to
its `OwnBase.exe`. To launch it later from the Start menu, save the two values
as user environment variables first, then sign out and back in so newly launched
apps inherit them. The token itself stays in the protected file; the environment
contains only its path.

On Linux, export the values and start OwnBase from that same shell, as
`ownbase` when it was installed from the `.deb`, or the AppImage's path:

```sh
export OWNBASE_TUNNEL_URL=https://chat.example.org
export OWNBASE_TUNNEL_TOKEN_FILE=/home/sam/.cloudflared/chat-token
./OwnBase.AppImage
```

The same inheritance rule applies on macOS: a GUI app opened from Finder or the
Dock does not inherit variables exported in an unrelated terminal. Start its
executable from the configured shell or provide the values through the service
or launcher that owns the app process.

`OWNBASE_TUNNEL_URL` has to be a public HTTPS origin: a hostname with a dot,
and no path, query, credentials, or fragment. Loopback and private-network
suffixes (`.local`, `.internal`, `.home`, `.lan`, `localhost`) and bare IP
addresses are refused, and so is a trailing dot. An accented hostname is
accepted and stored in its punycode form. A non-standard HTTPS port is allowed,
for the alternate ports Cloudflare proxies. Setting only one of the pair, naming
a token file that is not there, or giving an address that cannot be published
is reported in **Manage hosting** and leaves **Open to all** unavailable, rather
than quietly opening a temporary address nobody was given. Environment variables
are read when the app launches, so fully quit and restart OwnBase from the
correct environment after changing them. After installing `cloudflared` or
creating a missing token file, reopen **Manage hosting** (or use **Check again**
when shown) to refresh the status.

**Open to all** then starts the saved connector and waits until the configured
address reaches _this_ running workspace before publishing it. If the address
answers as something else — another workspace, or a route left pointing
somewhere old — opening fails and says which Cloudflare route to correct. What
the connector prints is kept out of OwnBase's messages and logs, because it
can quote the token it was given.

Closing the public link or quitting stops the connector, and the address stops
working until it is opened again. Unlike a Quick Tunnel, the address itself
survives, so invite links already sent keep working the next time you open it.

### Run a Quick Tunnel with the standalone server

Build the server first, start it only on the local interface, and create the
owner account before exposing it:

```sh
pnpm install
pnpm build
node apps/server-cli/dist/ownbase-server.js --data ./data --name "My Team" --host 127.0.0.1 --invite-only
```

Open `http://127.0.0.1:8543`, create the owner, then stop the server with
Ctrl+C. In one terminal, start a Quick Tunnel and keep it running:

```sh
cloudflared tunnel --url http://127.0.0.1:8543
```

Copy the `https://…trycloudflare.com` address it prints. In a second terminal,
set the STUN configuration and restart the same data directory with that exact
address. On macOS or Linux:

```sh
export OWNBASE_ICE_SERVERS='[{"urls":"stun:stun.cloudflare.com:3478"}]'
node apps/server-cli/dist/ownbase-server.js --data ./data --name "My Team" --host 127.0.0.1 --invite-only --public-url https://YOUR-RANDOM-NAME.trycloudflare.com
```

Or in PowerShell:

```powershell
$env:OWNBASE_ICE_SERVERS='[{"urls":"stun:stun.cloudflare.com:3478"}]'
node apps/server-cli/dist/ownbase-server.js --data ./data --name "My Team" --host 127.0.0.1 --invite-only --public-url https://YOUR-RANDOM-NAME.trycloudflare.com
```

Sign in through the public address, open **Workspace → Invite people**, and send
the copied browser invite link. Stop the server and `cloudflared` with Ctrl+C
when finished. The STUN setting is optional for chat; it has the same no-TURN
limitation described above.

### Quick Tunnel limits

Cloudflare describes Quick Tunnels as a testing and development feature. They
have no SLA, give a random address for the life of the process, and are limited
to 200 concurrent in-flight requests. WebSockets work, which is what OwnBase
chat uses, but Server-Sent Events do not. See Cloudflare's
[Quick Tunnel documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)
and [Tunnel FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/)
for the current limits. Use a named tunnel, your own domain, and a supervised
server process for a stable deployment; Cloudflare documents that flow under
[Create a locally-managed tunnel](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/).

Cloudflare also says Quick Tunnels are unsupported while a
`.cloudflared/config.yaml` file is present. If `cloudflared` refuses to create
the temporary link for that reason, temporarily move that file aside, retry,
and restore it before using its named-tunnel configuration again.

## Docker and VPS

Every release publishes an image for linux/amd64 and linux/arm64 to
`ghcr.io/blazeiscoding/ownbase`. The release run builds it from the release's
commit, runs the container tests against it, and pushes that same image under
the release's version without its `v` (`0.2.0-alpha.5`); `latest` follows the
newest release, as the website's downloads do. The release notes give its digest.
Run it with no clone:

```sh
docker run -d --name ownbase -p 8543:8543 -v ownbase-data:/data ghcr.io/blazeiscoding/ownbase
```

The server prints the claim code the first person to sign up needs
(`docker logs ownbase`). For the compose file, which names the workspace, makes
it invite-only, restarts the server and drops its privileges, fetch it on its own:

```sh
curl -fsSLO https://raw.githubusercontent.com/Blazeiscoding/OwnBase/main/docker/docker-compose.yml
docker compose up -d
```

The compose file publishes the port on `127.0.0.1` only, so the server is at
`http://localhost:8543` on that machine and nowhere else until a reverse proxy
on the machine serves it (see [Behind a reverse proxy](#behind-a-reverse-proxy));
its comments show the command with `--public-url` and `--trusted-proxies` for
that (see [A proxy on another address](#a-proxy-on-another-address-such-as-in-docker)). To
reach it from other machines with no proxy, change its `ports` line to
`"8543:8543"`. It also runs the container read-only apart from its two volumes
and a small `/tmp`, caps its memory at 1 GB and its processes at 256, and keeps
at most five log files of 10 MB (see [The server's log](#the-servers-log)). Commented lines show the settings for email and
a storage limit.
`OWNBASE_VERSION` in the environment or a `.env` beside the file pins a release.
Image tags have no leading `v`: `0.2.0-alpha.5`, not the `v0.2.0-alpha.5` GitHub
shows in a release's name. The compose file only pulls, so a tag that does not
exist fails with the pull. To build from source, run
`docker compose -f docker/docker-compose.yml -f docker/compose.build.yml up -d --build`
from a clone.
Data lives in a named volume at `/data`; the server runs as a non-root user (see
[Data in a folder of your own](#data-in-a-folder-of-your-own) to use a host folder).

The workspace's folder holds every message and secret, so only the account the
server runs as may open it. The server makes the folder, its `files` folder and
backup folders `0700` and the database `0600`, and `ownbase-server` runs with
umask `0077`, so all it writes is private too. When it starts on a folder an
older version left readable, it makes it private and says so once in its log.
A folder another account owns, such as a bind mount owned by your own user and
not the container's, is left as it is, with a warning. To read the files from
the host, use the server's account or root. On Windows the folder keeps the
permissions Windows gives it.
The compose file's `--name` and `--invite-only` set up a new workspace; once it
has an owner, its name and who may join are changed in **Workspace settings**,
and a restart keeps them (see [Who may join](#who-may-join)).
The workspace's icon is set there too, by the same people, and kept in the
database's `meta` table (`workspace_icon_type`, `_version` and `_data`), so a
backup and a restore carry it. It is a PNG, JPEG or WebP of at most 256 KB and
1024 pixels a side; the app cuts the picture someone chooses to 256 pixels
square before sending it, and the server checks its first bytes and never
decodes or resizes it. `PUT` and `DELETE /api/admin/workspace/icon` change it,
each recorded in the administrative record without the image, and
`GET /api/workspace/icon` serves it to anyone, signed in or not, since the join
screen shows it; asked for with `?v=<version>`, as clients do, it may be cached
for a year, as a new picture has a new version.

Custom emoji are kept in the database too, each picture in the `custom_emoji`
table, so a backup and a restore carry them. A workspace holds up to 1,000. Each
is a PNG, GIF or WebP of at most 256 KB and 256 pixels a side under a name of 1 to
32 lowercase letters, digits, dashes or underscores that no standard emoji has.
The app makes a larger still picture smaller before sending it; a GIF is sent as
it is, since resizing it would stop it moving. The server checks the first bytes
and never decodes or resizes a picture. Any member adds one unless
**Workspace settings** keeps adding to admins; whoever added one, or an admin,
removes it, and both are in the administrative record. Adding takes from the
same upload allowance as files. Messages and reactions name an emoji as
`:name:`, so removing one rewrites nothing: they show the name as text.
`GET /api/emoji/<id>/picture` serves a picture to anyone signed in and may be
cached for a year, since a name added again gets a new id. An animated picture
plays as its file says, also when the device asks for reduced motion.
`GET /api/health` checks the process and database. Docker's health status reports
failures; the restart policy restarts exited processes, not merely unhealthy ones.
The image asks it on port 8543. To listen on another port inside the container,
set `OWNBASE_PORT` rather than adding `--port`, so the server and the check agree.

### Data in a folder of your own

The server in the image runs as the account `ownbase`. To keep the workspace in
a folder on the host rather than in the named volumes, look up that account's
uid and gid, and give the folders to it before the first start:

```sh
docker run --rm --entrypoint id ghcr.io/blazeiscoding/ownbase
sudo mkdir -p /srv/ownbase/data /srv/ownbase/backups
sudo chown -R <uid>:<gid> /srv/ownbase
```

Then mount them in their place: `-v /srv/ownbase/data:/data` with `docker run`,
or `- /srv/ownbase/data:/data` and `- /srv/ownbase/backups:/backups` under the
compose file's `volumes`. A folder the server cannot write stops it at start,
with a line that names the folder and the uid and gid it runs as.

### Checking the image

Each release's image comes with signed build provenance: a Sigstore statement,
kept with the repository's attestations, that the Release workflow built that
digest from the release's commit. Check it before you run a new version:

```sh
gh attestation verify oci://ghcr.io/blazeiscoding/ownbase:0.2.0-alpha.5 --repo Blazeiscoding/OwnBase
```

It needs the GitHub CLI and pulls nothing. It fails for an image that no
release run of this repository built, or one changed since. Use
`oci://ghcr.io/blazeiscoding/ownbase@sha256:<digest>` with the digest from the
release notes to check the exact image you will run, and pin that digest in the
compose file (`image: ghcr.io/blazeiscoding/ownbase@sha256:<digest>`) so a
moved tag cannot change it.

The server's npm packages are bundled into its one file, where a scanner cannot
see them, so the image lists them in `/app/ownbase-server.cdx.json`, a
CycloneDX SBOM with each package's name, version, purl and license. Trivy and
Syft read it from the image by its ending, and so check those packages against
their advisories too. The license texts those packages ship with are in
`/app/THIRD-PARTY-LICENSES.txt`. The server's release download has both files
beside `ownbase-server.js`. The build stops when a bundled package has no
license text.

### Updating and backing up with Docker

The compose file mounts a second volume, `ownbase-backups`, at `/backups` and
passes `--backup-dir /backups`, so the server takes a verified backup there
every 24 hours and keeps the newest 7 (see
[Backups on a schedule](#backups-on-a-schedule)). The owner's **Download a
copy** is made there too. Each backup holds every attachment, so give that
volume room for several copies of the workspace, or change `--backup-keep`.
With `docker run`, add `-v ownbase-backups:/backups` and `--backup-dir /backups`
to the command to do the same.

To take one yourself, for instance before an update, run the server's own
command inside the running container. The image keeps the server in `/app` as
`ownbase-server.js`, and its data in `/data`:

```sh
docker compose exec ownbase node ownbase-server.js backup --data /data --out /backups/before-update
docker compose exec ownbase node ownbase-server.js verify-backup --from /backups/before-update
```

`--out` must be a new folder. If an attachment is deleted while it copies, the
backup fails rather than leave it out; run it again. To keep a copy off the
machine, copy it out of the volume: `docker compose cp
ownbase:/backups/before-update ./before-update`.

The owner and admins are told in the app when a newer release is out (see
[Hearing about a new release](#hearing-about-a-new-release)). To update to the
newest release, or to the one `OWNBASE_VERSION` names:

```sh
docker compose pull
docker compose up -d
```

`up -d` replaces the container and keeps both volumes. A release that changes
the database's layout upgrades it on the first start, after copying the
database into `pre-upgrade/` in the data volume (see
[Backups, restore, updates](#backups-restore-updates)). To go back to an older
release afterwards, restore the backup taken before the update and pin that
release.

To restore, stop the server and run `restore` in a one-off container with the
same volumes. `restore` swaps folders beside the one it replaces, and `/data` is
the volume itself, so the backup is restored into a folder on the data volume,
`/data/.restored`, and then moved into place. Moving on the same volume renames
and copies nothing, so the backup is copied once, and the workspace it replaces
is kept in a dated `/data/.replaced-` folder:

```sh
docker compose stop ownbase
docker compose run --rm --entrypoint sh ownbase -c '
  set -e
  node ownbase-server.js restore --from /backups/before-update --data /data/.restored
  old=/data/.replaced-$(date -u +%Y-%m-%dT%H-%M-%SZ)
  mkdir "$old"
  for f in /data/* /data/.[!.]*; do
    case "$f" in /data/.restored*|/data/.replaced-*) continue ;; esac
    if [ -e "$f" ]; then mv "$f" "$old"/; fi
  done
  for f in /data/.restored/* /data/.restored/.[!.]*; do
    if [ -e "$f" ]; then mv "$f" /data/; fi
  done
  rmdir /data/.restored'
docker compose start ownbase
```

The one-off container runs as the image's `ownbase` account, so what it
restores belongs to the server, in a named volume or a folder of your own. The
data volume needs room for the restored copy beside the workspace it replaces.
`restore` checks the backup before anything is moved, so a backup it refuses
leaves the workspace as it was. On a new machine, or into a new volume, run the
same `run` command and then `docker compose up -d`; there is nothing to keep, so
its `.replaced-` folder is empty.

`--from` also takes a scheduled backup's folder, such as
`/backups/backup-2026-10-25T03-00-00Z`, or a downloaded copy's `.zip` copied
into the volume with `docker compose cp`. Once the restored workspace is what
you wanted, remove the one it replaced:
`docker compose run --rm --entrypoint sh ownbase -c 'rm -rf /data/.replaced-*'`.
Never run `docker compose down -v` on a real workspace: `-v` deletes both
volumes.

`tests/docker-restore.mjs` runs these steps on every image CI builds: it takes
a backup the way above, restores it over the running workspace and into a new
volume, and starts the server on each.

`GET /api/admin/status`, signed in as the owner or an admin, says whether the
server is keeping up: schema version, uptime, the database and its log on disk,
attachment storage against its limit, free disk space, waiting and failed app
deliveries (with the oldest waiting), shared channels that cannot reach the
other server and the changes waiting for it, queued, held and failed scheduled
messages, how retention's last sweeps went, open connections, and how late the
event loop ran over the last full minute. It is counts, sizes and times only:
no message, file name, address, token or delivery error, so it can be pasted
into a request for help. In the app, the owner and admins find the same figures
at the end of **Diagnostics**, shown in full before they are copied or saved
as a file.

### Reading the workspace status

What each line of the status means, what is ordinary, and what to do when it
is not. There are no fixed warning thresholds yet: they wait on measuring the
workspace on reference hardware (OPT-01). A line that keeps getting worse
between two readings an hour apart matters more than any one number.

| Line                                    | Ordinary                                                                                                                              | Look into it when                                                             | What to do                                                                                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server** (version, schema, uptime)    | The version you installed; uptime since the last start                                                                                | Uptime keeps resetting                                                        | The process is restarting: read its log, and check Docker's restart count or the service manager                                                                                                                       |
| **Database** and **log**                | The log is a few megabytes. SQLite reuses it rather than shrinking it, so its size is the most it has needed since the server started | The log keeps growing across readings                                         | Something kept the database open for reading a long time, such as a very long backup. It is folded back in when that ends, and removed when the server stops                                                           |
| **Attachments**                         | Below the `--storage-limit-mb` you set, or "no limit"                                                                                 | Close to the limit                                                            | Raise the limit, or remove old files (deleting their messages frees them), or turn on [Keeping less history](#keeping-less-history). Uploads past the limit are refused with `507`; nothing is lost                    |
| **Attachment removal**                  | 0 waiting, or a few for a moment; 0 retrying and set aside                                                                            | Retrying or set aside above 0                                                 | Retrying: the log's `attachment cleanup deferred` names each file and error, often a permission or a file held open; each is tried again later. Set aside: not a file name the server gives, never tried               |
| **Free disk**                           | Comfortably more than the database and attachments together                                                                           | Less than the next few weeks of growth, or less than one backup               | Free space before the disk fills: a full disk stops every write, messages included. "unknown" means the system did not say                                                                                             |
| **App deliveries** waiting              | 0, or a few for a moment                                                                                                              | The count, or how long the oldest has waited, keeps growing                   | A receiver is slow or not answering; deliveries to it wait in order. Check the app's endpoint. See [Integration delivery](#integration-delivery)                                                                       |
| **App deliveries** given up             | 0                                                                                                                                     | Above 0                                                                       | An endpoint used up its retries, and its queue was set aside with it. Repair the endpoint, then retry in **Apps and integrations**, which restores the queue in order. Kept seven days                                 |
| **Shared channels**                     | 0 not reaching the other server; 0 changes waiting, or a few for a moment                                                             | One not reaching it, or a change waiting, for more than an hour               | The other server is down or has moved. **Workspace settings → Shared channels** says which and why; tries go on, at least every 10 minutes. Also counted as background work                                            |
| **Scheduled messages** queued           | Messages people scheduled                                                                                                             | —                                                                             | Nothing; they send when due                                                                                                                                                                                            |
| **Scheduled messages** held for a retry | 0                                                                                                                                     | Above 0 for long                                                              | Each is waiting on something that may clear: an archived channel, a lost membership, a deactivated author. It is tried again a minute later, or as soon as that changes                                                |
| **Scheduled messages** failed           | 0                                                                                                                                     | Above 0                                                                       | Terminal: the author sees it as **Not sent** under Scheduled and can reschedule it. Nothing retries it                                                                                                                 |
| **Backups**                             | "not scheduled", or last done within the time between backups, with the next one due                                                  | A failure, or no backup for longer than the time between them                 | The server log says why: usually no room on the disk, or no permission to write to `--backup-dir`. Fix it and the next try goes ahead within the hour                                                                  |
| **History removal**                     | "off", or last done within the hour                                                                                                   | "not run yet" for more than an hour, or failures since                        | Read the server log for `retention sweep failed`, which carries the error. Each failure is tried again the next hour, and the server keeps running                                                                     |
| **Background work**                     | all running                                                                                                                           | Failing for more than a minute or two                                         | Read the server log for `background work failed`, which names the queue and carries the error. The server keeps serving and tries again each round; queued work waits rather than being lost                           |
| **Connections**                         | About one to three sockets per person (tabs, devices)                                                                                 | Many more sockets than people, or both climbing without new members           | Clients reconnecting in a loop, often a proxy that drops WebSockets; see [Behind a reverse proxy](#behind-a-reverse-proxy)                                                                                             |
| **Event loop delay**                    | A few milliseconds at p50 and p99                                                                                                     | p99 near or above 100 ms, the project's main-loop target, minute after minute | The server is busy enough that requests wait. Compare with what was happening (a large import, a retention sweep, a backup) and with free CPU and disk; a sustained figure is worth reporting with the status attached |

The status holds no message, name, file name, address or delivery error, so it
can go into a request for help as it is. **Diagnostics** in the app saves it as
a file for that.

### Metrics for Prometheus

Start the server with `--metrics-token <token>`, or set `OWNBASE_METRICS_TOKEN`,
which keeps the token out of the process list. `GET /metrics` then answers in
Prometheus's text format to a request carrying `Authorization: Bearer <token>`,
and refuses any other with `401`. Without a token the path does not exist. The
token must be at least 16 characters with no spaces.

```yaml
scrape_configs:
  - job_name: ownbase
    scheme: https
    authorization:
      credentials_file: /etc/prometheus/ownbase-token
    static_configs:
      - targets: ["chat.example.org"]
```

To read it by hand:
`curl -H "Authorization: Bearer $OWNBASE_METRICS_TOKEN" https://chat.example.org/metrics`.

Metrics hold counts only: no names, ids, addresses or message text. Requests are
labelled by the route's pattern (`/api/channels/:id/messages`), never the
address asked for, so the number of series stays fixed. An address no route has
is counted under `unmatched`.

| Metric                                                 | Meaning                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `ownbase_info{version}`                                | Always 1; the label carries the server's version                                     |
| `ownbase_uptime_seconds`                               | Seconds since the server started                                                     |
| `process_resident_memory_bytes`                        | The server's resident memory                                                         |
| `nodejs_heap_size_used_bytes`                          | The part of it that is JavaScript heap in use                                        |
| `process_cpu_seconds_total`                            | Counter of CPU time used; `rate()` of it is how many cores are busy                  |
| `process_start_time_seconds`                           | When the server started, in seconds since 1970                                       |
| `process_open_fds`                                     | Files and sockets the server holds open, on Linux                                    |
| `ownbase_memory_limit_bytes`                           | Memory the system allows the server, such as `mem_limit`; absent without a limit     |
| `ownbase_open_sockets`                                 | Sockets open now, signed in or not yet                                               |
| `ownbase_connected_people`                             | People connected now, each counted once however many devices they use                |
| `ownbase_signed_in_sessions`                           | Sessions signed in and not expired                                                   |
| `ownbase_events_written_total`                         | Counter of events written to the workspace's log; `rate()` of it is events a second  |
| `ownbase_http_requests_total{method,route,code}`       | Counter of requests answered                                                         |
| `ownbase_http_request_duration_seconds{method,route}`  | Histogram of how long requests took                                                  |
| `ownbase_database_bytes`, `ownbase_database_wal_bytes` | Size of the database file and of its write-ahead log                                 |
| `ownbase_disk_free_bytes`                              | Free space where the workspace is kept, when the system says                         |
| `ownbase_files_stored`, `ownbase_files_stored_bytes`   | Attachments stored, and their bytes                                                  |
| `ownbase_files_limit_bytes`                            | The `--storage-limit-mb` limit, when one is set                                      |
| `ownbase_file_removals{state}`                         | Deleted attachments whose files are still to be removed: waiting, retrying, rejected |
| `ownbase_app_deliveries{state}`                        | Events for apps waiting to be delivered, and given up on                             |
| `ownbase_shared_channels`                              | Channels shared with other workspaces now                                            |
| `ownbase_shared_channels_failing`                      | Shared channels whose last try to reach the other server failed                      |
| `ownbase_shared_channel_changes_waiting`               | Changes in shared channels waiting to be sent to the other server                    |
| `ownbase_scheduled_messages{state}`                    | Scheduled messages queued, held for a retry, and failed                              |
| `ownbase_backups_enabled`                              | 1 when the server takes backups on a timer                                           |
| `ownbase_backup_last_success_age_seconds`              | Seconds since the last scheduled backup finished well; absent until one has          |
| `ownbase_backup_failures`                              | Scheduled backups failed since the last good one                                     |
| `ownbase_retention_failures`                           | History removals failed since the last good one, when `--retention-days` is set      |
| `ownbase_event_loop_delay_seconds{quantile}`           | How late the event loop ran over the last full minute, at 0.5, 0.99 and 1 (the most) |
| `ownbase_background_queues_failing`                    | Background queues failing now                                                        |
| `ownbase_huddles`, `ownbase_huddle_people`             | Huddles going now, and the people in them                                            |
| `ownbase_push_subscriptions`                           | Browsers subscribed to notifications while OwnBase is closed                         |
| `ownbase_pushes_total{result}`                         | Counter of pushes to closed browsers: sent, failed, or dropped from a full queue     |

The [table above](#reading-the-workspace-status) says what is ordinary for each
of these and what to do when it is not. Good first alerts:
`ownbase_backup_last_success_age_seconds` past twice the time between backups,
`ownbase_disk_free_bytes` below one backup's size,
`ownbase_app_deliveries{state="failed"} > 0`, and
`ownbase_shared_channels_failing > 0` for an hour.
[`docs/monitoring/ownbase.rules.yml`](monitoring/ownbase.rules.yml) holds these
four as Prometheus alerting rules, with one more for memory past 80% of
`ownbase_memory_limit_bytes`. Download it and name it under `rule_files:` in
`prometheus.yml`; change its 24 if backups run more or less often than daily.

### The server's log

The server writes its log to standard output as JSON lines: `docker logs` with
the image, the journal under systemd. Each request gets one line, written when
its answer has gone, with its method, its address (tokens, search words and
other values in it replaced by `REDACTED`), the caller's address, the status,
the time taken in milliseconds and, when the answer says its length, its size
in bytes:

```json
{
  "level": 30,
  "time": 1798735413781,
  "pid": 1,
  "hostname": "3f1c2a9b8e7d",
  "reqId": "mybsmfhu-2",
  "req": { "method": "GET", "url": "/api/me", "remoteAddress": "172.18.0.1" },
  "res": { "statusCode": 200 },
  "responseTime": 1.2,
  "bytes": 224,
  "msg": "request completed"
}
```

Health checks and scrapes of `/metrics` that work are left out, and those that
fail are written as warnings. `--log-level`, or `OWNBASE_LOG_LEVEL`, chooses
the least a line must matter to be written:

| Level            | What is written                                                    |
| ---------------- | ------------------------------------------------------------------ |
| `error`          | Failures only, such as `request failed` with its error             |
| `warn`           | Those and warnings, with no line for requests that went through    |
| `info` (default) | Those, what the server did on its own, and a line for each request |
| `debug`          | All of it, health checks and scrapes that work included            |

Docker keeps the compose file's log in five files of 10 MB, which hold about
145,000 requests at `info` (about 360 bytes each as Docker stores them), under
two hours with 200 people at once. Set `warn` if the requests are of no use to
you, or raise `max-size` to keep them longer.

### An hour of steady use

`scripts/measure-soak.mts` runs one server for a set time against scripted
people who post, reply, edit, delete, react, upload and remove files, join and
leave channels, drop and reconnect, sign in and out, read history and start
huddles, and samples the server once a minute. The **Soak** workflow runs it on
a GitHub runner when started by hand.

The first full run, on 13 November 2026 (v0.2.0, a 4-core runner with 16 GB, Node
24), had 20 people on a workspace seeded with 20,000 messages for 60 minutes:

| Over the hour                | Start       | End         |
| ---------------------------- | ----------- | ----------- |
| Server memory (resident)     | 316 MiB     | 318.1 MiB   |
| JavaScript heap              | 30.3 MiB    | 31.2 MiB    |
| Open handles                 | 32          | 33          |
| Event loop delay, p99        | 12.9 ms     | 11.2 ms     |
| Send to receive, p50 and p99 | 3.7, 157 ms | 3.5, 106 ms |
| Database                     | 17.1 MiB    | 34 MiB      |

"Start" is the first settled minute (the fifth or sixth); the database is as
seeded. About 23,700 actions (10,935 posts, 237 huddles, 211 uploads, 513 reconnects)
and none failed. Memory and heap rose by about 2 MiB and 1 MiB in the first
40 minutes and then stayed level for the last 20; the database grows because it
keeps what was said. Run it again after a change to how the server holds
connections, caches or queues, and compare.

### How many people a server holds

The same hour with more people, on 18 November 2026. People come in blocks of
20, and each block plays the whole cast: six who talk, two who react, one who
uploads, two who leave and join channels, a visitor who signs in and out, three
in a huddle, a reader, and someone who drops and reconnects. So 200 people do
ten times what 20 do, about 3,800 actions a minute, all of them active the whole
hour. Each workspace starts with 1,000 messages a person. Every run was v0.2.0
on a GitHub runner with 4 cores and 16 GB, and Node 24:

| People | Commit    | Runner's CPU       | Memory, minute 5 to 60 | Event loop delay, p99 | Send to receive, p50 and p99 | Actions, failed |
| ------ | --------- | ------------------ | ---------------------- | --------------------- | ---------------------------- | --------------- |
| 20     | `4a218ec` | AMD EPYC 7763      | 247 to 250 MiB         | 12 ms (13)            | 3 and 7 ms (16)              | 23,080, none    |
| 50     | `97a360b` | Intel Xeon 6975P-C | 271 to 323 MiB         | 12 ms (13)            | 2 and 6 ms (10)              | 46,324, none    |
| 200    | `0b20c6d` | AMD EPYC 9V45      | 305 to 344 MiB         | 25 ms (29)            | 6 and 25 ms (37)             | 231,124, none   |

Each latency is the middle of the minutes from the fifth on, with the worst
minute in brackets. The 50-person row ran before `4a218ec`, which changes only
what happens at the hour (below). The JavaScript heap stayed between 29 and 32
MiB in every run; resident memory rises and falls with uploads and the
database's cache, up to 387 MiB at 50 people and 492 MiB at 200.

- **Up to 50 people** (Team): one server holds them with room to spare. The
  server does its work on one core, so 2 cores and 1 GB of memory are enough.
- **Up to 200 people** (Business): one server holds 200 people all active at
  once. Give it 4 cores and 2 GB, as measured, since busy minutes run its event
  loop 25 to 30 ms late.

What bends first at 200 is how late the event loop runs, 25 ms at p99 where 50
people leave it at 12 to 14 ms. Most of the server's work at 200 is sending:
typing, presence and messages each go to everyone who can see the conversation,
a frame for each socket. Since `0b20c6d` the frames a socket gets in one turn
of the event loop go out as one write, and each session is checked once a turn
rather than once a frame. A second hour at that commit on the same CPU gave
the same, 25 ms and 5 and 25 ms. The same hour before it, on the same CPU, ran
the loop 28 ms late with a p99 of 39 ms, and on an Intel Xeon Platinum 8573C 41
ms and 59 ms.

Two changes on 23 December 2026 cut that work again. Who is typing and who is
idle may now wait up to 200 ms for company, so several go out as one write, and
the server remembers which sessions are signed in instead of asking the database
again. `scripts/measure-fanout.mts` plays a busy hour, a message every two
minutes from each person, and says what each kind of event costs. On a Windows
11 PC with other work running, the middle of several runs in turn:

| People acting                    | Server's CPU, of one core | Writes a second   | Send to receive, p99 | Runs of each |
| -------------------------------- | ------------------------- | ----------------- | -------------------- | ------------ |
| 200, at four times the busy hour | 14% before, 9% after      | 4,370 and 1,922   | 17 and 12 ms         | 3            |
| 1,000                            | 63% before, 27% after     | 24,290 and 10,015 | 85 and 49 ms         | 4            |

When all 1,000 come back at once, as after a restart (`--herd`), half are in
after 2.2 s instead of 4.7 s, since connecting now asks the database once who is
away, not once for each person online.

This compares two builds on one machine; it does not say that a server should
be given 1,000 people.

Runners differ, and a busy shared machine is slower than the table. Three more
hours ran on AMD EPYC 9V74 runners before `0b20c6d`. 200 people gave 12 and 106 ms from
send to receive. Two 50-person hours at `4a218ec` gave a p99 of 32 and 177 ms,
with single minutes up to 577 ms, while the server's event loop stayed at 14
and 20 ms. Most of that time was spent outside the server's code, and nothing
failed.

Four fixes came out of these runs. Before `97a360b`, checking
each recipient's session compiled its query afresh, and at 200 people the event
loop ran a second late and the p99 was 5 s. Before `4a218ec`, the hourly
removal of old events, some 200,000 an hour at 200 people, paused the server
for 2 s. Writing each frame on its own, and asking about each session for every
fan-out, were the two largest costs left after that (`0b20c6d`).

Connecting is cheap at every size. `scripts/measure-snapshot.mts` (the Soak
workflow with `measure: snapshot`) times the handshake that sends a connecting
device every member, every channel it can see and everyone's presence, with
each member in 30 channels:

| Members | Public channels | Handshake, p50 and p95 | Its size | 100 connecting at once, all ready in |
| ------- | --------------- | ---------------------- | -------- | ------------------------------------ |
| 50      | 30              | 2.9 and 9.2 ms         | 64 kB    | 496 ms                               |
| 200     | 60              | 3.7 and 7.3 ms         | 102 kB   | 510 ms                               |
| 2,000   | 300             | 9.0 and 14.3 ms        | 529 kB   | 946 ms                               |

These ran on 17 November 2026 at commit `7e8fe93`, before the fixes, which do
not touch the handshake.

Create the owner account before allowing public traffic, using an SSH tunnel if
necessary. The supplied Compose configuration then requires invitations for new
accounts. Place an HTTPS reverse proxy in front and set `--public-url` in the
service's command, e.g. `https://chat.example.org`. WebSocket upgrades must be
forwarded. For an internet deployment, bind the published chat port to localhost
when the reverse proxy runs on the host. The Caddy configuration in
[Behind a reverse proxy](#behind-a-reverse-proxy) works as it is, unless something
else on the same name uses plain `http`: then leave out its `header` line.

## A Linux server with systemd

The server runs straight from Node, without Docker, as a systemd service. systemd
starts it with the machine, starts it again if it stops, and keeps its log. These
steps use Ubuntu 24.04. On another distribution with systemd, install Node 24 its
way; the rest was only tried on Ubuntu.

**1. Node 24.**

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash -
sudo apt-get install -y nodejs
```

**2. The server.** It is one file, `ownbase-server.js`, with the browser client in
`web/` beside it. Every release publishes the two packed as
`ownbase-server-<version>.tar.gz`, the archive the release workflow tested, with
its SHA-256 in the release's `SHA256SUMS`. On the server, download the newest and check it:

```sh
release=https://github.com/Blazeiscoding/OwnBase/releases/latest/download
curl -fsSLO "$release/SHA256SUMS"
file=$(grep -o 'ownbase-server-.*\.tar\.gz' SHA256SUMS)
curl -fsSLO "$release/$file"
sha256sum --check --ignore-missing SHA256SUMS
```

For one version in particular, `release` is
`https://github.com/Blazeiscoding/OwnBase/releases/download/v<version>` instead,
and `https://dl.ownbase.site/v<version>` has the same files. With the
[GitHub CLI](https://cli.github.com) signed in,
`gh attestation verify "$file" --repo Blazeiscoding/OwnBase` also checks that this
repository's release workflow built the archive and nothing changed it since.

To build it yourself instead, in a copy of the repository on any machine with
Node 24 and pnpm, pack it the way the release workflow does, then copy it to the
server. The first line installs only what the server needs, as the Docker image
does, and skips the desktop app's Electron download:

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile --filter "ownbase-server..."
pnpm --filter @ownbase/web build && pnpm --filter ownbase-server build
file=ownbase-server.tar.gz
tar -czf "$file" -C apps/server-cli/dist .
```

Unpack the archive and add a user for the server that cannot sign in:

```sh
sudo mkdir -p /opt/ownbase
sudo tar -xzf "$file" -C /opt/ownbase
sudo useradd --system --no-create-home --home-dir /var/lib/ownbase \
  --shell /usr/sbin/nologin ownbase
```

The files in `/opt/ownbase` stay root's, so the server cannot change its own code.

**3. Settings.** What the server reads from the environment goes in
`/etc/ownbase/ownbase.env`, such as a call relay's secret (see
[Your own relay with coturn](#your-own-relay-with-coturn)). systemd reads the
file before it starts the server, so it can stay readable by root alone:

```sh
sudo install -d -m 755 /etc/ownbase
sudo install -m 600 /dev/null /etc/ownbase/ownbase.env
```

**4. The service.** Save this as `/etc/systemd/system/ownbase.service`, with your
own address in `--public-url`:

```ini
[Unit]
Description=OwnBase workspace server
After=network-online.target
Wants=network-online.target

[Service]
User=ownbase
Group=ownbase
EnvironmentFile=-/etc/ownbase/ownbase.env
ExecStart=/usr/bin/node /opt/ownbase/ownbase-server.js \
  --data /var/lib/ownbase/data --backup-dir /var/lib/ownbase/backups \
  --name "My Workspace" --invite-only --no-mdns \
  --host 127.0.0.1 --public-url https://chat.example.org --trust-proxy
# Asked to stop, the server closes its database first. systemd waits this long.
TimeoutStopSec=30
Restart=on-failure
RestartSec=5

# /var/lib/ownbase, made for the ownbase user and closed to everyone else. It is
# the only place the server can write.
StateDirectory=ownbase
StateDirectoryMode=0700
WorkingDirectory=/var/lib/ownbase
UMask=0077

NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateUsers=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
ProtectProc=invisible
# AF_NETLINK lists the machine's addresses, which the server prints on start.
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RemoveIPC=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged
SystemCallErrorNumber=EPERM
# No MemoryDenyWriteExecute: Node turns JavaScript into machine code as it runs.

[Install]
WantedBy=multi-user.target
```

The workspace lives in `/var/lib/ownbase/data` and the daily backups in
`/var/lib/ownbase/backups` (see [Backups on a schedule](#backups-on-a-schedule)).
The server listens on `127.0.0.1` only, for a reverse proxy on the same machine,
so `--trust-proxy` is safe: nothing else can reach it to forge the proxy's
headers. The Caddy configuration in [Behind a reverse proxy](#behind-a-reverse-proxy)
works as it is, unless something else on the same name uses plain `http`: then
leave out its `header` line. The lines after `UMask` take away what a chat server never needs: reading
other users' files, changing the kernel's settings, gaining privileges, and the
system calls ordinary services do not make. `systemd-analyze security ownbase`
rates the result and lists each setting it checked.

**5. Start it.**

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now ownbase
curl -s --retry 10 --retry-connrefused http://127.0.0.1:8543/api/health
```

The server takes a second or two to start listening; `--retry-connrefused` waits
for it.

With `--public-url` set, creating the first account needs the claim code, which
the server writes to its log when it starts:

```sh
sudo journalctl -u ownbase | grep "Claim code"
```

Open your address and create the first account with that code. That account owns
the workspace.

For a server only your own network uses, leave out `--host`, `--public-url`,
`--trust-proxy` and `--no-mdns`. It then listens on every address, and the desktop
app finds it in its list of servers on the network. From another machine, the
first account still needs the claim code.

**Day to day.**

- `sudo journalctl -u ownbase -f` follows the log.
- After changing the settings file, `sudo systemctl restart ownbase`. After
  changing the unit, `sudo systemctl daemon-reload` first.
- To update, download and check the new archive as in step 2, unpack it into a
  fresh folder and swap that in. Unpacked over the old one, it would leave behind
  the files the new version no longer has:

  ```sh
  sudo rm -rf /opt/ownbase.new && sudo mkdir /opt/ownbase.new
  sudo tar -xzf "$file" -C /opt/ownbase.new
  sudo systemctl stop ownbase
  sudo rm -rf /opt/ownbase.old && sudo mv /opt/ownbase /opt/ownbase.old
  sudo mv /opt/ownbase.new /opt/ownbase
  sudo systemctl start ownbase
  ```

  `/opt/ownbase.old` keeps the version before until the next update. Before the
  new version changes the database's layout, it copies the workspace into
  `data/pre-upgrade/`, which going back to the old version needs (see
  [Backups, restore, updates](#backups-restore-updates)).

- Commands that change the workspace, such as `restore` and `recover`, run with the
  service stopped and as the `ownbase` user, so the files stay its own:

```sh
sudo systemctl stop ownbase
sudo -u ownbase node /opt/ownbase/ownbase-server.js recover --data /var/lib/ownbase/data
sudo systemctl start ownbase
```

**Tried** on 2026-10-28 on a new GitHub Actions machine with Ubuntu 24.04. A
script ran each block above as written, with the archive built from this version
and Node 24.22.1 from NodeSource:

- Step 5's health check answered within two seconds. The server ran as `ownbase`
  with no capabilities and `NoNewPrivs` set. Inside the service, `/opt/ownbase`
  was read-only even to root, and `/home` was hidden.
- The first account needed the claim code from the journal; without it the
  server answered 403. A message, an upload, and the owner's copy, which a child
  process makes, all worked.
- After `kill -9`, the server answered again 6 seconds later, with its data.
- `systemctl stop` ended with status 0, and the database's `-wal` file, 580 KB
  while it ran, was gone: the database closed cleanly.
- `recover` as the `ownbase` user listed the accounts and left every file the
  user's own.
- `systemd-analyze security` rated the service 1.2, "OK".
- Without the four flags, it listened on the machine's address, printed it, and
  an mDNS lookup like the desktop app's found "My Workspace (OwnBase)".

Not tried: starting at boot. The service is enabled. Step 2's download of the
release's archive and the update's swap came later, on 2026-12-31, and were not
part of that run.

## A Windows server, as a service

On Windows the server runs as a service through NSSM, a small program that runs
another one as a service. Windows cannot run Node as a service by itself:
`sc.exe create` with `node.exe` makes the service, but Node never tells Windows it
has started. Windows waits, 30 seconds unless the machine is set to wait longer,
then ends it with error 1053. NSSM starts Node, starts it again if it stops,
writes what it prints to a log, and asks it to stop with Ctrl+C, so the server
closes its database before it exits.

Run these in PowerShell as Administrator. They put the program in
`C:\Program Files\OwnBase` and the workspace in `C:\ProgramData\OwnBase`.

**1. Node 24.** Install Node.js 24 from nodejs.org with the Windows Installer
(`.msi`) and its default choices. It puts `node.exe` in `C:\Program Files\nodejs`.

**2. The server and NSSM.** The first five lines download the newest server
archive and check it against the release's `SHA256SUMS`. It is the same archive
as in step 2 of [A Linux server with systemd](#a-linux-server-with-systemd), which
runs on both. Then copy in the 64-bit `nssm.exe` from NSSM 2.24. nssm.cc is often
unavailable, so the second download line for it takes the same file from the
Internet Archive. NSSM is not signed, so either way the line after checks the file
before it is used. nssm.cc publishes its SHA-1,
`be7b3577c6e3a280e5106a9e9db5b3775931cefc`, and the SHA-256 there is of that same
file.

```powershell
$release = "https://github.com/Blazeiscoding/OwnBase/releases/latest/download"
Invoke-WebRequest "$release/SHA256SUMS" -OutFile SHA256SUMS
$hash, $file = (Select-String 'ownbase-server-.*\.tar\.gz' SHA256SUMS).Line -split '  ', 2
Invoke-WebRequest "$release/$file" -OutFile $file
if ((Get-FileHash $file).Hash -ne $hash) { throw "$file does not match SHA256SUMS" }
New-Item -ItemType Directory -Force "C:\Program Files\OwnBase\server" | Out-Null
tar -xzf $file -C "C:\Program Files\OwnBase\server"
try { Invoke-WebRequest https://nssm.cc/release/nssm-2.24.zip -OutFile nssm-2.24.zip }
catch { Invoke-WebRequest https://web.archive.org/web/20250206084707id_/https://nssm.cc/release/nssm-2.24.zip -OutFile nssm-2.24.zip }
if ((Get-FileHash nssm-2.24.zip).Hash -ne "727D1E42275C605E0F04ABA98095C38A8E1E46DEF453CDFFCE42869428AA6743") { throw "nssm-2.24.zip is not NSSM 2.24" }
Expand-Archive nssm-2.24.zip -DestinationPath .
Copy-Item nssm-2.24\win64\nssm.exe "C:\Program Files\OwnBase\"
```

To build the archive yourself instead, follow the Linux step's second block. In
PowerShell, run `$env:ELECTRON_SKIP_BINARY_DOWNLOAD = 1` on a line of its own,
then `pnpm install` without that prefix, and set `$file` to the archive's name.

nssm.cc also offers a later build, 2.24-101, made for programs that failed to
start under 2.24 on Windows 10 1703. Use 2.24 all the same. On Windows Server 2025,
2.24 did everything in this section, while 2.24-101 never started the server
again after it was ended.

**3. The service.** It starts in the program's folder, so the server's file is
named without a path, and it runs as `NT SERVICE\OwnBase`, an account Windows
makes for this one service, with no password and no rights of its own:

```powershell
$nssm = "C:\Program Files\OwnBase\nssm.exe"
$data = "C:\ProgramData\OwnBase"
& $nssm install OwnBase "C:\Program Files\nodejs\node.exe"
& $nssm set OwnBase AppDirectory "C:\Program Files\OwnBase\server"
& $nssm set OwnBase AppParameters "ownbase-server.js --data $data\data --backup-dir $data\backups --invite-only"
& $nssm set OwnBase DisplayName "OwnBase workspace server"
& $nssm set OwnBase Start SERVICE_AUTO_START
& $nssm set OwnBase AppStdout "$data\logs\server.log"
& $nssm set OwnBase AppStderr "$data\logs\server.log"
& $nssm set OwnBase AppRotateFiles 1
& $nssm set OwnBase AppRotateOnline 1
& $nssm set OwnBase AppRotateBytes 10485760
& $nssm set OwnBase AppRestartDelay 5000
& $nssm set OwnBase AppStopMethodConsole 30000
sc.exe config OwnBase obj= "NT SERVICE\OwnBase"
```

**4. The workspace's folder,** open to that account, SYSTEM and Administrators,
and nobody else. Other people who sign in to the machine cannot read it:

```powershell
New-Item -ItemType Directory -Force "$data\data", "$data\backups", "$data\logs" | Out-Null
icacls $data /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "NT SERVICE\OwnBase:(OI)(CI)M"
```

**5. Start it.**

```powershell
Start-Service OwnBase
Invoke-RestMethod http://127.0.0.1:8543/api/health
Select-String "Claim code" "$data\logs\server.log"
```

The first account made from this machine needs no claim code. From another
machine it needs the one in the log. For other machines to reach the server,
let them through the firewall:

```powershell
New-NetFirewallRule -DisplayName "OwnBase" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8543 -Program "C:\Program Files\nodejs\node.exe"
```

Settings the server reads from the environment, such as a call relay's, go in
NSSM's `AppEnvironmentExtra`, one `NAME=value` each. The server reads them when
it starts:

```powershell
& $nssm set OwnBase AppEnvironmentExtra "OWNBASE_TURN_URLS=turn:turn.example.org:3478" "OWNBASE_TURN_SECRET=the-shared-secret"
Restart-Service OwnBase
```

NSSM keeps them in the service's registry key, which anyone who signs in to the
machine can read. On a computer other people use, that includes the relay's
secret. With it they could use your relay, though the denied addresses in
[Your own relay with coturn](#your-own-relay-with-coturn) keep them out of your
network.

For people outside your network, put the server behind HTTPS and set
`--public-url`, as in [Behind a reverse proxy](#behind-a-reverse-proxy).

**Day to day.**

- `Get-Content "$data\logs\server.log" -Wait -Tail 50` follows the log. NSSM starts
  a new file past 10 MB and keeps the old ones beside it.
- To update, download and check the new archive as in step 2, unpack it into a
  fresh folder and swap that in, so no file the new version dropped stays behind.
  `server.old` keeps the version before until the next update:

  ```powershell
  $dir = "C:\Program Files\OwnBase"
  Remove-Item -Recurse -Force "$dir\server.new", "$dir\server.old" -ErrorAction SilentlyContinue
  New-Item -ItemType Directory "$dir\server.new" | Out-Null
  tar -xzf $file -C "$dir\server.new"
  Stop-Service OwnBase
  Rename-Item "$dir\server" server.old
  Rename-Item "$dir\server.new" server
  Start-Service OwnBase
  ```

- Commands that change the workspace, such as `restore` and `recover`, run with the
  service stopped, from an Administrator PowerShell:
  `node "C:\Program Files\OwnBase\server\ownbase-server.js" recover --data C:\ProgramData\OwnBase\data`.
- `& $nssm remove OwnBase confirm` removes the service and leaves the workspace.

**Tried** on 2026-10-28 on a new GitHub Actions machine with Windows Server 2025.
A script ran each block above as written in Windows PowerShell 5.1 as
Administrator, with the archive built from this version:

- `node-v24.22.1-x64.msi` installed without questions into
  `C:\Program Files\nodejs`.
- nssm.cc answered 503 in three of four runs. The Internet Archive's copy then
  matched the hash.
- The service ran `node.exe` as `NT SERVICE\OwnBase`. The folder's permissions
  listed that account, SYSTEM and Administrators, and nobody else. The service's
  registry key was readable by `BUILTIN\Users`.
- The first `Start-Service` took 20 to 47 seconds across the runs, and step 5's
  health check answered as soon as it returned. Later starts took a second or two.
- The first account, made on that machine, needed no code. A message, an upload
  and the owner's copy worked.
- After `Stop-Process -Force` on `node.exe`, NSSM had the server answering again
  in 6 seconds, with its data.
- `Stop-Service` returned at once, and the database's `-wal` file, 770 KB while
  the server ran, was gone: Ctrl+C reached Node and it closed the database.
- Settings in `AppEnvironmentExtra` reached the server.
- A service made for `node.exe` itself failed with error 1053 after 120 seconds,
  that machine's setting, and Windows ended Node.
- `nssm remove` left the workspace's folder.

Not tried: the firewall rule from another machine, starting at boot, and NSSM's
log rotation. Step 2's download of the release's archive and the update's swap
came later, on 2026-12-31, and have not run on Windows.

## Voice and huddles

By default no third-party ICE server is contacted. LAN peers connect directly.
For people on different networks, provide your own STUN/TURN configuration through
`OWNBASE_ICE_SERVERS`. Compose reads it
from the environment or a `.env` file beside the compose file:

```dotenv
OWNBASE_ICE_SERVERS=[{"urls":"stun:turn.example.org:3478"},{"urls":"turn:turn.example.org:3478","username":"workspace","credential":"replace-with-a-strong-secret"}]
```

The authenticated `/api/rtc-config` endpoint supplies it to members. A TURN
password written there is visible to every member and lasts until you change it.
A relay of your own that shares a secret with the server avoids that (see
[Your own relay with coturn](#your-own-relay-with-coturn)), and so does
Cloudflare's.

For Cloudflare's relay, give the server the TURN key instead, and it asks
Cloudflare for a password that lasts a day whenever calls need one. Members only
ever receive that password; the API token stays with the server:

```dotenv
OWNBASE_CLOUDFLARE_TURN_KEY_ID=your-turn-key-id
OWNBASE_CLOUDFLARE_TURN_API_TOKEN=your-turn-key-api-token
```

Set both or neither. They are given to calls after `OWNBASE_ICE_SERVERS`.

### Your own relay with coturn

coturn is the TURN server most self-hosted calls use. Give it and the OwnBase
server the same secret, and the server signs each member a password from it as
they join a call. The password names the member and lasts a day, so nobody holds
one for good, and coturn counts its quotas per member. coturn checks a password
when a connection through it starts, so a call already running carries on past
the day. Someone who leaves the workspace can use their last password until it
runs out.

The relay can share a machine with the server or have one of its own. Either
way it needs a public address and these ports open: 3478 over UDP and TCP, and
49152 to 65535 over UDP for the calls it carries. On Ubuntu 24.04:

```sh
sudo apt-get install -y coturn
openssl rand -hex 32
```

The second line makes the secret. Replace `/etc/turnserver.conf` with this,
putting in the secret, the relay's name, and the machine's own address as
`ip -4 addr` shows it:

```ini
listening-port=3478
listening-ip=10.0.0.5
relay-ip=10.0.0.5
min-port=49152
max-port=65535
realm=turn.example.org
server-name=turn.example.org

use-auth-secret
static-auth-secret=the-secret-from-openssl
fingerprint
stale-nonce=600
no-cli
no-software-attribute

# Relayed connections each member may hold, and in all. In a call of 16, a
# member holds up to 15 for each address in OWNBASE_TURN_URLS, and more on a
# device with several networks.
user-quota=100
total-quota=2000

# Nobody may relay into this machine's networks, or any other private one: a
# relay that reaches them lets anyone with a password in.
no-multicast-peers
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.0.0.0-192.0.0.255
denied-peer-ip=192.0.2.0-192.0.2.255
denied-peer-ip=192.88.99.0-192.88.99.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=198.18.0.0-198.19.255.255
denied-peer-ip=198.51.100.0-198.51.100.255
denied-peer-ip=203.0.113.0-203.0.113.255
denied-peer-ip=240.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=64:ff9b::-64:ff9b::ffff:ffff
denied-peer-ip=::ffff:0.0.0.0-::ffff:255.255.255.255
denied-peer-ip=100::-100::ffff:ffff:ffff:ffff
denied-peer-ip=2001::-2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=2002::-2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
# Except the relay's own address, where two people who both need it meet.
allowed-peer-ip=10.0.0.5
```

When the machine's own address is a private one behind NAT, as on most cloud
servers, also tell coturn the public address that reaches it, public first:
`external-ip=<public address>/10.0.0.5`. When the machine has its public address
itself, use that in `listening-ip` and `relay-ip`, and leave out
`allowed-peer-ip`.

```sh
sudo systemctl restart coturn
sudo systemctl enable coturn
```

Then give OwnBase the relay's addresses, separated by commas, and the same
secret. For the systemd service they go in `/etc/ownbase/ownbase.env`; for
Compose, in a `.env` beside the compose file; for the Windows service, in NSSM's
`AppEnvironmentExtra`:

```dotenv
OWNBASE_TURN_URLS=turn:turn.example.org:3478?transport=udp,turn:turn.example.org:3478?transport=tcp
OWNBASE_TURN_SECRET=the-secret-from-openssl
```

Restart the server. It refuses to start with only one of the two, with a secret
shorter than 16 characters, or with Cloudflare's key set as well. Members then
get the relay after `OWNBASE_ICE_SERVERS`, and **Diagnostics** shows `relay`
routes for a call that went through it (see
[When a call will not connect](#when-a-call-will-not-connect)).

To try the relay on its own, make a password by hand and give the address,
username and password to the Trickle ICE page of the WebRTC samples
(`https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/`).
A `relay` line means coturn took the password:

```sh
user="$(( $(date +%s) + 3600 )):check"
echo "$user"
printf '%s' "$user" | openssl dgst -sha1 -hmac 'the-secret-from-openssl' -binary | base64
```

For networks that let only encrypted connections out, coturn can listen with TLS
too: add `tls-listening-port=5349`, and `cert=` and `pkey=` naming a certificate
for the relay's name that the `turnserver` user can read. Open TCP 5349, add
`turns:turn.example.org:5349?transport=tcp` to `OWNBASE_TURN_URLS`, and restart
coturn when the certificate is renewed.

**Tried** on 2026-10-28 on the same Ubuntu 24.04 machine as
[A Linux server with systemd](#a-linux-server-with-systemd), with coturn 4.6.1
from Ubuntu, the configuration above with the machine's address, which had no
NAT, and the two settings in `/etc/ownbase/ownbase.env`:

- In Chrome, two connections allowed only relayed routes, each with a password
  from `/api/rtc-config`, opened a data channel and passed a message. Both chose
  relay to relay, so the `allowed-peer-ip` exception works.
- A password signed with another secret, and a correctly signed one that had run
  out a minute earlier, got `401 Unauthorized` and no relay address.
- The username and password made by hand with the lines above got one.
- coturn's own test client, `turnutils_uclient`, was refused with
  `403 Forbidden IP` when it asked to relay to 127.0.0.1, to 172.17.0.1 (Docker's
  network on that machine) and to 169.254.169.254, the address cloud machines
  answer their metadata on.
- With the TLS lines added and a self-signed certificate, `turnutils_uclient`
  relayed between two allocations over port 5349 and lost nothing.

Not tried: `external-ip` behind NAT, and a browser over TLS, which would need a
certificate it trusts.

### When a call will not connect

Someone who can chat but stays on **Connecting…** in a huddle has a connection
that never came up. After 15 seconds the huddle bar says **Can't connect to …**,
tries again with the call settings read afresh (twice at most), and offers
**Why? See the call log**, which opens Diagnostics at that device's call log:
each step of the setup, the kinds of route each side found (`host` on its own
network, `srflx` its public address via STUN, `relay` through TURN) and why it
did not connect. Routes are named by kind only; no address or SDP is recorded.
The owner and admins also see **Calls on this server** in their own Diagnostics:
who joined and left, which setups the server passed on or dropped, and each
side's report of its connection, so the host can read both sides without asking
for anyone's screen. That log is kept in memory, the latest 500 lines, and only
for conversations the reader can see.

What the cause means:

- **No STUN or TURN server:** the device can reach only its own network. Leave
  and rejoin, or open the workspace to all again, so it reads current settings.
- **No public address here / only its own network's addresses from them:** a
  firewall or network on that side blocks reaching STUN; try another network.
- **Public addresses on both sides that do not meet:** one network is too strict
  for a direct connection (often mobile data or a corporate network). Calls
  between them need a TURN relay in `OWNBASE_ICE_SERVERS`.

Browser microphone/camera access requires HTTPS (localhost is an exception).
Use the Electron app for voice on plain HTTP LAN servers. Cameras are asked for
960 by 540 at 24 frames a second, and at most 1280 by 720 at 30. A shared screen
goes at up to 1080p and 15 frames a second unless the sharer chooses 720p or a
smoother rate. These defaults reduce processing and bandwidth but do not
guarantee a fixed RAM budget.

### How many people a call holds

A huddle is a mesh. Everyone sends their microphone and camera to everyone else
on a connection of its own, and each connection has an encoder of its own, so
every person who joins costs everyone else another encoder and another share of
their upload. Two limits keep that down, and each connection takes the stricter
of the two.

The first is the size of the call:

| People in the call | What the camera sends each of the others                            |
| ------------------ | ------------------------------------------------------------------- |
| 2                  | the picture as it comes, about 2 Mbit/s                             |
| 3                  | full size, up to 24 frames a second and 1.2 Mbit/s                  |
| 4                  | two thirds of its size, up to 20 frames a second, 800 kbit/s        |
| 5 or 6             | two thirds of its size, up to 15 frames a second, 600 or 480 kbit/s |
| 7 or more          | half its size, up to 15 frames a second, 400 kbit/s or less         |

The second is what each person sees. Each app tells the others how tall it draws
their camera and their share, rounded up to 180, 270, 360, 540, 720 or 1,080
lines, or 0 when it draws them nowhere. The call hidden behind the chat, a window
minimised or covered, and the row under a share put away all count as nowhere. A
camera drawn 180 lines tall or less is sent at that size, at up to 15 frames a
second and 200 kbit/s. At 270 lines it gets up to 350 kbit/s, and at 360 lines 20
frames a second and 600 kbit/s. A share is sent no taller than it is drawn.
Nothing goes to someone who draws neither, and the encoder for them stops. An app
from before this never says how it draws, and gets what the call's size allows.

Both change each connection in place, without setting the call up again, and the
call log says each change.

A muted microphone sends nothing at all. It used to send silence, encoded once
for every connection and decoded by everyone, so in a big call of mostly muted
people that silence was most of what each person spent on sound. Turning the
microphone on puts it back on every connection at once, again without setting
the call up again.

A call with more than eight cameras on, or more than sixteen people, tells
everyone in it once, in a notice that goes by itself, that it can stutter and
what helps: turning cameras off, or muting when not talking. Nothing stops
anyone joining.

The call view has nothing that moves forever and blurs nothing over a video.
Either one made the browser draw the whole call again, every video in it, many
times a second. In a call of seven, the pulsing "In huddle" dot and the blur
behind each tile's name cost each person a third of a core between them.

These are the measurements behind it, taken on 24 and 25 October 2026 with
`scripts/measure-calls.mts`:

- **Machine:** Windows 11 desktop, Intel Core i5-12400F (6 cores, 12 threads),
  16 GB, NVIDIA GeForce RTX 3060. Chromium 153, headless and drawing on the
  graphics card as a person's own browser does. VP8 encoded in software.
- **Setup:** one browser per person, all on that machine, in one huddle over
  loopback, each in a 1280 by 800 window showing the call with everyone the same
  size. The camera played a 960 by 540 clip made by the script, someone swaying
  in front of a wall and a bookshelf with a webcam's grain; Chromium's own fake
  camera is flat colour and needs a quarter of the bits. Each size settled for
  20 seconds, then ran for a minute.
- **CPU per person** is every process of that person's browser, as a share of
  one core. All of them ran on one machine, so once the machine was busy all the
  time they were fighting each other for it, and the call broke down there
  before it would on separate computers.

With everyone's camera on and everyone watching:

| People | CPU per person | Machine busy | Upload per person | Camera sent as | Round trip p95 | Audio concealed | Freezes |
| ------ | -------------- | ------------ | ----------------- | -------------- | -------------- | --------------- | ------- |
| 2      | 23%            | 11%          | 0.4 Mbit/s        | 270p, 15 fps   | 1 ms           | 0%              | 0       |
| 3      | 33%            | 22%          | 0.5 Mbit/s        | 180p, 15 fps   | 1 ms           | 0%              | 0       |
| 4      | 43%            | 25%          | 0.8 Mbit/s        | 180p, 15 fps   | 1 ms           | 0%              | 0       |
| 5      | 54%            | 31%          | 1.0 Mbit/s        | 180p, 15 fps   | 1 ms           | 0%              | 0       |
| 6      | 69%            | 46%          | 1.3 Mbit/s        | 180p, 15 fps   | 3 ms           | 0%              | 0       |
| 7      | 80%            | 52%          | 1.5 Mbit/s        | 180p, 15 fps   | 3 ms           | 0%              | 0       |
| 8      | 94%            | 74%          | 1.8 Mbit/s        | 180p, 15 fps   | 7 ms           | 0.1%            | 12      |
| 9      | 104%           | 93%          | 2.0 Mbit/s        | 180p, 15 fps   | 79 ms          | 0.8%            | 220     |

The tiles in that window are small, so the cameras went out small. Someone drawn
larger, pinned or with the call given the whole window, is sent larger, up to
what the call's size allows.

Ten browsers with every camera on needed more than the machine's 12 threads. It
was busy all the time and the call broke down there, with a round trip of 1.7
seconds. Each person's own share grew by 10 to 14 points of a core with each
person who joined, which puts ten at about 115% of a core each on separate
computers, a fifth of this desktop's six cores. Ten people did fit with fewer
cameras:

| Ten people  | CPU per person         | Machine busy | Upload per person             | Round trip p95 | Audio concealed | Freezes |
| ----------- | ---------------------- | ------------ | ----------------------------- | -------------- | --------------- | ------- |
| 4 on camera | 94% on camera, 52% off | 63%          | 2.3 Mbit/s on camera, 0.4 off | 4 ms           | 0%              | 0       |
| Voice only  | 28%                    | 30%          | 0.4 Mbit/s                    | 1 ms           | 0%              | 0       |

Bigger calls are mostly people listening. With two cameras on, two people
talking and everyone else muted:

| People | CPU per person | Machine busy | Upload per person, on average | Round trip p95 | Audio concealed |
| ------ | -------------- | ------------ | ----------------------------- | -------------- | --------------- |
| 12     | 31%            | 38%          | 0.5 Mbit/s                    | 2 ms           | 0%              |
| 16     | 37%            | 70%          | 0.5 Mbit/s                    | 5 ms           | 0%              |

While a muted microphone still sent silence, twelve such people cost 66% of a
core each with the machine 76% busy, and sixteen could not all get into the
call. Twenty were not measured. At sixteen the machine was already 70% busy,
more than the browsers' own share, because every browser's sound went through
its one audio engine, which on separate computers each would have to itself.

Before any of this, with the camera sized to the call alone, seven people with
every camera on cost 138% of a core each with the machine 96% busy, and eight
could not all get into the call.

Most of what is left is the mesh itself. Of each person's 80% in a call of seven,
the page took 50%, nearly all of it WebRTC encoding, decoding and sending, and
3% the page's own script. Drawing took 17%, the network 6%, and sound and the
camera 3% each. Voice alone was 20% of the whole. Capturing the camera only as
big as anyone was sent it saved another 3 points, too few to be worth a softer
preview of yourself.

Download is the same as upload, since everyone receives what everyone sends.
Over loopback the network adds no delay or loss, so round trip and jitter show
only what the load did to the call. A connection with less upload than the
table says holds the picture back further by itself.

Not measured: real networks with delay and loss, calls through a TURN relay,
slower laptops, the desktop app (the same Chromium engine), and screen sharing in
a call this size, which goes to each viewer no taller than they draw it and at
up to 1080p. To measure on your own computers, build the web client and run the
script. `--sizes`, `--seconds`, `--camera=off`, `--cameras` (how many turn
theirs on) and `--browser=shell` (Playwright's headless shell, which draws in
software) change what it measures:

```sh
pnpm --filter @ownbase/web build
pnpm --filter @ownbase/server exec tsx ../../scripts/measure-calls.mts --out=calls.json
```

### What the desktop app holds in memory

Measured on 12 November 2026 with `scripts/measure-memory.mts`, on the same
machine: the built desktop app, joined to a workspace with 600 messages and
eight large pictures in one channel, then in a huddle of four. The figure is
the private working set of all the app's processes together, which is what
Task Manager shows as Memory.

| Stage                                        | Memory  |
| -------------------------------------------- | ------- |
| Welcome screen                               | 118 MiB |
| Workspace, just opened                       | 158 MiB |
| Workspace, after reading back a long channel | 203 MiB |
| Huddle of four, sound only                   | 237 MiB |
| Huddle of four, every camera on              | 268 MiB |
| Huddle of four, cameras off again            | 254 MiB |
| After leaving                                | 228 MiB |

Before the four changes below, the same run read 232 MiB after reading back
the channel, 281 MiB with sound only, 337 MiB once the cameras were off again,
and 286 MiB after leaving. Each was found with that script:

- A camera or share that sends someone nothing is set to an eighth of its
  size as well as stopped. The browser keeps a video encoder for every other
  person for the rest of the call once a picture has gone to them, holding
  working pictures at whatever size the sender is set to: 12 MiB each at 640 by
  360 and 28 MiB each at 960 by 540, with the camera off.
- The conversation's messages are drawn again only for a change to them. A
  call starting or a dialog opening used to draw all of them again, and the
  second copy of each that this leaves cost 14 MiB for a full history.
- Pictures no longer on screen stay held up to 8 MiB, not 32. They are held
  in the app's main process, which is where the rest went.
- A message's toolbar is made only while the pointer is on the message or
  focus is in it. Its nine buttons and six icons were two thirds of every row,
  for all 300 of a long conversation: 22 MiB.

Most of what is left is not the conversation's. In a call with every camera
on, the app's main process, the graphics process and the sound, camera and
network services hold about 133 MiB between them before the page holds
anything, and the page holds 52 MiB with a workspace just opened.

To measure a build of your own, on Windows:

```sh
pnpm --filter @ownbase/web build
pnpm --filter @ownbase/desktop build
pnpm --filter @ownbase/server exec tsx ../../scripts/measure-memory.mts --out=memory.json
```

## Attachment storage

Attachments are unlimited unless you say otherwise, which on a small disk means
one enthusiastic upload can fill it. Cap the workspace with `--storage-limit-mb`,
or `OWNBASE_STORAGE_LIMIT_MB` for
Compose:

```sh
ownbase-server --data ./data --storage-limit-mb 20000
```

The cap covers every stored attachment plus uploads still arriving, so
simultaneous uploads cannot cross it between them. An upload that would not fit
is refused with `507` and leaves nothing behind; the author is told the workspace
is full and keeps their draft. Deleting a message frees its attachments back
once the cleanup worker runs.

The pictures in [link previews](#link-previews) are kept in `workspace.db`, so
they do not count towards the cap. A picture that would not fit under it is left
out all the same, and the preview keeps its words, unless the same picture is kept
already for another preview.

Members can see usage under Account settings, including how much is left and the
per-file maximum. `0` means unlimited, which is the default.

Whatever the cap, uploads never take the last of the disk. Attachments share it
with the database, and a full disk stops every write, messages included. So an
upload that would leave less than 1 GiB free, or 2% of a disk larger than 50 GiB,
is refused with the same `507`, while messages keep working. New link previews
come without their picture then too. Set the floor in MiB
with `--min-free-disk-mb` or `OWNBASE_MIN_FREE_DISK_MB`; `0` turns it off. The
desktop app keeps the default floor when it hosts a workspace. If the database
still finds the disk full, requests answer `507` with `disk_full` rather than a
bare `500`, and the server's log says so.

A request that fails for a reason the server did not expect answers `500` with
`{"error": "internal", "requestId": "…"}`. Search the server's log for that id:
the line `request failed` with the same `reqId` carries the error and the route.

The app uploads a file as soon as someone attaches it, and deletes it from the
server when they remove it again before sending. One left attached in an app
that was closed would otherwise hold its bytes forever. Uploads never attached
to a message are freed after 24 hours, tunable with `--abandoned-upload-hours`
or `OWNBASE_ABANDONED_UPLOAD_HOURS`. A backup made while such a file waits
includes it.

Files a scheduled message is still waiting to send are never swept, however old
they are. The window has to outlast the gap between choosing a file and sending it,
including a client that goes offline in between: an outbox entry that has been
waiting longer than the window uploads its attachments once more by itself, or
says they are gone when the app no longer holds them, rather than sending the
words alone.

Blobs left behind by a process killed mid-upload — bytes on disk that no
database row accounts for — are found and freed at startup.

Size the cap below the free space on the volume rather than at it: the database,
its write-ahead log, and any backups written locally share that disk. Lowering a
cap below what is already stored is allowed — nothing is deleted, and uploads are
refused until the workspace is back under the line.

Files of 8 MiB or more use the browser or desktop download manager, which streams
them to disk without first buffering a complete JavaScript blob. Large images
show a download card; smaller files keep their existing preview/download path.
Upgrade both the server and client to use this feature.

The client requests a single-use link valid for 60 seconds and tied to its signed-in
session. Access is checked again before streaming. The server omits file requests
from its request logs; configure reverse-proxy access logs to omit query strings
on `/api/files/` too, since `download` contains the temporary credential. Tickets
are stored only as hashes and are invalidated by sign-out or file deletion.

Transfer progress, cancellation and completion appear in the browser or device.
A failed or cancelled download can be started again from the file card. Downloads
do not support range resume, and retrying creates a new link and starts from the
beginning. Revocation prevents new transfers; a transfer already streaming is not
interrupted.

## Backups, restore, updates

Use the built-in commands rather than copying files by hand:

```sh
ownbase-server backup  --data ./data --out ./backups/2026-09-06
ownbase-server verify-backup --from ./backups/2026-09-06
ownbase-server restore --from ./backups/2026-09-06 --data ./data
ownbase-server check-files --data ./data
```

`backup` writes a consistent database snapshot (including anything still in the
write-ahead log), every attachment referenced by that snapshot, and a `manifest.json`
recording the schema version, checksums, and row counts from the copied database.
`--out` must be a new or empty directory outside the workspace data directory.
Stop the server first for a backup that is certain to be complete.
An attachment whose file is already missing, or not the size the database says,
is left out and listed as lost in the manifest instead of failing the backup; see
[Attachments missing from the workspace folder](#attachments-missing-from-the-workspace-folder).
The copy is captured and verified in an owned staging folder beside the destination,
then published into `--out`. Failed staging is removed; a later capture reconciles
interrupted operation records without deleting unrecognized folders or active captures.

`verify-backup` checks checksums, safe attachment paths, the actual database schema,
row counts, foreign keys and attachment inventory without changing a workspace.
An omitted attachment is rejected even if all listed checksums match, unless the
manifest lists it as lost at the size the database has for it. Every attachment
that was copied is still checked against its checksum.
It then lists what starting the backup would reach outside itself: the addresses
its apps are sent events, commands and button clicks at, messages waiting to be
posted, app events not yet delivered, and how many sign-ins it would accept.
Sign-ins ended after the backup was taken are valid again in a restore, so after
restoring a real workspace, ask people to look at their signed-in devices and
end any they had already ended.
Settings given on the command line or in the environment are not in a backup:
`--public-url`, `--retention-days`, `--storage-limit-mb`, `--allow-private-hooks`,
`--refuse-private-addresses`, `--trust-proxy`, `--trusted-proxies`, `OWNBASE_ICE_SERVERS` and the call relay's settings, the mail
account and sender (`OWNBASE_SMTP_URL` and `OWNBASE_MAIL_FROM`, or `--smtp-url`
and `--mail-from`), the Enterprise license (`--license`, `OWNBASE_LICENSE_FILE`
or `OWNBASE_LICENSE`), and any proxy or certificate in front of the server.
Note them where you keep the backup. Settings made in the app are in the
database, so a backup holds them, secrets included: the AI settings with the
model's key, and the GIF provider's key. Keep backups as safe as the server.

`restore` verifies the backup, stages and re-verifies it beside the target, and only then swaps
it in; the previous data directory is renamed to `data.superseded-<timestamp>`
rather than deleted. Stop the server before restoring: a restore, like `recover`,
is refused while a server has the data directory open, and a server started
while a restore is running is refused until it has finished. A backup from a newer
server than the one restoring it is refused instead of half-applied.

Only one server can have a data directory open at a time. A second one started
on the same directory, through any path or link to it, is refused before it
opens anything and says which process has it. The lock is the operating
system's, held on `workspace.lock` inside the directory, so it goes when that
process exits or crashes, and there is nothing to clear by hand afterwards.
`workspace.owner.json` beside it only describes the holder. Keep the data
directory on a local disk: file locking on a network share is not dependable,
for this lock or for SQLite itself.

A restore has to let go of that lock to move the old directory aside and the
restored one in. So that nothing starts in between, a second lock is held
beside the directory, on `data.lock` for a directory named `data`: by a restore
from start to finish, and for a moment by anything else that takes the
directory. The file is removed when the lock is let go. If one is left behind
after a crash, it is empty and the next start removes it.

To check that a backup really holds what you need, restore it into a new
directory and start that copy with `--isolated`:

```sh
ownbase-server restore --from ./backups/2026-09-06 --data ./restore-check
ownbase-server --data ./restore-check --isolated --port 8600
```

The copy holds the original's apps, their signing secrets and its queue of
scheduled messages. Started normally, it would post messages that were due a
second time and call the same apps as the same workspace. An isolated start posts
no scheduled message, delivers no app event, answers slash commands and buttons
with "this is an isolated copy of the workspace, which does not contact apps", and
does not announce itself on the local network. It listens on this machine only
unless `--host` says otherwise. Sign in, read, search and open attachments as
usual. What it holds back stays queued, so delete the copy when you are done
rather than starting it normally, or the queue goes out from there.

### Attachments missing from the workspace folder

An attachment row whose file is gone from `files/`, or is shorter or longer than
the database says, can come from a disk fault, a partial copy or someone tidying
the folder by hand. Such a file never downloads: members get "not found". In
earlier versions one such file failed every backup, scheduled, desktop and the
owner's copy alike, so the workspace had none.

Now a backup copies everything else, verifies it as usual, and lists each such
file under `lost` in `manifest.json`: its id, file name, message, channel, the
size the database has and the size found (`null` when missing). The `backup`
command prints how many and where the first few were posted; scheduled backups
and the owner's copy log the same as a warning. A restore puts the rest back,
and those attachments stay unavailable as they were; `restore` and
`verify-backup` say how many the backup lists. Pruning keeps the newest older
backup that still has a lost file and still opens, past `--backup-keep`, until a
newer backup has it again, since it may be the only copy left.

Older OwnBase versions refuse to restore or verify a backup that lists lost
attachments: they call it incomplete. Restore such a backup with this version or
later, also when moving the workspace to another machine.

`check-files` lists every such attachment, with where it was posted and who sent
it, and ends with 1 when it finds any. It only reads, so it can run beside the
server:

```text
$ ownbase-server check-files --data ./data

  2 of 1,204 attachments are missing or the wrong size:

  01JF3Q...  "plan.pdf"  missing
    in #general, message 01JF3Q..., sent by @sam
```

To fix one, copy the file back into `files/` under its id from an older backup
(`files/<id>` in it), or ask its sender to post it again. Nothing marks an
attachment as lost in the app yet: it shows as usual and its download fails.

### Backups on a schedule

The server can take backups by itself:

```sh
ownbase-server --data ./data --backup-dir ./backups --backup-every-hours 24 --backup-keep 7
```

Each one goes into a dated folder in `--backup-dir`, such as
`backup-2026-10-25T03-00-00Z`, and is the same as one `backup` writes: verified
before it is kept, checked with `verify-backup`, put back with `restore --from`.
Once a new one is verified, the oldest past `--backup-keep` are removed. Only
folders named that way are counted or removed, so anything else in the directory
is left alone. `--backup-dir` must be outside `--data`. The defaults are every 24
hours and keeping 7. The same settings can be given as `OWNBASE_BACKUP_DIR`,
`OWNBASE_BACKUP_EVERY_HOURS` and `OWNBASE_BACKUP_KEEP`.

The next backup is due that long after the newest one already in the directory,
so restarting the server does not take another, and a server that was stopped
past the time takes one a minute after it starts. A backup that fails is tried
again within the hour, and the status says how many have failed since the last
one that worked. While a backup copies attachments the server removes none, so a
file deleted during the copy is still there for it and the backup is complete
without stopping the server. The removals wait in their queue and go when the
copy ends.

Attachment files are named by id and never change, so each backup hard-links
the ones the newest earlier backup in the folder already holds, at the same
size and checksum, instead of copying them again. Only the database and new
attachments take new room: with 50 MB of attachments, seven backups took 355 MB
before and 55 MB now. Each linked file is checked against the earlier backup's
checksum, and one that differs is copied afresh from the workspace. Removing
an older backup, by pruning or by hand, leaves the newer ones whole, since a
linked file stays until its last name goes. Linked copies are one file on the
disk, so a fault in that disk reaches every backup that shares it: keep a copy
somewhere else too ([Backups somewhere else](#backups-somewhere-else)). Where
the backup folder cannot hold hard links, such as a FAT drive or some network
shares, every file is copied as before. A file in an earlier backup is linked
only if it really is inside that backup's folder, never through a symlink or
junction that leads elsewhere, such as into the workspace. Encrypted backups are
each one sealed file, so they copy everything. `backup --out` links too when its folder is named
as the schedule names them, beside earlier ones.

Before each scheduled backup the server checks the free space where backups go:
the database, the attachments it will copy rather than link (all of them where
the folder cannot hold hard links, which it tries first), and 64 MB to spare,
twice that for an encrypted backup, which is captured plain beside its sealed
file. If there is not that much, the backup is skipped and logged as "scheduled
backup skipped: not enough free space", and tried again as a failed one is, an
hour later, then less often. Older backups are removed only after a new one is
verified, so the disk holds one more backup than `--backup-keep` for a moment.

The copy and its checks run in a separate process, so chat does not wait on
them. Stopping the server stops a backup that is running; the half-made copy is
removed by the next one. An `--isolated` copy takes no backups, since it would
otherwise write into the original's directory and remove the original's older
backups.

### Backups somewhere else

Backups on the same disk as the workspace go with it if that disk or machine is
lost. `--backup-offsite` also sends each scheduled backup, as one `.zip`, to an
S3-compatible bucket: Cloudflare R2, Amazon S3, Backblaze B2, MinIO and the like.

```sh
export OWNBASE_BACKUP_OFFSITE_ACCESS_KEY_ID=...
export OWNBASE_BACKUP_OFFSITE_SECRET_ACCESS_KEY=...
ownbase-server --data ./data --backup-dir ./backups \
  --backup-offsite https://<account-id>.r2.cloudflarestorage.com/ownbase-backups/acme
```

The address is the bucket's S3 endpoint, then the bucket, then an optional folder
in it (`acme` above). The keys are read only from the environment, so they never
show in a process list, and the region from `OWNBASE_BACKUP_OFFSITE_REGION`
(`auto` unless set, which is what R2 wants). The address can also be given as
`OWNBASE_BACKUP_OFFSITE_URL`. Each copy is named after its backup, such as
`acme/backup-2026-11-04T03-00-00Z.zip`. Once one is sent, the oldest past
`--backup-offsite-keep` (default: the same as `--backup-keep`) are removed from
the bucket. As in `--backup-dir`, nothing named any other way is touched.

A backup up to 32 MB goes in one request; a larger one goes in 32 MB parts,
which never holds more than one part in memory. Every request is signed and its
body's SHA-256 is checked by the bucket. A send that fails leaves the backup on
disk as it is; the server log says why, the status counts the failures, and the
same backup is sent again within the hour. A newer backup takes its place.

To restore, download the zip and give it to `restore --from`, as with a copy the
owner downloaded. For R2:

```sh
cf r2 buckets objects get acme/backup-2026-11-04T03-00-00Z.zip --bucket-name ownbase-backups > backup.zip
ownbase-server restore --from backup.zip --data ./data
```

**Cloudflare R2.** Create a bucket (Standard storage, not Infrequent Access, which
charges for every read), and an R2 API token with **Object Read & Write** on that
bucket only. The token's Access Key ID and Secret Access Key are the two keys
above, and the endpoint is shown on the bucket's settings page. R2's free tier is
10 GB-month of storage, a million writes and ten million reads a month, and
downloads cost nothing. A daily backup uses about five requests, plus one per
32 MB above that, so with seven kept the storage is the only part that grows: seven
times the size of a backup. A lifecycle rule that aborts unfinished multipart
uploads after a day keeps a send cut short from being stored. R2 has no spending
cap, so set a usage alert under **Notifications → Usage Based Billing** as well.

### Encrypted backups

A backup holds every message and file, and the secrets the workspace keeps as
plain values: two-step sign-in secrets, app signing secrets and push keys. Give
the server a backup passphrase and every backup taken from then on is one
encrypted file that nobody can read without it, wherever it ends up:

```sh
export OWNBASE_BACKUP_PASSPHRASE='several unrelated words you will not forget'
ownbase-server --data ./data --backup-dir ./backups --backup-offsite https://...
```

Or put the passphrase alone in a file that only the server's account can read
and pass `--backup-passphrase-file /etc/ownbase/backup-passphrase` (or
`OWNBASE_BACKUP_PASSPHRASE_FILE`). A last line break in the file is ignored;
everything else, spaces included, is the passphrase. It is never taken as a
command-line value, which anyone on the machine can see in a process list. It
must be at least 12 characters. The server refuses to start, and the commands
refuse to run, when the passphrase is empty, too short, given both ways, or the
file cannot be read. The server never logs it.

**If you lose the passphrase, you lose those backups.** Nobody can open them
without it, OwnBase included, and there is no way round that. Keep it somewhere
apart from the server, such as a password manager, and somewhere a second person
can reach it.

With a passphrase set:

- Scheduled backups are files named like the folders were, ending in
  `.encrypted`, such as `backup-2026-11-14T03-00-00Z.encrypted`. Each is
  captured and verified as usual, encrypted, then read back in full and checked
  before it is kept. `--backup-keep` counts plain folders and encrypted files
  together, so the plain backups from before a passphrase was set are pruned in
  their turn.
- The copy sent with `--backup-offsite` is that same file, as
  `acme/backup-2026-11-14T03-00-00Z.encrypted`. The bucket never holds
  anything readable. `--backup-offsite-keep` counts `.zip` and `.encrypted`
  copies together.
- `backup --out ./backups/2026-11-14` writes `./backups/2026-11-14.encrypted`, a
  file rather than a folder. The name must not exist yet.
- `restore` and `verify-backup` read encrypted and plain backups both. An
  encrypted one needs the same passphrase, set the same way. They say so when
  none is given, say when the passphrase is wrong, and say when the file is
  damaged or cut short, all before anything is restored. The file is decrypted
  into a folder beside itself while they work, every part checked first, and
  that folder is removed afterwards, so that disk needs room for the workspace
  twice.

To check a backup by hand, and to restore one taken offsite:

```sh
export OWNBASE_BACKUP_PASSPHRASE='...'
cf r2 buckets objects get acme/backup-2026-11-14T03-00-00Z.encrypted --bucket-name ownbase-backups > backup.encrypted
ownbase-server verify-backup --from backup.encrypted
ownbase-server restore --from backup.encrypted --data ./restore-check
ownbase-server --data ./restore-check --isolated --port 8600
```

Changing the passphrase applies to backups taken afterwards; older ones still
need the passphrase they were taken with, so keep it until they have been pruned.
Unsetting it goes back to plain backups.

Not covered: the copy the owner downloads from Workspace settings stays a plain
zip, since the owner may not hold the host's passphrase and can read everything
in it already; the desktop app's backups; and the copy of the database the
server takes before an upgrade, which stays inside the data directory beside
the live database it copies. The live database itself is not encrypted: a key
kept beside it would protect nothing.

The file starts with the words `OwnBase encrypted backup`, then the scrypt salt
and cost the key was derived with, then the backup's zip encrypted with
AES-256-GCM in 64 KiB parts (the STREAM construction, as age uses). Each part is
bound to its position and to whether it is the last, so a part changed, moved,
dropped or cut off fails the check.

### A copy for the owner to download

The workspace's owner can download the whole workspace from **Workspace settings →
General → Download a copy**, without access to the server. **Make a copy** takes a
fresh backup, the same as `backup` makes, and **Download** saves it as one `.zip`
named after the workspace and the day. Admins and members are not offered it. The
copy stays on the server for an hour after it is ready, longer if a download is
still running, and is removed after that, when a new one is made, and when the
server stops.

The zip holds the backup's own files, dated when it was taken, so it goes back the
same way:

```sh
ownbase-server verify-backup --from "./My Workspace 2026-10-25.zip"
ownbase-server restore --from "./My Workspace 2026-10-25.zip" --data ./data
```

Both unpack the zip into a folder beside it while they work and remove that folder
afterwards, so that disk needs room for the workspace once more. A copy over 4 GB,
or with more than 65,535 files, uses ZIP64, which Windows Explorer, macOS and
`unzip` all read.

The copy is made where scheduled backups go, in a `.copies` folder, or in the
system's temporary folder when there are none; `copiesDir` changes it for an
embedded server. That disk needs room for the whole workspace; the server checks
before it starts and says how much it needs. No attachment is removed while the
copy is made. The download link is good once, for a minute, and only for the
owner signed in on the device that asked for it. Making and downloading a copy
both go in the administrative record.

The copy holds every message, file and account, the secrets apps use, and the
sign-ins in use when it was made. Keep it as safe as the server. It is not
encrypted, even when a backup passphrase is set.

Store backups away from the host, encrypted (see "Encrypted backups"). For Docker, see
[Updating and backing up with Docker](#updating-and-backing-up-with-docker).

Before upgrading, take a backup. Rebuild and restart with Compose; SQLite migrations
run automatically. To roll back a schema change, restore the matching backup and
previous application version together — the server refuses to open a database
newer than it understands, so an application rollback alone will not start.

The server also copies the database itself before any upgrade that changes the
schema, so there is something to roll back to even when nobody remembered. The copy
goes in `pre-upgrade/` inside the data directory, is named for the schema versions
it sits between, and the startup output says where it went. The three most recent
are kept, counting the one just taken, which is never removed. "Most recent" means
from the latest schema first, and only then by the time in the name, so a clock set
wrong cannot push out the copy an upgrade has just made. Only copies that open at
the schema their name records, as this workspace, count towards the three; a copy
that does not is left where it is for you to look at. If the copy cannot be written — most often a full disk — the server
refuses to upgrade and changes nothing. The copy is the database only: attachments
are not duplicated, since no migration touches them. To roll back with it, stop the
server, put the copy in place of `workspace.db`, delete `event-log-id` beside it if
there is one, so that apps load the older history afresh, and start the previous release.
Everything written since the upgrade is lost with it — messages, accounts, settings.
Attachments uploaded since then stay on disk with nothing pointing at them; a release
that reconciles orphaned attachments frees them on start, and an older one leaves
them for you to remove. `--skip-upgrade-backup` turns the copy off,
for someone who has just taken a backup and has no room for a second one.
Deleting a container preserves the named volume; `docker compose down -v` deletes
it, so avoid that command for real data.

There are no separate Redis, Postgres, or message broker services to maintain.
Monitor disk usage for uploads and history, resource use, health, and backups.

Schema v13 keeps a persistent queue for deleted attachments. Message and file
metadata are removed atomically; physical file removal follows the commit.
Temporary filesystem failures remain queued for retry every 15 seconds and on
restart. Cleanup handles at most 100 queued files per pass; shutdown awaits the
active pass before closing the database. A locked file can remain on disk until
cleanup succeeds, but the download API no longer serves it after deletion commits.

Schema v58 rebuilds the search index from every message, so that a word inside
Chinese, Japanese, Korean or Thai text can be found. It runs once, on the first
start after the upgrade, before anyone can sign in: about 0.4 seconds for 100,000
messages and 5 seconds for a million on a desktop PC. From v58 the index is kept
up to date by a function the server adds to its own database connection, so the
`sqlite3` shell can read messages but cannot change their words or add new ones.

### Hearing about a new release

A server the Release workflow built (the Docker image, or the server archive
run with systemd or as a Windows service) looks once a day for a newer release,
a minute after it starts and every 24 hours after that, and tells the owner and
admins under the conversation's header: "OwnBase 0.2.0-alpha.190 is out. This
server runs 0.2.0-alpha.186.", with a link to that release's notes on GitHub.
Members never see it. **Not now** puts it away for two weeks on that device,
however many releases come out meanwhile. The notice appears the next time the
app connects after the server heard; it downloads and installs nothing, and
updating stays yours to do (for Docker, see
[Updating and backing up with Docker](#updating-and-backing-up-with-docker)).

It reads `https://dl.ownbase.site/latest.json`, the file the desktop app and
the website read. The request is a plain `GET` of that file and carries nothing
about the workspace, its people or this server's version, so the one thing it
tells Cloudflare, which serves the file, is the address the server reaches the
internet from. When the file cannot be read, as on a server with no way out,
the log says so in one line and the server tries again the next day; it says
it again only after a look that worked.

It is on by default because a server that never hears of a release never hears
of a security fix. Turn it off with `--no-release-check`, or
`OWNBASE_RELEASE_CHECK=off` in the environment (the compose file has the line,
commented out). A server built from source never looks, and the workspaces the
desktop app hosts leave it to the app, which updates itself.

### Updating the desktop app

The Windows app and the Linux AppImage from a release update themselves from
`dl.ownbase.site`, the Release workflow's copy of each release on Cloudflare R2,
not from GitHub. Each reads `https://dl.ownbase.site/latest.json`, which the
workflow writes only
after every file of a release is there, and takes the release it names when
that is newer. It looks when it starts and every four hours after, downloads in
the background, and installs when you restart or quit, never during a call. It
checks the download against the SHA-512 in that release's `latest.yml`, or
`latest-linux.yml` for the AppImage, which replaces its own file. When the
release's `latest.json` is signed, that SHA-512 must also match the signed one
(see [Signed updates](#signed-updates)). When
`dl.ownbase.site` cannot be reached there is no update that time; the app tries
again a few hours later. Builds released before 15 November 2026 still look on
GitHub, so they take one last update from there (or install from ownbase.site),
and update from R2 after that. The Mac app, signed ad hoc, and the `.deb`, which
belongs to the system's package tools, only say a new release is out, from the
same `latest.json`, and link to the download. A release can go out before its Mac
build, and the Mac app says nothing of it until there is one. With **Update
automatically** off, under Account settings → Updates, the app looks only when
you ask it to. Builds made anywhere but the Release workflow never look.
`updates.log` in the app's data folder (`%APPDATA%\OwnBase` on Windows,
`~/.config/OwnBase` on Linux, or `$XDG_CONFIG_HOME/OwnBase` where that is set,
and `~/Library/Application Support/OwnBase` on a Mac) says which version updated
to which, and why one could not.

### Signed updates

This part is for maintainers. Without a signature, anyone who can write to the
R2 bucket can ship code to every Windows and AppImage install, since the
SHA-512 the app checks sits in the same bucket as the installer. So the
Release workflow signs `latest.json`, and the app refuses an update whose
signature does not check:

- `latest.json` lists each file's size and SHA-512. The `feed` job signs its
  bytes with an Ed25519 key into `latest.json.sig`, and `publish` uploads both
  last. The app checks the signature with the public keys in
  `apps/desktop/src/main/updateKey.ts`. It then compares the SHA-512 in
  `latest.yml` (or `latest-linux.yml`) with the signed one before it downloads
  anything. If either check fails, it refuses the update and writes why in
  `updates.log`. It never falls back to an unsigned feed.
- Make the keys with `node scripts/make-update-key.mjs <path outside the
  repository>`. It writes the private key there, never over an existing file
  and never inside the repository. It prints the lines to paste into
  `updateKey.ts`, and the `gh` commands that create the `release` environment
  (main branch only) and store the private key in it as the secret
  `UPDATE_SIGNING_KEY`. Run it again with `--backup` for a second key, and keep
  that private key offline. If the main key is lost or leaks, the backup key
  becomes the secret. Installs already trust it, so they keep updating.
- The `feed` job refuses to sign when the secret is not the private half of a
  key in `updateKey.ts`, since every install would then refuse the update.
  Without the secret it signs nothing and says so in a notice.
- This comes in two stages. In stage 1 (now), the app checks a signature
  only when one exists. A release from before signing has none, so it still
  updates. While `updateKey.ts` holds the placeholder `NO_KEY_YET`, the app
  checks nothing, exactly as before. In stage 2, a later release refuses a
  missing signature too (`verifyLatest` in
  `apps/desktop/src/main/updateFeed.ts`). Installs older than stage 1 still
  trust R2 alone until they update once, so say so in those release notes.
- The Mac app and the `.deb` only link to the website, whose download is not
  checked by the app. The release's `SHA256SUMS` and
  `gh attestation verify <file> --repo Blazeiscoding/OwnBase` check those.

## Moving in from Slack

`import-slack` makes a new workspace from the export Slack makes. In Slack, a
workspace owner or admin opens **Workspace settings → Import and export data →
Export**. Every plan exports public channels; private channels and direct messages
come only in the exports Slack's Business+ and Enterprise plans can apply for. The
import brings over whatever the export holds.

```sh
ownbase-server import-slack --from "./Acme Slack export Jan 1 2024 - Nov 13 2026.zip" \
  --data ./data --owner alice --name "Acme"
```

`--data` must be a new or empty folder; a workspace is never imported into one that
already has history. `--owner` is a Slack username, as the export's `users.json` has
it. That person becomes the owner and is given a temporary password, printed once at
the end, which leads straight to choosing their own. Everyone else comes in
deactivated, with no password anyone knows; the owner brings each back from
**People**, which gives them a temporary password to pass on. Admins in Slack are
admins here. Slack's guests come in as members, since a guest here is someone
without an account. Then start the server on the folder as usual:

```sh
ownbase-server --data ./data
```

What comes over: people, with their names and time zones; public and private
channels with their topics, descriptions, members and archived state; direct and
group messages; and every message with its time, author, edits, thread, reactions
and pins. Mentions of people and channels point at them here, and emoji names such
as `:smiley:` become the emoji, as Slack showed them. Exports from 2015 and 2016,
which write a few fields differently, import the same way. A message's id is made
from the time Slack gave it, so history pages back in the order it happened, and
search finds imported words. History comes in read: nobody opens the workspace to
thousands of unread messages.

What does not: join and leave notices and notices of topic or name changes, which
this app does not post; and text past 12,000 characters, which is cut there. Posts by bots and integrations stay, each under a
bot account named after the bot. Someone who wrote in a channel but is not in
`users.json`, as happens with people from another organisation in a shared channel,
comes in deactivated under the name their messages give. The summary at the end
counts everything left out, with the reason.

Files need a choice. Slack's export holds links to files, not the files. By default
each message keeps a file's name as a line of text. With `--fetch-files` the import
fetches each one through its link (Slack puts a token on it) and keeps it as an
upload, up to 100 MB each. A link stops working once the file, its channel or the
Slack workspace is deleted, so fetch before closing Slack down.

When Slack refuses a file for now, or the connection drops, the import says so,
waits and asks again, up to six times for one file. It waits as long as Slack asks,
two minutes at most, or else 4, 8, 16, 32 and 64 seconds. After a file that never
came, the next ones get one try each until one arrives. All this adds at most half
an hour to an import, and five seconds for each file it brings. A file Slack will
not give keeps its name in the message, and the summary lists it with where it was
shared and why.

Slack's export has no pictures for a workspace's custom emoji, only their names.
Reactions and words that use one keep its `:name:`, and the import lists the
names. Add emoji under those names and the messages show them.

Slack's export holds no user groups. A message that mentions one keeps its words,
such as @design, as text, and notifies nobody. Make the group again under
**Groups** in the workspace menu for new messages.

The import reads a zip of up to 64 GB and 2 million files, up to 256 MB in one JSON
file. About seven minutes per million messages on a recent desktop, more with
`--fetch-files`. If anything fails, everything it made is removed and the error
names the file and field it could not read.

## Taking your data out

`export` writes a workspace in Slack's export format: `users.json`,
`channels.json`, and a folder of one JSON file per day for each channel. Tools that
read Slack's exports read it, and `import-slack` reads it back, custom emoji
and their pictures included (`emoji.json` names each one under `emoji/`), which is how to move
a workspace's history into a new one without its accounts, apps and settings. For a
full copy of a workspace to restore, use `backup` or **Download a copy**.

```sh
ownbase-server export --data ./data --to ./acme-export.zip
ownbase-server export --data ./data --to ./acme-everything.zip --everything
```

Without `--everything` it holds public channels only. `--everything` adds private
channels (`groups.json`), direct messages (`dms.json`) and group messages
(`mpims.json`); it is only on the command line, since whoever can run commands on
the server can read the database anyway. Unlike Slack's export, the zip holds the
files themselves, under `files/`, and each message names its own in `export_path`.

It holds what a profile shows, and never a password, sign-in, token or app secret.
Deleted messages are left out. Polls keep their question, and a forward with no
words of its own is left out. The export can run while the server is running: it
reads one consistent moment of the workspace. It needs disk beside the zip for the
day files while it writes, and room for the zip.

## Deletion and retention

### What deleting a message does

Deleting a message removes it from every channel, thread, search result, pinned
list and saved list immediately, and releases its attachments. Specifically:

- **The message itself** is kept as an empty tombstone rather than a row that is
  gone. The row holds no text, no attachment and nothing anyone wrote; what it
  still holds is an id, an author and a timestamp, which is what lets a reply
  posted under it keep resolving.
- **Replies** are deleted with the message that started their thread — every
  reply, whoever wrote it, exactly as if each had been deleted on its own: words
  blanked, attachments released, and their copies in the event log redacted. The
  thread drops out of the followed list and asking for it returns
  `thread_not_found`. Deleting the message you opened a conversation with
  therefore deletes everyone else's answers to it, which is worth knowing before
  deleting the top of a long thread. Deleting a single reply leaves the rest of
  the thread alone.
- **Attachments** are removed from the database with the message and their bytes
  are deleted from disk by a queue that retries until it succeeds. A file locked
  by the operating system can survive on disk for a few minutes; the download
  API stops serving it the moment the deletion commits.
- **Pins, saves and reactions** pointing at it are deleted outright.
- **The search index** loses the text as part of the same write. SQLite marks the
  freed index pages reusable rather than overwriting them, so the words can
  remain in unallocated space inside `workspace.db` until something else writes
  over them. `VACUUM` on a stopped server rewrites the file without them.
- **The event log** loses the text and the attachment names too. The events
  themselves stay — a missing sequence number would look to a catching-up client
  exactly like a log it had fallen off the end of, and send it back for a whole
  new snapshot — but what they replay is a message with nothing in it, followed
  immediately by the deletion.
- **Editing** a message does the same to every earlier version of it. Taking
  back a sentence by editing it away is the usual way people do it, and leaving
  the first draft in the log would make the correction cosmetic.
- **App events still waiting to be delivered**, or that gave up, lose the words
  too, on edit, deletion and retention alike; the events stay so each app still
  receives them in order. An event already delivered belongs to that app and
  cannot be recalled, and one on its way out at that moment may still arrive as
  it was. See [Integration API contract](INTEGRATIONS.md#events).
- **The request log** never held the text: the server logs methods, paths and
  status codes, not bodies. Of a query it keeps only paging values such as
  `limit`, `cursor` and ids, so the words of a search are not logged either.
  Health checks and metrics scrapes are logged only when they fail.
- **Backups** taken before the deletion still contain the original text, in full.
  Nothing this server does reaches into a backup you have already made. If a
  deletion has to be permanent, the backups from before it have to go too.

A message under an Enterprise legal hold cannot be deleted, and an edit of one keeps
the words it replaced; see [Compliance](#compliance-legal-hold-export-and-sending-the-record).

There is no account deletion. An account can be deactivated, which ends its
sessions and stops it signing in, and what it wrote stays where it is.

### Keeping less history

```sh
ownbase-server --data ./data --retention-days 365
```

Off by default: a workspace that quietly started discarding history would be
worse than one that grows. Also settable with `OWNBASE_RETENTION_DAYS`. The
server prints the window on every start, because a setting that deletes things
is one to be reminded of.

An hourly sweep removes conversation older than the window outright — rows,
attachments, pins, saves, reactions, and the text in the event log — rather than
hiding it. A thread ages out as one thing: a root is taken only once its newest
reply is past the window too, so nobody is left with replies hanging under
nothing. Each pass removes at most 5,000 messages, counting replies, taking the
oldest threads first; a single thread larger than that goes whole, on its own.
The hourly sweep runs passes back to back, giving other requests the server
between them, until nothing is left or it has run for 30 seconds, and the rest
follow on the next hour. A sweep that fails is logged as an error and tried
again on the next hour; it does not stop the server.

Nothing is announced to connected clients. These messages are old enough that no
screen is showing them, and announcing a year of deletions would put the events
into the very log this is meant to keep small. A client scrolled that far back
keeps what it already has until it next asks the server, which will not have it.

Messages under an Enterprise legal hold, and every thread one is in, are skipped
whatever their age.

This is not reversible. Getting discarded conversation back means restoring a
backup taken before the sweep ran. Decide the window before turning it on, take
a backup, and remember that lowering it later discards everything the new window
excludes on the next hour.

The event log is pruned separately and always: only the most recent 20,000
events are kept, which is what a client resyncs against. Falling behind that is
not a loss of history — the client takes a fresh snapshot instead.

## Integration delivery

Outgoing event subscriptions use a durable queue in `workspace.db`. Each matching
delivery commits with its workspace event, then runs outside the user's request.
Failures retry eight times with increasing delays, in event order for each
subscription and in parallel across different subscriptions. Pending work resumes
when the server restarts. A successful receiver may see the same event again if the
server exits after its HTTP response but before recording completion, so receivers
must deduplicate by the stable `event_id`.

Stopping the server cuts off any delivery, slash command or button call still
waiting on an app, rather than waiting out its timeout. A delivery cut off that way
is not counted as one of the endpoint's attempts, since the endpoint neither answered
nor refused; it goes out again after the restart. Requests already being handled are
finished before the database closes, so a shutdown never leaves one half-applied.

One endpoint may hold at most 500 waiting events. Delivery is ordered, so a receiver
that stops answering holds up everything behind it; without a ceiling its queue would
grow for as long as the workspace stays busy. Past the ceiling events are counted as
dropped rather than queued, and the count is shown beside the subscription. Once a
delivery has used up its attempts, the rest of that endpoint's queue is given up on
with it, so a dead receiver is not kept under load for days and an administrator
repairing it does not face a backlog that drains one event every few hours. Retrying
restores the whole queue in order. The dropped count clears once the endpoint is
delivering again, or when an administrator retries.

Apps and integrations shows pending and terminally failed deliveries. An admin can
retry failed work after repairing the endpoint. Terminal records are retained for
seven days; deleting the subscription or app deletes its queue immediately. A
deactivated bot receives no new events and its prior pending deliveries pause.
Removing a bot from a channel discards queued events for that channel, so restoring
membership does not disclose events from the revoked interval.

### Replacing a leaked credential

Apps and integrations offers a replacement for each of an app's three kinds of
secret, without deleting the app or losing its commands, subscriptions and
webhooks:

- **New bot token** replaces every token the app has. The old one stops working
  with that request, with no overlap, since a token is replaced because it has
  leaked. This is also how to get a token for an app whose original was never
  copied: the server stores tokens only as hashes and cannot show one again.
- **Replace** beside the signing secret takes effect on the next request the server signs,
  including event deliveries already waiting in the queue, which are signed when
  they are sent. The app rejects requests until it has the new secret.
- **New URL** on a webhook keeps its channel and replaces the secret in its URL.
  Anything posting to the old URL gets a 404.

Each replacement is logged with the app or webhook and the administrator who made
it, never the credential itself.

## Link previews

When a message links to web pages, the server reads the first three of them and
adds a preview under the message: the site's name, the page's title and
description, and its picture. The server fetches the page and the picture itself,
so no reader's device contacts the site because someone else posted its link. The
picture is kept in `workspace.db`, once however many messages show it, and a
preview's picture is served only to people who can read its message. It goes when
the last preview showing it does. When an upload of the picture's size would be
refused, because the [storage cap](#attachment-storage) is reached or the disk is
nearly full, the preview is kept without its picture. It stays that way after there is
room again.

Every fetch goes through the same guard as app requests, with one difference:
`--allow-private-hooks` does not apply. Anyone can post a link, so the server never
reads a private, loopback or link-local address for a preview, whether the link
names it, a name resolves to it, or a redirect leads to it. A page is read for at
most five seconds and 512 KB, a picture for five seconds and 1 MB, and at most
three redirects are followed, each checked again. Only HTML pages get a preview,
and only PNG, JPEG, WebP or GIF pictures whose own first bytes say so are kept;
the server never decodes one. A busy server previews at most 200 messages at a
time and skips the rest. One sender has at most 5 of those places, and senders
take turns, so one person's links to slow pages cannot hold up everyone else's.

The server therefore makes outbound HTTP and HTTPS requests to addresses its
members choose. On a server whose firewall blocks outbound web traffic, previews
simply never appear. Its owner and administrators can turn them off in
**Workspace settings → General**. Turning them off adds no preview to new
messages and records who did it in the administrative record; previews already
shown stay until their sender removes them. A sender removes a preview from the
message itself, and an edit that keeps the link does not bring it back. Apps are
not told when a preview is added or removed, since the message's words did not
change. An isolated copy of a workspace fetches no previews.

## Refusing private addresses

The addresses an owner or admin sets up for themselves may be private: the AI
model, which is often Ollama on the same machine, and the single sign-on
provider, which may be `http://localhost` for a test or on the local network.
That is right when the machine is theirs. When you run workspaces for other
people, it is not: anyone who owns one of them could make your server call
services on its own machine or network.

Start each such server with `--refuse-private-addresses`. The AI model,
transcription server and OpenID Connect provider are then called through the
same guard as app webhooks: a private, loopback or link-local address is refused
whether the setting names it or a name resolves to it, and redirects are not
followed. The settings then say that the address is on a private network,
without saying what is there. OwnBase's own hosting turns it on for every
workspace. It changes nothing about app webhooks, which `--allow-private-hooks`
governs.

## Notifications while the browser is closed

Someone using OwnBase in a browser can turn on **Account settings →
Notifications → Notify me when OwnBase is closed**. Their browser then gets a
notification for any message that would have notified them in the app, and for
reminders that come due, with every tab closed. It works on desktop browsers and
Android. On an iPhone or iPad it works only after **Share → Add to Home Screen**,
opened from the home screen. The desktop app notifies on its own and does not
use this.

What it needs:

- **HTTPS.** A browser runs the service worker that receives pushes only on an
  `https://` address or on `localhost`. A workspace opened at
  `http://192.168.x.x` cannot use it, and the switch says so. A workspace hosted
  from the desktop app works too when its public address is HTTPS, such as a
  Cloudflare Tunnel's.
- **Outbound HTTPS to the browsers' push services.** The server sends each push
  to the service the person's browser chose, such as
  `fcm.googleapis.com` (Chrome, Edge on Android), `updates.push.services.mozilla.com`
  (Firefox), `wns2-*.notify.windows.com` (Edge on Windows) or
  `web.push.apple.com` (Safari). A firewall that blocks them stops pushes and
  nothing else.

What the server sends: a payload encrypted for that one browser (RFC 8291), so
the push service passes it on without being able to read it, signed with a key
pair the server makes on first use and keeps with the workspace's settings
(RFC 8292). The payload holds the notification's title and words, the ids of
the conversation and message a click opens, and where that message stands in
its conversation and thread, so that a page of the app opened later can close
the notification once the message has been read. A device set to show nothing about
messages under **What notifications show** gets only "New message". Each push
also names a contact for the push services, `https://ownbase.site` unless
`--push-contact` (or `OWNBASE_PUSH_CONTACT`) gives a `mailto:` or `https:`
address of your own.

A browser shows one notification per conversation, a thread being one of its
own: a newer push replaces the last. Read on another device, a conversation's
pushes close the next time a page of the workspace opens in that browser. They
cannot close sooner: a push must show a notification, and Safari stops sending
to a site whose pushes show none, so the server sends no push only to close
one.

Who is pushed to: the same rule the app notifies by (mentions, direct messages,
each conversation's level, muted conversations and threads, Do Not Disturb),
and only people with no connection open, since an open app notifies by itself.
A subscription belongs to one sign-in, so signing out, ending that session from
**Devices**, changing the password or deactivating the account removes it. A
browser that unsubscribed is forgotten when its push service answers `404` or
`410`.

Limits: one message pushes to at most 250 people; one person gets at most one
push per conversation every 5 seconds; at most 2,000 pushes wait to go, and past
that the oldest are dropped; 16 go at once, each with 10 seconds to answer. A
push service that answers `429` or `5xx` is tried three more times, waiting 2,
8 and 32 seconds (or longer when it says so), and then given up. A push service
must be an `https` address that is not private or loopback: one that is not is
refused when the browser subscribes, and never sent to. `--allow-private-hooks`
does not change this, since anyone signed in, a guest included, picks their own
push address. A subscription kept by an earlier version that no longer passes is
forgotten when a push would go, and the browser subscribes again the next time it
opens the workspace. The metrics count pushes sent, failed and
dropped (see [Metrics for Prometheus](#metrics-for-prometheus)). An isolated copy
of a workspace pushes to nobody.

## Behind a reverse proxy

Set `--public-url` to the address people actually use. It is what an app is told
to send its replies to, and having it configured means nothing has to be inferred
from a request. Invite and message links are built on it too, so a link copied by
someone looking at the workspace through `localhost` still works for everyone
else. Add `--trust-proxy` only when a proxy in front of this server
writes the `X-Forwarded-*` headers and nothing can reach the server directly:
anyone can send those headers, and without a proxy to vouch for them a forged one
would decide where an app's reply and its token went. With neither set, the server
uses the address the connection arrived on, which no header can change.

With Caddy on the same machine, start the server on loopback with both flags:

```sh
ownbase-server --data /var/lib/ownbase/data --host 127.0.0.1 \
  --public-url https://chat.example.org --trust-proxy
```

```caddyfile
chat.example.org {
    header Strict-Transport-Security max-age=31536000
    reverse_proxy 127.0.0.1:8543
}
```

The `header` line tells each browser that has opened the workspace to use only
HTTPS for `chat.example.org` for the next year, so a hostile network cannot show
it a plain `http` page that asks for a password. It covers every port of that
name. If anything else on the name uses plain `http`, such as
`http://chat.example.org:8123`, leave the line out, or that will stop opening in
those browsers. The server never sends this header itself, because it cannot
know what else shares its name. To go back to plain `http`, first change the
value to `max-age=0` and keep HTTPS running for a while: each browser forgets
the rule the next time it opens the workspace, and one that never does keeps it
for up to a year after its last visit.

Caddy fetches the certificate, forwards WebSocket upgrades on its own and writes
`X-Forwarded-For`, which `--trust-proxy` then lets the server read, so the
[request limits](#request-limits) count each person's own address instead of the
proxy's. `--trust-proxy` believes that header only from a connection that
arrives on loopback.

The browser client is sent already compressed. The build writes a Brotli and a
gzip copy of each script and stylesheet, and the server sends the one the browser
accepts, with `Vary: Accept-Encoding`. Files under `/assets/` are named by their
content, so they are cached for a year (`immutable`); the page itself is
`no-cache`, so a new version is picked up on the next visit. A proxy needs no
compression of its own for these: let `Accept-Encoding` through and keep `Vary`.

Each request gets 330 seconds to arrive in full, 60 of them for its headers, and
a connection that sends and receives nothing for 120 seconds is closed. That is
longer than any client waits (an upload gives up after 300), so only a caller
sending too slowly on purpose is cut off, with `408`. WebSockets are exempt from
both. If the proxy has an overall limit of its own on reading a request body,
keep it above 300 seconds, or large uploads over slow links fail there first.

The address must be a full `http://` or `https://` URL. A path is fine, for a
server published under one (`https://example.com/chat`), though clients reach a
server at its root, so links are then built on the address each person uses
instead. A username or password, a query or a `#fragment` is refused at startup,
since whatever is in the address is repeated in every URL handed to an app.

The server checks its settings before it starts and stops with a one-line reason
naming the flag: a port outside 0–65535, a malformed `--public-url`, a fraction
of a day for `--retention-days`, an unknown flag, a port already in use or one
this account may not bind, or a `--host` address the machine does not have.

While a workspace has no owner yet, creating the first account from the machine
running the server does not need the claim code. That applies to a command line
request or to the page this server itself served, not to any page that merely has
your browser post to localhost — those carry an `Origin` naming somewhere else and
are asked for the code like anyone else.

### A proxy on another address, such as in Docker

In Docker the proxy's requests reach the container from Docker's own network,
not loopback: from the network's gateway (such as `172.18.0.1`) for a proxy on
the host, or from the proxy's own container. Name the proxy with
`--trusted-proxies`, or `OWNBASE_TRUSTED_PROXIES`, in place of `--trust-proxy`:

```sh
ownbase-server --public-url https://chat.example.org --trusted-proxies 172.18.0.0/16
```

It takes addresses and CIDR ranges split by commas, IPv4 or IPv6, such as
`172.18.0.3,fd00:1::/64`, and two names: `loopback` and `private`
(`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7` and loopback). An
IPv4 range may also be written as IPv6 by adding 96 to its prefix
(`::ffff:10.0.0.0/104`). Loopback is believed only when the list names it. A
list the server cannot read stops it at startup, naming the entry, and so does
one that would believe everyone (`0.0.0.0/0`, `::/0`) or every IPv4 address
(an IPv6 range shorter than `/96` that holds `::ffff:0:0`, such as
`::ffff:10.0.0.0/8`). It does everything `--trust-proxy` does, with two
differences: the caller is the rightmost entry of `X-Forwarded-For` that is not
itself one of these addresses, so a proxy in front of another proxy works too,
and `X-Forwarded-Host` and `X-Forwarded-Proto` count only on a connection from
one of them.

Every address in the list can name any caller address it likes, and so choose
its own allowance of sign-in attempts and sockets. List only your proxies: the
proxy container's own address, or the Docker network's subnet when nothing but
the proxy and this server runs on it. `docker network inspect` shows both, and
the gateway a proxy on the host connects from:

```sh
docker network ls        # the compose file's network is <project>_default
docker network inspect ownbase_default \
  --format '{{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{end}}'
docker inspect ownbase-proxy-1 \
  --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}'
```

A container's address can change when it is recreated, unless the compose file
gives it a fixed `ipv4_address`; the subnet stays. For a proxy on the host,
list the gateway, and keep the `ports` line on `127.0.0.1`: Docker's port
forwarder can relay every connection to a published port from that same
gateway address, so with the port open to other machines anyone could name
their own address.

`private` is still accepted, but believes everyone with a private address. With
a proxy that adds to `X-Forwarded-For` rather than replacing it, as nginx's
`$proxy_add_x_forwarded_for` does, any LAN user, or anyone Docker's port
forwarder relays from the gateway, connects from a private address, is believed
as a proxy, and can put any address they like at the end of the header. Use it
only where nothing but your proxies can reach the server from a private
address.

Have the proxy add the address it was reached from to `X-Forwarded-For` (Caddy
and nginx both do) and overwrite `X-Forwarded-Host` and `X-Forwarded-Proto`
with its own values rather than pass on what the caller sent, such as nginx's
`proxy_set_header X-Forwarded-Host $host;` and
`proxy_set_header X-Forwarded-Proto $scheme;`. The server reads the first value
of each, which a caller could otherwise have written. With `--public-url` set,
as above, neither header is used for the addresses handed to apps.

Without either setting, the limits keyed on an address, such as sign-in
attempts and opening a socket, are shared by every caller behind the proxy. One
person guessing at an account's password then also holds up its owner's own
sign-ins on a device that has not signed in before, since the server cannot
tell the two apart.

## Request limits

One caller is held to a fair share of sign-in attempts, messages, uploads,
sockets and typing notices. Editing a message counts as sending one. Where there is an account to key on, the limit is
keyed on the account rather than the address: an office reaches this server from
a single NAT address, and everyone in it must not be sharing one person's
allowance. Only the two limits that have no account yet — sign-in attempts and
opening a socket — are keyed on the address, and both are deliberately loose.
One address may open 300 sockets at once, then five a second, so everyone behind
an office's address can reconnect together after a restart; a socket over that
is refused with `429` and a `Retry-After`.
An IPv6 address is keyed on its /64, because one machine can use any address
in its /64: everyone behind one IPv6 prefix, such as a household or an office,
shares an allowance, as everyone behind one IPv4 NAT address already does. An
IPv4 address written as IPv6 (`::ffff:203.0.113.7`) counts as the IPv4 address.

Behind a reverse proxy on the same machine, every request arrives from
`127.0.0.1`. With `--trust-proxy`, the address is instead the last entry of
`X-Forwarded-For`, the one the proxy wrote itself; Caddy and nginx both write it
with their usual settings. Entries before it, which the caller may have sent, do
not count, and neither does `CF-Connecting-IP`, which Caddy passes on as the
caller sent it. `X-Forwarded-For` from any peer other than this machine is
ignored, though `X-Forwarded-Host` and `X-Forwarded-Proto` are believed from any
peer, which is why nothing but the proxy may reach the server. With
`--trusted-proxies`, the same holds for the proxies it names: the address is the
rightmost entry that is not one of them, and forwarded headers from any other
peer, all three, are ignored.

Sign-in is rationed per handle as well, twice over. One network gets five tries
at a handle, then one a minute. All networks together get twenty, then five a
minute, which is the fastest anyone can keep guessing at one account. A network
here is an IPv4 address or an IPv6 /48. Someone guessing from one network cannot
keep the account's owner from signing in on another. The right password clears
both counts, so signing in often is never held up, but a network that has used up
its tries is refused even with the right password. Trying to register a handle
counts only against the network asking.

Someone guessing from several networks at once can still use up the twenty, and
new password sign-ins to that account then wait, except from a device that has
signed in to it before. Each password sign-in gives the device an id, signed by
the server for that account, which the device keeps and sends with its next
sign-in to the same handle. With it, the device gets five tries of its own, then
one a minute, in place of the handle's, so a stolen id guesses no faster than one
network. Devices already signed in keep working, and single sign-on is not
affected. Giving the
password again while signed in, to confirm a change or set a new password, has a
limit of its own for each session (five tries, then five a minute), which nobody
outside can spend.

A refused request answers `429` with a `Retry-After` telling the client when to
come back. The limit that refused it charges nothing, so a client that retries
too eagerly does not push its own recovery out.

Checking or storing a password takes 64 MiB and a fraction of a second at the
default cost, so the server does two at a time. Others wait in a line of up to
16 for at most five seconds, then get `429 auth_busy`. One address has one
running and one waiting at most, and anything more from it is refused at once,
so a single source cannot keep everyone else from signing in. A registration
that would be refused anyway (a taken handle, a wrong claim code, or a missing or
used-up invite on an invite-only workspace) is refused before the password is
hashed. People already signed in are not affected by any of this.

Incoming webhooks have no account behind them, so each webhook has an allowance
of its own (a burst of 30, then one a second) rather than spending a person's or
starving the same app's other webhooks. Requests to `/hooks/…` are also counted
per address before the token is looked up, loosely, so guessing tokens costs the
same as using one. The workspace's icon can be read without an account, so it is
counted per address, loosely (a burst of 120, then four a second), since each
client fetches it once and keeps it. Slash commands, buttons and form submissions that call out to
an app spend an allowance of the account that caused them (a burst of 20, then one
a second), and at most four such calls per account and sixteen per app may be
waiting for an answer at once. A call past either cap is refused with `429`
straight away rather than queued behind a slow app, and nothing is sent to the
app for a refused call.

Mail, where the server sends it (see [Email](#email)), is rationed twice: per
email address, whoever asks (a burst of three, then one each five minutes), so
nobody can fill someone's inbox, and per account or, for **Forgot your
password?**, per network address (a burst of ten, then two a minute).

Scheduled messages are bounded too: one account may have 200 waiting and the
workspace 10,000, and past either the request is refused with `409` rather than
queued. Messages that come due are sent ten at a time, with other requests served
in between, and one held back (an archived channel, a lost membership, a
deactivated author) is looked at again a minute later, or at the next check once
the channel reopens, the membership returns or the account is reactivated.

The allowances are held in memory, so a restart grants one fresh burst. Buckets
are dropped once they refill, which keeps the bookkeeping proportional to who is
active rather than to everyone who has ever connected.

`--no-rate-limits`, or `OWNBASE_RATE_LIMITS=off`, turns all of this off. That is reasonable on a network where
everyone is already trusted and unreasonable anywhere reachable from outside it.
Bulk imports and seeding scripts are the usual reason to want it; prefer running
those against a server started with the flag rather than raising the limits for
everybody.

## Password hashing

Passwords are hashed with scrypt at N=2^16, r=8, p=2, one of the settings the
OWASP password storage cheat sheet lists as its minimum. Each sign-in, password
change or new account takes about a quarter of a second of one core and 64 MiB
of memory while it runs. At most two run at once; a third is refused with
"The workspace is handling other sign-ins" and the person tries again a moment
later. On a 512 MB machine, leave 128 MiB on top of what the workspace
otherwise uses for those two.

The stored hash names the settings that made it, so they can be changed without
anyone resetting a password. Set `OWNBASE_PASSWORD_COST` (for example
`ln=17,r=8,p=1`, where N is 2^ln) and restart: new passwords use it, and each
existing one is hashed again the next time its owner signs in. The server
refuses to start with settings that need more than 256 MiB. Hashes made before
November 2026 carry no settings; they were made at Node's defaults, still work,
and move to the current settings the same way.

## Changing a workspace address and keeping local work

Updated clients store drafts, queued sends, scheduling recovery and recent
searches by workspace ID and account ID. Renaming the workspace or restoring its
backup preserves that ID. Before changing its address, open the old address once
with the updated client so it can associate that address with the workspace.
Legacy data can then migrate from any previously approved address, including
scheduling recovery for conversations you have not reopened. Existing stable
data takes precedence over an additional address's legacy copy.

When another address claims an identity this device already knows, the client
shows the previous and new addresses. Approve it only when you recognize the
move: continuing restores local work and may automatically send queued messages.
The ID itself is public and does not prove that a different server is trustworthy.

This works within the same desktop app profile or browser app origin. A browser
served from a new origin cannot read the old origin's localStorage. These local
items are not uploaded as drafts, included in server backups, or encrypted by
this feature. Older servers continue to use URL/account keys.

If local storage cannot be read or saved, keep the client open and use its Retry
action after resolving the problem. Unreadable browser values and malformed
desktop settings are preserved instead of being treated as empty. Repairing the
desktop settings file can be retried without restarting the app.

## Desktop saved sign-ins

OwnBase encrypts the desktop app's saved sign-ins using Electron's
[OS-backed safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage).
Windows uses the current OS account's protection; macOS uses Keychain and Linux
needs a Secret Service such as GNOME Keyring or KWallet. Without one, or when it
does not answer, Linux would use a key anyone can look up, and OwnBase refuses
that: a sign-in works but is not saved, the app says so, and the next start asks
you to sign in again. On
macOS, consistent application signing is needed for reliable Keychain behavior
across updates. The alpha's Mac app is signed ad hoc, and each build's signature
differs, so after an update macOS may ask for your password before OwnBase can
read its saved sign-ins; choose Always Allow. Declining only means signing in
again, as described below.

An old plaintext sign-in list is migrated on its next successful read or settings
write. The original remains intact if encryption or replacement fails; it is
still plaintext until migration succeeds. New credentials are never saved with
a plaintext fallback. A failed save leaves the current session usable and shows
Retry saving. Unlock the system key store and retry before closing if you want
the new sign-in remembered. OwnBase asks the store for its key once each time it
runs, so if that does not help, restart OwnBase and sign in again.

Earlier versions used an older part of safeStorage, which on KDE keeps its key
in another KWallet entry. OwnBase reads those sign-ins, and a saved call relay's
secret, as it starts and saves them again the new way. If saving again fails, it
leaves them as they were and tries at the next start.

If saved sign-ins cannot be unlocked, the app offers Retry or a confirmed Forget
saved sign-ins action. Forgetting removes only the saved sign-ins, so you can
authenticate again while keeping drafts, queued messages and hosted workspaces.
Copying desktop settings to another OS account/machine may require signing in
again; the protected credentials depend on the original OS key store. Older
desktop builds do not understand this protected saved-sign-in format.

Drafts and other local settings remain unencrypted. This does not encrypt browser
localStorage, server data or older backups, and it does not protect credentials
from a compromised running app or another process with the same OS-account
access. Native runtime verification currently covers Windows; macOS/Linux
behavior still needs platform testing.

## The administrative record

The workspace keeps a record of the administrative changes made in it, readable by
administrators under **People → Show recent changes**:

- changing someone's role, deactivating or reactivating them, and resetting their
  password;
- handing the workspace to a new owner;
- recovering an account with `ownbase-server recover`, recorded as done by the host
  rather than by anyone signed in;
- creating and deleting apps, replacing their bot token or signing secret,
  looking at their signing secret, and changing where their buttons and forms go;
- adding, replacing and removing webhooks, slash commands and event subscriptions,
  and retrying failed deliveries;
- creating and revoking invite codes, and granting or removing a member's
  permission to create them;
- renaming the workspace and changing who may join it, from **Workspace
  settings**, or by the desktop app that hosts it, recorded as done by the host.
- the owner making and downloading a copy of the workspace.
- making, changing and deleting user groups: their handle, name and who is in them.
- timing someone out and ending a time out early, and resolving a reported message.
- changing a channel's slowmode.
- adding and removing custom emoji, and changing who may add them.
- changing the workspace's permissions, icon, welcome message, link previews and GIF
  settings.
- with an Enterprise license, turning single sign-on (OpenID Connect or SAML) or SCIM
  provisioning on or off, changing their settings, and making a new SCIM token, as well
  as the [compliance](#compliance-legal-hold-export-and-sending-the-record) changes.

Each entry says who made the change, to what, and when, and is written in the same
transaction as the change, so neither exists without the other. A change that
changes nothing — setting a role someone already has — is not recorded.

The record never holds a credential: no token, signing secret, password or invite
code, and no URL given to an app, since those often carry a secret of their own.
Only the host an app is called at is kept, and an invite is identified by a short
fingerprint of its code. Nobody's messages are in it.

The record is kept in `workspace.db`, so it is in every backup, and it is not
shortened by `--retention-days`. Anyone who can read that file can read it, and can
change it: it is an account of what happened through the workspace, not tamper-proof
evidence against someone with access to the server itself.

## Shared channels

Two OwnBase servers can share a channel. Each server keeps its own copy of the
channel, its own members and its own rules, and sends the other what its own
people do there: messages, thread replies, edits, deletions, reactions, files,
and who joins and leaves. People from the other workspace appear in the
channel under their workspace's name. They never sign in to your server, and
they are only in that channel. How owners and admins share a channel is in
[Shared channels](ADMIN.md#shared-channels).

What each server needs:

- **A public address the other can reach.** Start the server with
  `--public-url`, or open the desktop app's workspace to the internet in
  Manage hosting. Without one, both sharing and joining are refused with a
  sentence saying why. The address must be `https`. Plain `http` works only on
  a server started with `--allow-private-hooks`, for two servers on one LAN.
- **Requests to `/api/federation/v1/` let through.** The other server calls
  these. A reverse proxy that forwards `/api/` already forwards them.
- **Outbound HTTPS to the other server.** Calls out go through the same guard
  as apps: no redirects, private addresses refused unless
  `--allow-private-hooks` is set.

How it works:

1. An owner or admin of server A makes a share code for a channel. The code
   holds A's address and a one-time token. It works once, for seven days. A
   keeps only a hash of the token.
2. An owner or admin of server B pastes it. B makes a 256-bit secret and sends
   it, with B's own address, to A over HTTPS.
3. Before sharing anything, A calls B back at the address B gave and asks it to
   prove it holds the secret. A server that only knows the code cannot point A
   at somebody else's address.
4. From then on every call between the two is signed with HMAC-SHA256 over the
   time, the method, the path and the body, and refused more than five minutes
   from the receiver's clock.

Each server queues the changes its own people make in the same database
transaction as the change, numbered in order, and sends them in batches of up
to 100. The receiver applies them in that order and says how far it got. If
the other server is down, changes wait and are tried again after 5 seconds,
doubling to every 10 minutes. **Workspace settings → Shared channels** shows
how many changes are waiting and the last error, and the
[status](#reading-the-workspace-status) and the metrics count them. Files and
profile pictures are copied with signed requests, each within the receiving
server's own file size limit and storage limit. A file that does not fit is left
out, and the message says so.

What is not carried:

- messages sent before sharing started;
- calls and polls, which are turned off in a shared channel;
- pins, link previews (each server finds its own), app buttons (only the
  message's words go), and the channel's name, topic, managers, slowmode and
  posting rules, which each side sets for itself;
- GIFs that play through your own server; their title is sent instead.

Each side's moderation covers its own copy. An admin who deletes a message from
the other workspace removes it from their own copy only. Retention applies to
each copy on its own server.

Stopping, from either side, ends the sharing on both. If the other server
cannot be reached at that moment, it learns at its next delivery. Both keep the
messages they have, and the channel goes on as an ordinary one.

The link's secret is stored in `workspace.db`, like app tokens, so backups carry
it. Anyone who can read a backup could sign requests for that link until it is
stopped.

## Email

The server sends no email unless you give it an SMTP account. With one, people
can add an email address in **Account settings → Security**, get a link to set a
new password from **Forgot your password?** on the sign-in screen, and be sent
an invite from **Invite people**. Without one, none of that shows anywhere, and
an admin resets a forgotten password from People as before.

It needs three settings. The account goes in the environment, so its password
stays out of the process list:

```sh
OWNBASE_SMTP_URL='smtps://chat%40example.com:the-app-password@smtp.example.com:465'
OWNBASE_MAIL_FROM='Team chat <chat@example.com>'
ownbase-server --public-url https://chat.example.com
```

- `OWNBASE_SMTP_URL` (or `--smtp-url`): `smtps://` for a server that starts with
  TLS, usually port 465, or `smtp://` for one that upgrades to it, usually port 587. Write `@` in the username or password as `%40`, and `/` as `%2F`.
- `OWNBASE_MAIL_FROM` (or `--mail-from`): the sender. Most providers accept only
  an address on a domain you have verified with them.
- `--public-url`: where the links in each mail lead. The server will not start
  sending without it, since a link built on whatever address a request named
  could lead somewhere else with someone's token in it.

The start-up lines say `Email: from … through smtps://user:REDACTED@host:465`.

With Fastmail, for example: make an app password under **Settings → Privacy &
Security → App passwords**, then use
`smtps://you%40fastmail.com:<app password>@smtp.fastmail.com:465` and an address
of your account as the sender. Gmail works the same way with an app password and
`smtp.gmail.com:465`. A sending service such as Postmark, Resend or Amazon SES
gives you an SMTP username and password for the same URL shape.

How it behaves:

- **An address counts once it is confirmed.** Adding or changing one asks for
  the account's password, then mails a link that works once, for 24 hours. One
  confirmed address belongs to one account, in any letter case. Asking for an
  address another account has is answered as usual, and that mailbox is told
  instead, so the answer does not say who has an account.
- **A link to set a new password** goes only to a confirmed address. It works
  once, for 30 minutes, and stops working if the password is changed another way
  first. Setting the new password signs the account out everywhere. Two-step
  sign-in is still asked for afterwards, so a mailbox alone does not get past it.
  While single sign-on is required, only the owner is sent one.
- **Asking for a link answers the same, as soon,** for an address no account
  uses. The mail goes after the answer, so the time taken does not say either.
- **Mail is rationed**: three to one address, then one each five minutes,
  whoever asks; ten requests from one account or network address, then two a
  minute. A refusal is the same for an address nobody uses.
- **An invite by email** is a new invite for that address alone: it works once,
  for 7 days, whatever the link on screen allows. It shows in the dialog's list
  of codes, where revoking it stops the mailed link. Whoever sends it is told if
  the mail server did not take it, and then no invite is kept. The account made
  with it gets that address, already confirmed, unless another account here has
  it; it is used up even in a workspace anyone may join.
- **Mail about what someone missed** is for people who turn on **Email me
  about what I miss** under Notifications, once their address is confirmed.
  A direct message, a mention or one of their keywords that arrives while they
  have OwnBase open nowhere starts a 15-minute wait. Whatever is still unread
  when it ends goes in one mail that says how many messages and where, never
  what they say, and the next mail waits at least an hour. The same rules as
  any notification apply: muted conversations, Do Not Disturb and notification
  hours hold it back. The waits are kept in memory, so a restart forgets them.
- **The mail** is plain text with a small HTML copy: the workspace's name, what
  to do, the link and who to ask if it was not you. No pictures, nothing loaded
  from elsewhere, no tracking. Tokens sit after `#` in the link, so they reach
  neither the server's log nor another site.

## AI

A workspace can summarise conversations, translate messages and take notes in
calls with a model you choose. It is off until an owner or admin turns it on in
**Workspace settings → AI**, as [AI](ADMIN.md#ai) in the admin guide describes.
Apart from `--refuse-private-addresses` (below), there is no command-line flag or
environment variable for it.

Its settings, kept in the workspace's database:

- **Address**: a server that answers as OpenAI's chat completions API does, up
  to and including `/v1`. The server posts to `<address>/chat/completions`.
  Ollama, llama.cpp's server, vLLM and LM Studio all work, as does OpenAI.
- **Model**: the name that server gives the model.
- **Key**: sent as `Authorization: Bearer <key>` when set. It is never sent to
  any app or browser, and the settings show only whether one is saved.
- **Summaries** and **Translation**: which of the two people may use.
- **Transcription address** and **Transcription model**, for call notes: a
  server that answers as OpenAI's `/audio/transcriptions` does, such as
  OpenAI's own, faster-whisper or Speaches. Empty, call notes are off. The key
  goes to it only when it is on the same host as the chat model.

**It can stay on your own machine.** Unlike app webhooks and link previews, the
model's address may be a private one, so a model on the same machine, such as
`http://localhost:11434/v1` for Ollama, or on the local network, works with no
other setting. With a transcription server of your own as well, nothing the
features send leaves your network. A small model on a
laptop can be slow, so the server waits up to 90 seconds for an answer, and the
settings' **Test** a minute for a model that is still loading.

A server started with `--refuse-private-addresses` refuses private, loopback and
link-local model addresses, as [it does](#refusing-private-addresses) for
single sign-on.

**What is sent, and when.** Nothing goes to the model until someone asks, and
only what that person can read at that moment:

- **A summary** sends, oldest first, each message's author's display name, its
  words, and the names of files shared with it, never their contents. Mentions
  are sent as names and links as their words and address. It also sends the
  channel's name, or "a direct message", and the reader's language. A thread
  sends its replies and the message they answer. **Summarise unread** sends the
  messages others wrote since the reader last read the conversation, and
  **Summarise recent** those of the last day, at most the newest 100. Either
  sends at most 300 messages and 24,000 characters, the newest kept. Deleted
  messages, and messages by people the reader blocked, are never sent.
- **A translation** sends the one message's words, as stored, and the language
  asked for. It is offered only on someone else's message.
- **Call notes** send audio, and only of people who chose **Include me** in that
  call. Each such person's app records their own microphone, nothing while
  they are muted, and sends it in pieces of up to 30 seconds while they are in
  the call; the server passes each
  piece to the transcription server and drops it. The words are kept in memory
  until the notes stop, never on disk. Then the transcript, with each speaker's
  display name and time, and the conversation's name go to the chat model for a
  summary, and the summary is posted in the conversation by the workspace's
  account, with the transcript as `call-notes.txt`. Someone who chose **Leave
  out my voice**, or never chose, is named in the post only as having joined.
- **Test** sends one fixed request, "Say hello to the team."

Summaries and translations are shown only to whoever asked and are not kept.
Requests are not logged with their words: a failure logs only the model's
host and what went wrong. Each person may make 20 requests, then two a minute.
An `--isolated` copy of a workspace sends nothing to a model.

**Consent for call notes.** Anyone in a call can start notes, and a banner
tells everyone in it that notes are being taken and names the host their voice
would go to. Nobody's voice is sent until they choose **Include me**, and it
stops when they leave the call or choose **Leave out my voice**. If people in
your workspace must agree to being recorded or transcribed where you are, tell
them before you set a transcription address, since OwnBase asks each person in
the call but cannot know what your law requires.

## Invites

When the workspace takes people with an invite only (`--invite-only` on a new
workspace, or **People with an invite** in Workspace settings), everyone after
the owner needs an invite code to create an account. Owners and administrators can make codes from **Invite people**. A
member needs an administrator to select **Let them invite people** on them in
**People** first; **Stop them inviting people** removes that permission. Apps
cannot create invite codes. A code lasts seven days unless whoever makes it
chooses otherwise: 1 hour, 1 day, 7 days, 30 days or Never, and a limit on how
many people it lets in. The same dialog lists codes: every code for an administrator, and
only their own for a member, since a code is what lets a stranger in. Each shows
how many times it has been used and whether it still works.

**Revoke** stops a code letting anyone else in, for one that has been shared
further than meant. Its creator or an administrator can revoke it; a member who
tries someone else's is told there is no such code, so trying codes cannot
confirm which exist. A revoked code stays in the list, marked as revoked.

A code also stops working while its creator is deactivated or cannot invite.
Restoring access and permission makes their unexpired, unused codes work again;
revoke a code if it should stay dead. Members can still list and revoke their
own codes after losing permission to create more. Codes are left out of the
request log.

Schema v25 starts all members without an explicit invitation grant, including
existing members during an upgrade. Their previously issued codes pause until
an administrator allows them to invite. Owner/admin codes continue to work.
Demoting an administrator removes the permission their role supplied; any
explicit member grant they held before promotion remains until removed.

Otherwise anyone who can reach the server can create an account, and a code is
not asked for.

## Who may join

A workspace has one rule for who may join it: `invite_only` (people with an
invite), `account_required` (anyone who creates an account) or `guest_allowed`
(anyone, guests included). Its owner and administrators choose it in **Workspace
settings → Who can join**, opened from the workspace menu, where it is saved the
moment it is chosen and everyone signed in sees the change. The same page
renames the workspace. Members and guests do not see it.

`--access-policy` (or `--invite-only`, which is `--access-policy invite_only`) and
`--name` set up a workspace nobody owns yet. Once someone has claimed it, the
workspace keeps its own name and rule, and a later start does not change either:
a flag that disagrees is left alone, and the server prints a line saying the
workspace keeps its own and where to change it.

**Changed in this version:** `--access-policy` and `--invite-only` used to be
applied on every start, so a service or compose file that passed them put the
rule back at each restart. They now apply to a new workspace only. To change the
rule of a running workspace, use Workspace settings; a restart keeps it.

In the desktop app that hosts a workspace, **Open to all** in **Manage hosting**
sets the rule chosen beside it for the public link. While the link is open,
Manage hosting shows the workspace's rule and can change it, and a change made
in Workspace settings shows there at once. One start still changes the rule:
while a stable public address is configured, every start closes joining to
invited accounts.

## User groups

Owners and administrators make user groups under **Groups** in the workspace
menu, or **Make a group** in **People**: a handle
such as `design`, a name, and the people in it. Any member can then mention
`@design` in a message. That notifies each person in the group who is in the
conversation and whose account is active, exactly as mentioning each by name
would: their mention count, Activity, notifications and pushes. Nobody outside
the conversation is told, and nobody is added to it.

Who a message notified is settled when it is sent or edited. Taking someone out
of a group later leaves their mentions of earlier messages counted. A message
does show as naming someone who joins the group afterwards, without counting
as a new mention for them.

People and groups share one set of handles, along with `here`, `channel` and
`everyone`. A new account, single sign-on, SCIM and an app's bot user all pass
over a handle a group has.

## Guests

With guests allowed, someone who reaches the server can join with a display name
alone, and creating an account stays open and optional. In the desktop app,
clear **Require an account to join** where the public link is opened. Guests let
in for a public link leave with it: closing the link goes back to the rule from
before, unless an owner or administrator chose one in Workspace settings while
it was open, which stays.

A guest reads and posts in public channels, with replies, reactions, files
already shared, saved items, search and huddles. A guest cannot be in a private
channel or a direct message, by its own doing or anyone else's, and cannot
create rooms, upload files, pin, invite, schedule, use apps or commands, or
change its password; the server refuses every request outside that list, so a
route added later stays closed to guests until it is opened on purpose. Guests
are marked as guests wherever they appear.

A guest sees no user groups and is offered none to mention: a group can hold
people a guest cannot see. A group mention a guest writes anyway is posted as
words and notifies nobody.

A guest session lasts 24 hours from joining and does not extend with use;
reloading resumes it until then. At most 200 guests can be signed in at once.
Joining is limited per address like signing in. Requiring an account again signs
every guest out at once, sockets included; what they wrote stays. A guest can
**Create an account** from the Workspace menu while accounts can be created
without an invite: it keeps the same identity, messages and channels. An
administrator can deactivate a guest, but cannot make one a member or reset its
password.

## A plan's members

For a workspace you host for others on a plan, `--member-notice <n>` says how many
members the plan includes. Once the workspace has more, its owner and
administrators see a line under the conversation's header saying so, and
**Workspace settings → General → Plan** says the same for as long as it is true.
`--plan-name` names the plan in it ("the Team plan"), and `--upgrade-url` adds a
**See plans** link that opens in the browser. Without them the line says "its
plan" and links nowhere.

```sh
ownbase-server --data ./data --member-notice 50 --plan-name Team \
  --upgrade-url "https://example.com/plans?workspace=acme"
```

It is a notice, never a limit: nobody is locked out, and people keep joining and
signing in past it. Members and guests are not told. People with an account who
can sign in are counted; apps, guests and deactivated accounts are not. **Not
now** puts the line away on that device for two weeks; the Plan section stays.
The settings are also `OWNBASE_MEMBER_NOTICE`, `OWNBASE_PLAN_NAME` and
`OWNBASE_UPGRADE_URL`. The server prints the plan's members when it starts, and a
name or an address without `--member-notice` is refused.

## An Enterprise license

No license can be issued yet, so the features in this section cannot be turned
on in any build today, the published releases and images included: no license
signing key has been published for the server to trust.

The server is the free edition until it is given an Enterprise license, the file
OwnBase sends:

```sh
ownbase-server --data ./data --license ./acme.license
```

`OWNBASE_LICENSE_FILE` names the file from the environment, and `OWNBASE_LICENSE`
holds the license itself, for a secret store; give one of them. The server checks it
offline when it starts. A license that is not one, was changed, or cannot be read
stops the server with the reason. One that has ended keeps its features for 14 days,
and the owner and administrators see a line under the conversation's header saying
until when; then the features turn off. Within 30 days of the end, and when the
workspace has more members than the license covers, they are told too. Chat, sign-in
and joining never depend on a license. Diagnostics shows where the license stands,
and `GET /api/admin/license` answers the same for the owner and administrators.

The Enterprise code is in `ee/`, source-available under its own license; the rest of
the server is MIT. See [ee/README.md](../ee/README.md).

### Single sign-on

A license with `sso` lets the owner sign people in through the company's OpenID
Connect provider, such as Okta, Microsoft Entra ID, Google Workspace or Keycloak. The
server needs its public address, since the provider sends people back to it:

```sh
ownbase-server --data ./data --license ./acme.license --public-url https://chat.acme.com
```

At the provider, register a web application with the sign-in redirect address
`https://chat.acme.com/api/sso/callback`. Then, in Workspace settings under Sign-in,
give its issuer, client ID and client secret; OwnBase reads the rest from the issuer's
`/.well-known/openid-configuration` and checks it before saving. For Entra ID, use the
tenant's own issuer (`https://login.microsoftonline.com/<tenant id>/v2.0`), not the
shared one.

The sign-in screen then has a "Sign in with" button. People who have an account link
it once in Account settings, under Security. The owner can let the provider make
accounts for people new to the workspace, only for verified addresses at the domains
given when any are, and can require single sign-on, after which passwords sign in the
owner alone. Admins then sign in again, rather than give a password, when a change
[asks them to confirm it's them](ADMIN.md#confirming-its-you).
The desktop app signs in through the system's browser and comes back to itself.

### Single sign-on with SAML

The same `sso` license feature covers SAML 2.0, for providers set up that way, such
as Okta, Microsoft Entra ID, AD FS, Google Workspace or Keycloak. It needs the public
address too. At the provider, add a SAML application with:

- **Entity ID** (Okta: audience URI, Entra: identifier):
  `https://chat.acme.com/api/saml/metadata`. That address also serves this workspace's
  metadata, for providers that read it, once the license is in.
- **Sign-in address** (the assertion consumer service, Okta: single sign-on URL,
  Entra: reply URL): `https://chat.acme.com/api/saml/acs`.
- **Name ID**: a value that stays the same for each person, such as their email address
  or a persistent ID. A transient one is refused, since nobody could be linked by it.
- **Attributes**: `email` and `displayName`, or the provider's usual names for them.
  Entra's own claims work as they come.

Then, in Workspace settings under Sign-in, fill in "Single sign-on with SAML" with what
the provider gives: its sign-in address (Okta: identity provider single sign-on URL,
Entra: login URL), its entity ID (Okta: identity provider issuer, Entra: Microsoft Entra
identifier) and its signing certificate. Paste the certificate as it comes; while the
provider changes certificates, put the new one after the old one, separated by a comma.

Sign-in begins in OwnBase. An answer the provider sends unasked, such as from its
dashboard of apps, is refused, so point the dashboard tile at the workspace's address
(Entra: sign-on URL). The answer must be signed with that certificate, on the assertion
or on the response around it; come from that entity ID; be for this workspace; be in
date, within a minute of this server's clock; and answer the sign-in it ends. It is
used once. An email address in it counts as verified, since the provider is the
company's directory, so give new accounts only to domains whose addresses the
provider controls.

Linking, new accounts and requiring single sign-on work as for OpenID Connect. Both
can be set up at once: the sign-in screen then has a button for each, and requiring
either one turns passwords off for everyone but the owner.

### SCIM provisioning

A license with `scim` lets the company's identity provider, such as Okta or Microsoft
Entra ID, manage who is in the workspace over SCIM 2.0: it adds people, keeps their
names current, and deactivates them when they leave.

In Workspace settings under Sign-in, the owner presses Make a token in "Provisioning
with SCIM". The token is shown once; copy it into the provider's SCIM settings as the
bearer token (Okta: HTTP header, Entra: secret token). Give the provider the base
address `https://chat.acme.com/scim/v2`, the server's public address followed by
`/scim/v2`; people are at `/scim/v2/Users`. Making a new token stops the old one at
once, and Turn off stops the provider changing anything. People it added stay either way.

Someone the provider adds gets an account with no password and a username from the first
part of their SCIM userName, usually their address, and joins the public channels as anyone joining does. They sign in with
single sign-on: the first time the provider signs them in with a verified address it
gave over SCIM, that account is theirs. The provider cannot change apps or guests, and
never deactivates the owner.

Deactivating someone, or deleting them, which OwnBase treats the same way, ends their
sessions at once and keeps their messages; nobody is deleted. Adding them again brings
back the same account. Groups are not mapped to channels: a provider asking for groups
gets an empty list, and making one is refused, so leave group push off. Assigning a
group to the application still works, since the provider then sends its people one by
one.

When the license ends, everyone the provider added stays, and it can still rename,
deactivate and reactivate them, but it cannot add anyone new.

Turning OpenID Connect, SAML or provisioning on or off, changing their settings and
making a new SCIM token all go in the [administrative record](#the-administrative-record),
with who did it. The entry names the settings that changed, never a secret, certificate
or token.

### Compliance: legal hold, export and sending the record

A license with `compliance` adds a Compliance tab to Workspace settings, for the
owner. It has three parts.

**Legal hold.** Name people by username and channels by name. From then on, messages
written by the people held, and every message in the channels held, are kept whatever
their age: the retention sweep skips them and the whole thread each is in, and nobody
can delete them, not their author, an administrator, an app, or a report's removal.
Deleting one is refused with "This message is kept for the workspace's records, so it
cannot be deleted." Deleting the first message of a thread a held message is in is
refused too, since that deletes the replies. Editing still works, and the words an edit
replaces are kept for the export. The people held are not told, apart from that
refusal. Direct conversations cannot be named; hold the people in them instead, which
keeps what they wrote there.

**Export.** Choose a range of days (in UTC) and people, channels or both, save, then
press Download the export. It downloads once, by a link that works for a minute, as a
zip:

- `messages.jsonl`, a line for each message written in the range by the people chosen,
  anywhere, every message in their direct conversations whoever wrote it, and every
  message in the channels chosen: thread replies and the server's notes about calls
  included, oldest first.
- `conversations.jsonl` and `people.jsonl`, for the ids those lines name.
- `files/<id>/<name>` for each file still attached.
- `manifest.json`: the range, the choice, who made it and when, and counts.

What "edits" and "deletions" can honestly hold follows from what the server keeps (see
[What deleting a message does](#what-deleting-a-message-does)). An edited message has
its newest words and when it was last edited; earlier words are there only for messages
that were held when they were edited. A deleted message has who wrote it, where, when it
was sent and when it was deleted, and nothing of what it said: the words and files were
erased at the time. Messages retention has already removed are not there at all.

**Sending the record.** Each entry of the
[administrative record](#the-administrative-record) goes, in order, to a webhook, to
syslog, or both:

- A webhook gets `POST {"entries": [...]}` as JSON, signed as OwnBase signs what it
  sends apps: `x-ownbase-signature` is `v0=` and the HMAC-SHA256, with the signing secret
  you give, of `v0:<x-ownbase-request-timestamp>:<body>`. It goes through the same guard
  as app webhooks, so a private address is refused unless the server runs with
  `--allow-private-hooks`. Any answer other than 2xx counts as a failure.
- Syslog takes `udp://host:514`, `tcp://host:514` (octet counted, RFC 6587) or
  `tls://host:6514`. Each entry is one RFC 5424 message, facility log audit, with the
  entry's action as the message id and the entry as JSON.

Each entry has its `id`, `time`, the username of who did it as `actor`, the action, its
target and details, and never what anyone wrote. A destination set up for the first time
gets the whole record first. A failure is shown in the panel and tried again every
minute, from the entry after the last one sent, so nothing is skipped, though an entry
can arrive twice; use its `id` to tell.

Holds, exports and changes to where the record goes are themselves in the record. When
the license ends, holds stay in force and can be lifted but not added to, no new export
can be made, and nothing more is sent until the license is renewed; then everything
recorded meanwhile goes.

## Hosting workspaces for others

`ownbase-cloud` is the control plane for hosting many workspaces on one machine,
the way OwnBase's Team plan is hosted. It keeps a list of workspaces, runs one
`ownbase-server` per workspace on a loopback port, and puts Caddy in front: each
workspace gets its own address, `https://<name>.example.com`, with a certificate
Caddy fetches the first time someone opens it. An operator API creates, pauses,
restarts, copies and deletes workspaces. It is in `ee/cloud`, under the same
license as the rest of `ee/`.

You need a Linux machine you can reach from the internet (these steps use Ubuntu
24.04), a domain, and ports 80 and 443 open to it. Point a wildcard DNS record,
`*.example.com`, at the machine (an `A` record, and `AAAA` for IPv6).

**1. Node 24 and Caddy.** Caddy comes from its own package repository. Its
`caddy-api` service keeps the configuration the control plane loads through
Caddy's admin API, including across restarts, so use it instead of the usual
`caddy` service:

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash -
sudo apt-get install -y nodejs debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
sudo systemctl disable --now caddy
sudo systemctl enable --now caddy-api
```

Caddy's admin API listens on `localhost:2019` only. Keep it that way: anyone who
reaches it can change what Caddy serves.

**2. The files.** Build the browser client, the server and the control plane,
and copy them to the machine. The server finds `web/` beside it.

```sh
pnpm --filter @ownbase/web build
pnpm --filter ownbase-server build
pnpm --filter @ownbase/cloud build
# then, on the machine:
sudo mkdir -p /opt/ownbase /etc/ownbase
sudo cp ownbase-server.js ownbase-cloud.js /opt/ownbase/   # from apps/server-cli/dist and ee/cloud/dist
sudo cp -r web /opt/ownbase/                               # from apps/server-cli/dist/web
sudo useradd --system --home-dir /var/lib/ownbase --create-home ownbase
openssl rand -hex 32 | sudo tee /etc/ownbase/cloud-token > /dev/null
sudo chown ownbase /etc/ownbase/cloud-token && sudo chmod 600 /etc/ownbase/cloud-token
```

**3. The service.** Save this as `/etc/systemd/system/ownbase-cloud.service`,
with your domain and addresses:

```ini
[Unit]
Description=OwnBase hosting control plane
After=network-online.target caddy-api.service
Wants=network-online.target

[Service]
User=ownbase
Group=ownbase
Environment=OWNBASE_CLOUD_TOKEN_FILE=/etc/ownbase/cloud-token
EnvironmentFile=-/etc/ownbase/relay.env
ExecStart=/usr/bin/node /opt/ownbase/ownbase-cloud.js --data /var/lib/ownbase \
  --domain example.com --email ops@example.com --upgrade-url https://example.com/plans
# Only the control plane is asked to stop; it stops each workspace's server
# itself, rather than having them all stopped at once and started again.
KillMode=mixed
TimeoutStopSec=60
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now ownbase-cloud
journalctl -u ownbase-cloud -f
```

**4. A limit on the logs.** Each workspace's server writes about 400 bytes for every
request, with the caller's address, to that workspace's own `server.log`, and nothing
limits the file until you do. logrotate, which Ubuntu comes with, can. Save this as
`/etc/logrotate.d/ownbase-cloud`:

```
/var/lib/ownbase/workspaces/*/server.log {
    su ownbase ownbase
    daily
    maxsize 10M
    rotate 14
    copytruncate
    compress
    ifempty
    missingok
}
```

Callers' addresses are gone after 15 days at most, and the size limit keeps a busy
workspace from filling the disk. The server keeps running while `copytruncate` empties
its file, so lines written in that moment, about a tenth of a second, can be lost.

logrotate looks once a day by itself. So that a busy day cannot fill the disk, have it
look every hour: save this as `/etc/systemd/system/logrotate.timer.d/hourly.conf`
(make the folder first).

```ini
[Timer]
OnCalendar=
OnCalendar=hourly
AccuracySec=1m
RandomizedDelaySec=0
```

```sh
sudo systemctl daemon-reload
sudo systemctl restart logrotate.timer
sudo logrotate --debug /etc/logrotate.d/ownbase-cloud   # says what it would do, changes nothing
```

**5. A workspace.** The operator API listens on `127.0.0.1:8100`, so call it from
the machine (or through an SSH tunnel). Every request carries the token:

```sh
TOKEN=$(sudo cat /etc/ownbase/cloud-token)
curl -s -X POST http://127.0.0.1:8100/api/workspaces \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"slug":"acme","name":"Acme","ownerEmail":"ada@acme.example","plan":"team"}'
```

The answer includes `claimLink`, such as
`https://acme.example.com/#/claim/<code>`. Send it to the owner: it opens creating
their account with the workspace's claim code filled in, and that account owns the
workspace. Nobody else can create the first account. The link shows in the
workspace's details until someone has claimed it.

| Request                               | What it does                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /api/workspaces`                 | Every workspace, its state and its server's                                           |
| `GET /api/workspaces/<slug>`          | One workspace, with `claimLink` while nobody owns it                                  |
| `POST /api/workspaces`                | Creates one: `slug`, `name`, `ownerEmail`, `plan` (`team` or `business`)              |
| `POST /api/workspaces/<slug>/suspend` | Stops its server; its address shows a page saying it is paused                        |
| `POST /api/workspaces/<slug>/resume`  | Starts it again, as it was                                                            |
| `POST /api/workspaces/<slug>/export`  | A checked backup in `exports/`; the workspace is stopped for the few seconds it takes |
| `DELETE /api/workspaces/<slug>`       | Exports it, then deletes its folder. Its address is never given out again             |

A workspace's address is 3 to 32 lowercase letters, digits and single hyphens.
Team includes 50 members and 25 GB of files, Business 200 members and 100 GB; past
the members, the owner is told (see [A plan's members](#a-plans-members)) and
nobody is locked out. [How many people a server holds](#how-many-people-a-server-holds)
says what one server was measured to hold at each size. Each workspace backs itself up daily into its own
`backups/`, keeping 7.

Everything lives in `/var/lib/ownbase`: `control.db` (the list), `workspaces/<slug>/`
(`data/`, `backups/` and the server's `server.log`) and `exports/`. A workspace's
server that stops on its own is started again after 1, 2, 5, 10, 30, then 60
seconds; one that has run for a minute starts the waits over. Caddy only gets a
certificate for an address the control plane says is a workspace's, so nobody can
make it fetch certificates for names you do not host. Caddy also tells browsers
to use only HTTPS for each workspace's address for a year
(`Strict-Transport-Security`), so serve nothing over plain `http` on those names.

**Calls between networks.** Each workspace's server takes the call relay from the
control plane's environment, in `/etc/ownbase/relay.env`. Either Cloudflare's
TURN service:

```sh
OWNBASE_CLOUDFLARE_TURN_KEY_ID=...
OWNBASE_CLOUDFLARE_TURN_API_TOKEN=...
```

or your own coturn, set up as in
[Your own relay with coturn](#your-own-relay-with-coturn), with its addresses and
secret:

```sh
OWNBASE_TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
OWNBASE_TURN_SECRET=...
```

Every workspace's server signs its own members' passwords with that secret, and
coturn's quotas count each member apart.

**Trying it on one machine.** `--tls internal` makes Caddy use its own
certificates instead, which nothing trusts unless told to. With
`curl -k --resolve acme.example.com:443:127.0.0.1 https://acme.example.com/` the
whole path answers without DNS. Caddy leaves out `Strict-Transport-Security` here,
since it would stop a browser from letting you past the certificate warning.

## Current boundaries

What OwnBase does not do today:

- **One server, one set of accounts.** Accounts and friends do not federate
  between workspace servers. A channel can be shared with one other OwnBase
  server, see [Shared channels](#shared-channels), but direct messages, calls
  and polls stay within one workspace, and a channel is shared with one other
  workspace at most.
- **One server per workspace.** It was measured holding 200 people, all active
  at once; see [How many people a server holds](#how-many-people-a-server-holds).
- **Email only through your own SMTP account.** A server you give one sends
  links to set a new password and invites, see [Email](#email). Without one it
  sends none, and an admin resets a forgotten password from People. The
  desktop app's own hosting does not send email yet.
- **Browser notifications while closed need HTTPS.** A workspace opened at a
  plain `http://` LAN address notifies only while a tab has it open. See
  [Notifications while the browser is closed](#notifications-while-the-browser-is-closed).
  The desktop app notifies while it is running.
- **Search matches words, not meanings.** It finds whole words, and the start
  of the last word typed, so `deploy` finds "deployed" and "deploying" but
  `deploying` does not find "deployed". It ignores accents and letter case. In
  Chinese, Japanese, Korean and Thai, which do not separate words with spaces,
  it finds the characters typed anywhere in a message, next to each other and
  in that order, so it can also find them across the boundary between two
  words. Results start with the messages that have every word, then those
  with only some. Within each, a closer match comes first, and a newer
  message or one in a conversation you are in gets a boost. Newest first and
  Oldest first are one choice away, and a search with filters but no words is
  newest first. When a word is in more than 5,000 messages, only the newest
  20,000 messages are ranked. Older ones with every word follow, newest
  first, and older ones with only some of the words are left out.
- **No SFU.** Calls are a mesh, which suits small groups. See
  [How many people a call holds](#how-many-people-a-call-holds).
- **SQLite and a local folder.** A workspace is one SQLite database and its
  files on the server's disk. It cannot run on Postgres or keep files in S3.
  Backups can go to an S3-compatible bucket, see
  [Backups somewhere else](#backups-somewhere-else).
- **No signed builds.** The Windows installer is not code-signed, so
  SmartScreen may warn. The Mac app is signed ad hoc and not notarized, so it
  cannot replace itself and only says when a new release is out.
- **The Linux app is x64 only, and only booted in CI.** Releases carry an
  AppImage and a `.deb` for 64-bit Linux, started under a virtual display on an
  Ubuntu runner. The tray, notifications, microphones, cameras and Wayland screen
  sharing have not been tried on a real Linux desktop. On Wayland, the
  system's own picker chooses what a huddle shares.

Test with your environment before an office-wide rollout.

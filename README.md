# OwnBase

Your people. Your place. Your server.

OwnBase is open-source team chat that you host. Run the server on a VPS, or choose
**Host a workspace on this computer** in the desktop app and serve your team from
your own PC, the way you would open a Minecraft world to LAN. Teammates on the
same Wi-Fi see the workspace in the app's Join screen. Anyone else connects by
`ip:port` or an invite link. Every message, file and account lives in one folder
on the host's machine. Keep backups of that folder.

OwnBase is early-stage and independently developed, under the
[MIT license](LICENSE), except the Enterprise edition in [`ee/`](ee/README.md),
which is source-available under its own license. It is not affiliated with Slack or
Salesforce.

- [The docs at docs.ownbase.site](https://docs.ownbase.site/): the four guides below as
  pages you can search
- [Using OwnBase](docs/USING.md), for members
- [Running a workspace](docs/ADMIN.md), for owners and admins
- [Deployment and backups](docs/DEPLOYMENT.md)
- [Integration API contract](docs/INTEGRATIONS.md)
- [Project atlas](https://dl.ownbase.site/atlas/index.html), an interactive guide
  to the code that also works offline
- [Contributing](CONTRIBUTING.md), [security](SECURITY.md) and the [code of conduct](CODE_OF_CONDUCT.md)

The name OwnBase has not been trademark-cleared yet.

## Try it

Each of these gives you a workspace of your own. The first two need no clone and
no build.

**The desktop app.** Download it for Windows, Mac or Linux from
[ownbase.site](https://ownbase.site), install it, and choose **Host a workspace
on this computer**. The Windows installer is not code-signed, so Windows
SmartScreen may warn before it runs. Check its SHA-256 against the `SHA256SUMS`
in [the release](https://github.com/Blazeiscoding/OwnBase/releases/latest)
first. The Mac app is one DMG for Apple silicon and Intel. Releases include it
after a macOS runner has booted it, hosted a workspace and joined a huddle. It is
signed ad hoc, not with an Apple Developer ID, so the first time it opens, allow
it under System Settings → Privacy & Security → Open Anyway.

For 64-bit Linux there is a `.deb` for Debian and Ubuntu and an AppImage for
other distributions. Releases include them after an Ubuntu runner has installed
the `.deb`, started both and joined a huddle. Install the `.deb` with
`sudo apt install ./ownbase_*.deb`. Make the AppImage runnable with
`chmod +x OwnBase.AppImage` and open it; it needs libfuse2. Ubuntu 24.04 and
later stop the AppImage from starting Chromium's sandbox, which the `.deb` sets
up with an AppArmor profile, so use the `.deb` there. Where the sandbox cannot
start, the AppImage says so and closes rather than open without it.

The Windows app and the AppImage from a release update themselves: they download
each new release in the background and install it when you restart or quit
OwnBase, never during a call. The Mac app and the `.deb` say when a new release
is out and link to the download, since macOS lets only an app with a Developer
ID signature replace itself, and a `.deb` belongs to the system's package tools.
Turn any of them off under Account settings → Updates. Builds made on your own computer
never look for updates.

**In a browser, with Docker.**

```sh
docker run -d --name ownbase -p 8543:8543 -v ownbase-data:/data ghcr.io/blazeiscoding/ownbase
```

Open http://localhost:8543 and sign up with the claim code from
`docker logs ownbase`. [Docker](#docker) has the compose file.

**From source.** With Node 24+ and pnpm 10:

```sh
git clone https://github.com/Blazeiscoding/OwnBase.git
cd OwnBase
pnpm install
pnpm build
node apps/server-cli/dist/ownbase-server.js --data ./demo-data --name "Demo Team"
```

Then open http://localhost:8543. `pnpm build:win`, `pnpm build:mac` and
`pnpm build:linux` build the desktop app. [Development](#development) has the rest.

A new workspace is empty. To have a team to look at, run this from a clone in
another terminal before anyone signs up:

```sh
node scripts/seed-demo.mjs
```

It adds four people who share the password it prints. They are `maya`, who owns
the workspace, `sam`, `priya` and `alex`. They come with channels, a thread,
reactions, a mention, a pinned checklist, an image, statuses and a direct
message. The script leaves a workspace that already has accounts alone. It takes
another address as its first argument and your own `--password`. Run from another
computer, it also needs the `--claim-code` the server printed. The accounts share
a password, so keep them out of a workspace other people can reach.

Then open `http://localhost:8543`, sign in as `maya`, and try:

- [ ] Reply to Sam's direct message, and find alex's mention of you in **Activity**.
- [ ] In #design, open the thread on Priya's mockup, reply, react, and click the image to see it full size.
- [ ] Find the pinned checklist in #engineering with the pin button in the channel header.
- [ ] Press **Ctrl+K** to jump to a channel or a person, and **Search** for `checklist`.
- [ ] Choose **Send later** beside Send, then find the message under **Scheduled**.
- [ ] Sign in as `sam` in a private window, message each other, and start a **Huddle** from both.
- [ ] Open **Workspace → Invite people** for a link that opens in any browser.
- [ ] As the owner, change someone's role in **Workspace → People**, or add an incoming webhook in **Apps and integrations**.
- [ ] Narrow the window to a phone's width and keep chatting.

## How people join

- **Same network.** The desktop app's Join screen lists every workspace
  advertising on the LAN over mDNS. One click joins.
- **Direct connect.** Type `192.168.1.42:8543` or `chat.yourteam.dev`.
- **Invite link.** `http://host:8543/#/join/<code>` opens the workspace in any
  browser with the invite code filled in. The desktop app has its own form of the
  same link, `ownbase://join?host=...&code=...`.
- **No app.** The server serves a full browser client at `http://host:8543/`.
  Every pull request runs it in Chromium, and its main paths, calls included,
  in WebKit and Firefox. WebKit is the engine of Safari and of every browser on
  an iPhone, but the tests run desktop WebKit on Linux, so iOS behaviour such as
  the on-screen keyboard and Add to Home Screen is not tested.

The first account created on a fresh server becomes its owner. Creating it on
the machine running the server needs nothing more. From anywhere else,
or on a server started with `--public-url`, it needs the claim code the server
prints when it starts. `http://host:8543/#/claim/<code>` opens account creation
with the code filled in, so a host can send the owner that link instead. A host
that makes the code itself passes it to the server in `OWNBASE_CLAIM_CODE`.

The owner and admins can rename the workspace and choose [who may join](docs/DEPLOYMENT.md#who-may-join)
in **Workspace settings**, including letting people in as
[guests](docs/DEPLOYMENT.md#guests), with a display name and no account.

## Hosting a server

### From the desktop app

On the Join screen, choose **Host a workspace on this computer** and name it.
The same server code runs inside the app, and you can move the workspace folder
to a VPS later without changing it.

To share that workspace outside your network without changing router settings,
install Cloudflare's `cloudflared`, create the owner account, then open
**Manage hosting → Open to all**. OwnBase starts a temporary Cloudflare Quick
Tunnel and shows an HTTPS address. Leave **Require an invite link to create an
account** selected, which is the default. Then use **Workspace → Invite people**
to copy a browser invite link, and send it to the people you want to join.

The host opens the tunnel before sending the link. A visitor's click reaches the
tunnel that is already running. It does not start one on the visitor's computer.
Keep OwnBase running until everyone is finished. Closing the public link, stopping
hosting, or quitting invalidates the temporary address. See the
[Cloudflare Tunnel setup and commands](docs/DEPLOYMENT.md#temporary-internet-sharing-with-cloudflare-tunnel).

For an address that does not change, put one you already have under **Your own
address** in Manage hosting. A Tailscale Funnel, a reverse proxy, or any tunnel
of your own works, as long as it forwards HTTP and WebSockets to the port shown
there. **Open to all** verifies that the address reaches this workspace and uses
it in new links. OwnBase does not start or stop that outside connector, so
**Close public link** does not take the address off the internet. Stop the
Funnel, proxy or tunnel yourself, or stop hosting. Existing invite links keep the
same address, but their codes still expire or run out of uses as usual. See
[Use an address you already have](docs/DEPLOYMENT.md#use-an-address-you-already-have).

If you own a domain on Cloudflare, OwnBase can run a remotely managed Cloudflare
connector for you instead. See
[A stable address OwnBase runs for you](docs/DEPLOYMENT.md#a-stable-address-ownbase-runs-for-you).

### Standalone, on a VPS or a spare machine

```sh
node ownbase-server.js --data ./data --name "My Team" --invite-only
```

Every release publishes that file, with the browser client in a `web` folder
beside it, as `ownbase-server-<version>.tar.gz`, listed in the release's
`SHA256SUMS`. Download it, check it and unpack it as in
[step 2 of the systemd recipe](docs/DEPLOYMENT.md#a-linux-server-with-systemd).
`pnpm build` in a copy of the repository writes the same to
`apps/server-cli/dist/`. The server needs Node 24+ and nothing else. Every dependency is bundled into the one file, and the database is Node's
built-in SQLite.

The flags you are most likely to want are `--port`, `--host`, `--no-mdns`,
`--web <dir>`, `--invite-only`, `--access-policy`, `--public-url` and
`--allow-private-hooks`. `--access-policy guest_allowed` lets people join with a
display name alone. `--name`, `--invite-only` and `--access-policy` set up a new
workspace; once it has an owner, it keeps its own name and rule, which the owner
and admins change in Workspace settings. `--help` lists the rest, along with the `backup`, `restore`,
`verify-backup` and `recover` commands.

`--backup-dir <dir>` turns on scheduled backups. The server backs up every 24
hours, verifies each copy before keeping it, and keeps the newest seven.
`--backup-every-hours` and `--backup-keep` change those numbers. See
[Backups on a schedule](docs/DEPLOYMENT.md#backups-on-a-schedule).
`--backup-offsite <url>` also sends each backup to an S3-compatible bucket, such
as Cloudflare R2, so a lost disk does not take the backups with it. See
[Backups somewhere else](docs/DEPLOYMENT.md#backups-somewhere-else).
Given a backup passphrase in `OWNBASE_BACKUP_PASSPHRASE` or
`--backup-passphrase-file`, every backup is one encrypted file nobody can read
without it. See [Encrypted backups](docs/DEPLOYMENT.md#encrypted-backups).

`--metrics-token <token>` serves `GET /metrics` in Prometheus's text format to
requests that carry the token. See
[Metrics for Prometheus](docs/DEPLOYMENT.md#metrics-for-prometheus).

To run the server as a service that starts with the machine and restarts after a
crash, follow [A Linux server with systemd](docs/DEPLOYMENT.md#a-linux-server-with-systemd)
or [A Windows server, as a service](docs/DEPLOYMENT.md#a-windows-server-as-a-service).
A script ran every command in both recipes, as written, on a fresh machine.

### Docker

Every release publishes an image for linux/amd64 and linux/arm64 to
`ghcr.io/blazeiscoding/ownbase`, tested before it was pushed. One command runs it:

```sh
docker run -d --name ownbase -p 8543:8543 -v ownbase-data:/data ghcr.io/blazeiscoding/ownbase
```

The first person to sign up claims the workspace with the claim code the server
prints: `docker logs ownbase`. The tags are `latest`, the newest release, and
each release's version without its `v` (`0.2.0-alpha.5`). The release notes give
each image's digest.

With Compose, fetch the compose file on its own, no clone, and start it:

```sh
curl -fsSLO https://raw.githubusercontent.com/Blazeiscoding/OwnBase/main/docker/docker-compose.yml
docker compose up -d
```

It names the workspace and makes it invite-only, restarts the server, drops its
privileges, keeps the container's own files read-only, and takes a backup every
day into a second volume. It publishes the server on this machine only, at
`http://localhost:8543`, for a reverse proxy in front of it. To reach it from
other machines without one, on a LAN for instance, change its `ports` line to
`"8543:8543"`. `OWNBASE_VERSION=0.2.0-alpha.5` in the environment or a `.env`
file beside it pins a release. Image tags have no leading `v`, so leave out the
one GitHub shows in a release's name. To build the image from source instead,
from a clone:

```sh
docker compose -f docker/docker-compose.yml -f docker/compose.build.yml up -d --build
```

Data persists in the `ownbase-data` volume. On the public internet, put Caddy
or another reverse proxy in front for HTTPS. For hosting from home, port-forward
or use Tailscale.

### Hosting workspaces for others

`ownbase-cloud` runs many workspaces on one Linux machine, the way OwnBase's Team
plan is hosted. Each workspace gets its own `ownbase-server`, its own address
such as `https://acme.example.com`, and a certificate Caddy fetches the first
time someone opens it. An operator API creates, suspends, resumes, exports and
deletes workspaces. Creating one answers with the claim link to send its owner.
`ownbase-cloud` is in `ee/cloud`, under the same license as the rest of
[`ee/`](ee/README.md). [Hosting workspaces for others](docs/DEPLOYMENT.md#hosting-workspaces-for-others)
walks through the setup.

`--member-notice <n>` tells a server how many members its plan includes. Past
that number, the owner and admins see a notice. It never locks anyone out. See
[A plan's members](docs/DEPLOYMENT.md#a-plans-members).

## What works today

- Public and private channels, DMs and group DMs, and threads you can follow or
  mute.
- Reactions, mentions, pins and saved items.
- The workspace's own emoji, in messages and as reactions.
- User groups an admin makes, such as @design, mentioned as one.
- Forwarding, polls, and reminders about a message.
- Voice messages, recorded in the composer and played back with their waveform.
- GIFs from GIPHY, KLIPY or a Tenor-compatible service, once an admin sets one
  up ([GIFs](docs/ADMIN.md#gifs)).
- Keywords of your own, words or phrases that notify you as a mention does.
- A channel shared with one other OwnBase workspace, so both teams work in it
  ([Shared channels](docs/ADMIN.md#shared-channels)).
- AI with a model the workspace chooses, which can run on your own machine:
  summaries of a thread or of what you missed and translation of a message,
  each for the person who asked, and notes of a call from the voices of those
  who agree. Off until an admin turns it on ([AI](docs/ADMIN.md#ai)).
- Link previews, and a card for a link to another message.
- Typing indicators, presence and unread tracking.
- File and image sharing, with inline previews and a lightbox, and a list of
  every file shared where you can read it.
- Drafts kept per conversation, which survive a restart, and a list of them.
- Profiles, and statuses that can clear themselves. Channel topics and member
  management.
- Starred conversations and sidebar sections of your own.
- Notification preferences per channel, with mute, and Do Not Disturb snoozing.
- Browser notifications with every tab closed, over HTTPS (Web Push).
- Unread outside the window: a count or a dot on the taskbar button, the Mac dock, the tray, the tab's title and an installed browser app's icon, with a switch to turn it off.
- Two-step sign-in with an authenticator app, and recovery codes.
- Blocking someone, and reporting a message to the admins.
- Invites, LAN discovery, hosting from the desktop app, member administration,
  and a browser client the server serves itself.

### Search and links

Search covers every channel you can see, with modifiers:

```
from:@alice  in:#general  has:link  has:file  type:pdf  after:2026-01-01  before:2026-02-01
```

Free text matches what messages say and the names of files attached to them, so
`budget` finds `Q3 Budget.xlsx`. `type:` asks for one kind of file: `image`,
`video`, `audio`, `pdf`, `document`, `spreadsheet`, `presentation` or `archive`.
Modifiers combine with each other and with free text. They never widen what you
are allowed to see, so naming a channel you are not in returns nothing. In
Chinese, Japanese, Korean and Thai, which do not put spaces between words, it
finds the characters typed anywhere in a message.

Search hits, pins and saved items open the channel scrolled to that message,
with the surrounding history loaded around it. Every message has a link,
`http://host:8543/#/c/<channel>/m/<message>`. It opens the message in a browser,
waits through signing in if it has to, and opens in place when clicked inside a
message. `ownbase://` links open the desktop app directly, so an invite link lands
on the join screen with the code filled in.

### Scheduled messages

**Send later**, beside Send in the composer, queues a message. The Scheduled
panel lists what is queued, and there you can edit a message, send it now or
cancel it. The queue lives on the server, so a message still goes out if the
sender's app is closed, and one scheduled while the server was down is sent the
next time it starts.

### Huddles

Any channel or DM can start a huddle with live audio, camera video and screen
share. The chat server relays the handshake. Media goes directly between peers,
or through your TURN relay when a direct connection is unavailable. Calls are a
mesh, with one connection per other participant, so they suit small groups.
Each camera is sent no bigger than the others draw it, and not at all to someone
who is not looking at the call, and a muted microphone sends nothing: twelve
people with two cameras on cost each of them about a third of a core. A call
with more than eight cameras on, or more than sixteen people, says once that it
may stutter. Larger meetings need an SFU, which OwnBase does not have.
See [How many people a call holds](docs/DEPLOYMENT.md#how-many-people-a-call-holds).
By default no STUN or TURN server is configured, and calls connect on the LAN
only. See
[Voice and huddles](docs/DEPLOYMENT.md#voice-and-huddles) for STUN and TURN
configuration and the HTTPS requirement for browser microphone access.

For a relay of your own, run coturn with a secret it shares with the server,
given in `OWNBASE_TURN_URLS` and `OWNBASE_TURN_SECRET`. Each member then gets a
TURN password that names them and runs out after a day, so nobody holds one for
good. [Your own relay with coturn](docs/DEPLOYMENT.md#your-own-relay-with-coturn)
has the configuration.

Everyone in the call gets a tile, camera or not, in a grid that keeps its shape
and its height as people arrive. A share takes the stage and the other tiles
move to a strip beside it. A green ring marks who is talking. The app tells the
others when you mute, so a quiet person and a muted one do not look the same.

**Voice & video** in account settings picks the microphone, speaker and camera,
and sets noise suppression to Strong, Standard or Off. With **Echo
cancellation** and **Automatic volume** off and noise suppression on Strong or
Off, the desktop app on Windows opens the microphone itself, the way Discord and
other apps do. Sound effects set up in Windows, such as Equalizer APO or a
microphone maker's noise removal, then reach the call. A device the app cannot
open falls back to the browser, and the call log says which of the two opened it.
`OWNBASE_SYSTEM_MICROPHONE=0` leaves every microphone to the browser. The first huddle on a
device with more than one microphone or camera asks which to use. Each person in
a call has their own volume control. When a call stays on **Connecting…** for 15
seconds, the huddle bar says so and links to a call log that names the cause.

### Friends

Open **Friends** in the sidebar to find workspace members, send requests, accept
or decline them, and see friends' presence. Profiles also have an **Add friend**
action. A friendship is stored on this server, and only the two people in it can
see it. Accounts and friends are not shared between workspace servers.

### Slack-compatible integrations

Admins create apps under **Apps and integrations**. Each app gets a bot user, a
`xoxb-` token and any number of incoming webhooks. Both speak Slack's shapes, so
most existing integrations work once you change the URL:

```sh
# Incoming webhook: text, Block Kit, or legacy payload=<json> form posts
curl -X POST http://your-server:8543/hooks/<token> \
  -H 'content-type: application/json' \
  -d '{"text":"build 412 is green"}'

# Web API
curl -X POST http://your-server:8543/api/chat.postMessage \
  -H "authorization: Bearer xoxb-..." \
  -H 'content-type: application/json' \
  -d '{"channel":"#general","text":"deploy finished"}'
```

`chat.postMessage` accepts a channel id or `#name`, supports `thread_ts`, and
replies with Slack's `{ok, channel, ts}`, or `{ok:false, error}` on failure.
`auth.test`, `views.open`, `views.push` and `views.update` are there too. The
tests run Slack's own Web API SDK against this server. They cover its
form-encoded calls, its error handling, and the `auth.test` call Bolt makes
before it will start.

Each app has Slack's scopes, chosen when it is made and changeable on its card:
`chat:write` to post, `chat:write.public` to post where its bot was not added,
and reading scopes such as `channels:history` or `reactions:read` that decide
which events it is sent. A method its scopes do not reach answers Slack's
`missing_scope`. Apps from before scopes, and apps made through the API without
a list, keep every scope.

[packages/server/openapi.json](packages/server/openapi.json) describes every REST
route under `/api/`, generated from the schemas the server validates requests
with, and CI fails when it is out of date.

[docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) is the full contract. It lists every
supported method and field, each event and what it becomes, and each place this
server differs from Slack.

The server flattens Block Kit payloads to text instead of rejecting them, so a
message written for Slack still reads sensibly. It draws the buttons in an
`actions` block as buttons.

Apps can also respond to what people do:

- **Slash commands.** Register `/deploy` against a URL. Typing it posts Slack's
  form body, with `command`, `text`, `channel_id`, `user_id`, `response_url` and
  `trigger_id`, and renders the reply. `response_type: "in_channel"` posts to
  everyone, and anything else stays private to whoever typed it. The
  `response_url` accepts late replies for 30 minutes and five uses, so a slow
  job can answer when it finishes. `/shrug` and `/me` are built in, and so are
  the app's own `/poll`, `/away`, `/active`, `/status`, `/topic`, `/invite`,
  `/leave`, `/mute` and `/unmute`. No app can take those names.
- **Event subscriptions.** Point a URL at the workspace and matching events
  arrive as `{type: "event_callback", event: {...}}`, with OwnBase's own event
  alongside Slack's shape. The URL has to echo a `url_verification` challenge
  before the server accepts it. An app receives events only from channels its
  bot has been added to, and only those its scopes let it read. It is never
  sent its own bot's actions, which is the loop every chat integration otherwise
  causes. The server queues each delivery with its event, retries in order after
  failures or restarts, and reports the outcome in Apps and integrations.
  Receivers should deduplicate by `event_id`, because a crash after their HTTP
  success can deliver the same event again.
- **Interactive buttons.** Give the app an interactivity request URL and its
  buttons become live. A press posts Slack's `block_actions` payload, which
  carries the pressed `action_id` and `value`, who pressed it, where, and a
  `response_url`. The server renders the reply. Answering `replace_original`
  rewrites the message the button sits on and takes the buttons with it, which
  is how _Approve_ becomes _Approved, shipping 412_. `delete_original` removes
  the message. Anything else answers privately to whoever pressed, or in the
  channel with `response_type: "in_channel"`.

  The server ignores a button's `url` unless it is `http` or `https`, so a
  message cannot hand someone a `javascript:` link to click.

- **Modals.** A button press or a slash command hands the app a `trigger_id`.
  `views.open` turns that into a form in front of the person who pressed, and
  nobody else. Submitting posts Slack's `view_submission` with
  `view.state.values`, `callback_id` and `private_metadata`. An app can answer
  `response_action: "errors"` to send the person back to a field with a reason,
  or `update`, `push` and `clear` to change the form, stack another on it, or
  close them all. A trigger opens one form, expires in three minutes, and
  belongs to the app it was issued to. `views.update` changes an open form
  without one, so an app can show "Loading" at once and the form when it has it.

  Forms carry text inputs, selects of one or several (from options, people,
  conversations or channels), checkboxes, radio buttons, and date and time
  pickers. The server checks every answer against its field before the app
  hears of it. It drops any other input instead of drawing a control that does
  nothing, and refuses a view that lost all its inputs that way. A form that
  silently lost its questions is worse than no form.

The server signs everything it sends an app the way Slack does, with
`v0=HMAC-SHA256(v0:timestamp:body)` under the app's signing secret. The
signature goes out as both `x-slack-signature` and `x-ownbase-signature`, so a
verifier written for Slack works unchanged.

### Outbound requests

Slash commands, event subscriptions, buttons and modals all make the server call
an address an admin typed. That server usually sits on the same network as a
router page, a NAS, or a cloud metadata endpoint. So the server checks every
address against the private ranges before connecting, and it runs the check
inside the socket's own DNS lookup. DNS rebinding, where a name resolves public
once and private a moment later, still cannot get through. The server does not
follow redirects, since a redirect is how a vetted host would hand over a
private one.

Bots hosted on the LAN are a reasonable thing to want, so this is a default
rather than a rule. `--allow-private-hooks` turns it off for addresses an admin
sets up. Link previews and browser push addresses, which any member or guest can
supply, stay public-only whatever it says.

## Running the workspace

**People** in the sidebar lists everyone with an account, what they can do, and
when they were last seen. The owner and admins see it. Deactivate someone who
leaves. That revokes their sessions, disconnects the app they have open and
drops it back to the join screen, and stops them signing in again. Their
messages stay where they are, because the rest of the conversation still needs
them. The server holds anything they had queued to send later, so nothing posts
in the name of someone who no longer has access. Reactivating undoes all of it.
Apps are in the same list. Deactivating one silences its token and its webhooks
without deleting the app or losing its configuration.

Roles are deliberately blunt. An admin can promote and remove members. Only the
owner can change another admin, no admin can change the owner's account, and
nobody can change their own role. A workspace cannot be lost to an argument
between two admins, or to a misclick. The owner can hand the workspace to
someone else from People, and stays on as an admin.

The owner can download the whole workspace as one `.zip` from **Workspace
settings → General → Download a copy**, without access to the server.
`ownbase-server restore --from <zip>` puts it back. The copy holds every
message, file and account and the secrets apps use, so keep it as safe as the
server.

`ownbase-server import-slack` makes a new workspace from the export Slack gives
you, with its people, channels, messages, threads, reactions and pins. `export`
writes a workspace out in Slack's export format. See
[Moving in from Slack](docs/DEPLOYMENT.md#moving-in-from-slack) and
[Taking your data out](docs/DEPLOYMENT.md#taking-your-data-out).

## Enterprise edition

**None of these features can be turned on yet.** No license key can be issued
yet: this build trusts no license signing key (`TRUSTED_LICENSE_KEYS` in
[`ee/src/keys.ts`](ee/src/keys.ts) is empty), so every build, including the
published releases and images, runs as the free edition. What follows describes
the code as it will work once a key is published.

The code in [`ee/`](ee/README.md) adds paid features to the same server. It is
source-available under its own license, not MIT, and the MIT core never imports
it. The server bundle includes it. Without a license key it runs as the free
edition, flag for flag, and chat, sign-in and joining never depend on a license.

```sh
ownbase-server --data ./data --license ./acme.license
```

See [An Enterprise license](docs/DEPLOYMENT.md#an-enterprise-license).

**Single sign-on.** A license with `sso` lets the owner sign people in through
an OpenID Connect provider such as Okta, Microsoft Entra ID, Google Workspace or
Keycloak. The owner sets it up in Workspace settings, under Sign-in, and the
sign-in screen gets a **Sign in with** button. Nobody is matched to an account
by email address, not even one confirmed in Account settings, so each person
links their provider account once, in Account settings under Security. The owner
can let the provider create accounts for verified addresses at chosen domains.
The owner can also require single sign-on, after which only the owner signs in
with a password. The desktop app signs in through the
system's browser. See [Single sign-on](docs/DEPLOYMENT.md#single-sign-on).
The same feature covers SAML 2.0, for providers set up that way, and both can be
on at once. See [Single sign-on with SAML](docs/DEPLOYMENT.md#single-sign-on-with-saml).

**SCIM provisioning.** A license with `scim` lets the company's identity provider
add people over SCIM 2.0, keep their names current, and deactivate them when
they leave. Nobody is deleted, so their messages stay. See
[SCIM provisioning](docs/DEPLOYMENT.md#scim-provisioning).

**Compliance.** A license with `compliance` gives the owner legal hold on people
and channels, an export of a range of days as a zip, and the administrative
record sent to a webhook or syslog as it is written. See
[Compliance](docs/DEPLOYMENT.md#compliance-legal-hold-export-and-sending-the-record).

## The interface

The layout follows Discord's 2025 desktop app. One app background holds a rail
of workspaces and the channel list with folding categories. The conversation is
an inset pane with a rounded corner. Workspace icons are round, turn to rounded
squares when chosen, and carry Discord's pills. A panel for you floats at the
foot of the sidebar, and people have profile cards. Menus are split by what they
concern, the workspace's name or your own.

There are two graphite themes, Onyx and White, and the app starts on whichever
the device prefers. Chaicode orange is OwnBase's own accent, kept on purpose, for
the one primary action in a view, and red badges mark what names you. Both
themes are generated in OKLCH from a few inputs in
`scripts/generate-palette.mjs`: one graphite hue for surfaces and text, the
orange, a hue for each other meaning, and where each colour sits between black
and white. Every text colour reads at 4.5:1 or better on every surface, and a
test checks it. The type is Onest and Geist Mono, both
bundled, so a LAN workspace renders the same offline. The icons are drawn line
icons. Motion is quick and respects reduced-motion settings. Controls work from
the keyboard, and a narrow window gets its own navigation.

The live timeline is capped. It follows new messages without growing
indefinitely and, while short, sits on the composer.

## Development

A pnpm monorepo on Node 24+ and pnpm 10:

```sh
pnpm install
pnpm --filter @ownbase/server dev      # workspace server on :8543
pnpm --filter @ownbase/desktop dev     # Electron app
pnpm test                               # unit tests in every package
pnpm typecheck
```

| package                | what it is                                               |
| ---------------------- | -------------------------------------------------------- |
| `packages/protocol`    | Shared types: entities, WS events, REST schemas (zod)    |
| `packages/server`      | Workspace server: Fastify, ws and `node:sqlite`, pure JS |
| `packages/client-core` | Client SDK: REST, resilient WS, local replica (zustand)  |
| `packages/ui`          | React UI shared by desktop and web                       |
| `apps/desktop`         | Electron app (electron-vite, React 19, Tailwind 4)       |
| `apps/web`             | Browser client, served by the server itself              |
| `apps/server-cli`      | Bundles the server into one runnable file                |
| `ee`                   | Enterprise edition: license keys, SSO, SCIM, compliance  |
| `ee/cloud`             | `ownbase-cloud`, the control plane for hosted workspaces |

The [project atlas](https://dl.ownbase.site/atlas/index.html) is one HTML file that
covers every tracked file, the architecture and flows, implemented improvements,
measured optimizations and open findings. Open it, or save it to read offline.
`pnpm visualizer:build` makes a local copy at `docs/PROJECT-VISUALIZER.html`,
which git ignores, and `pnpm visualizer:serve` serves it. The
[atlas guide](docs/visualizer/README.md) has the rest.

### How sync works

Every mutation appends to a per-workspace event log with a monotonic `seq` and
fans out over WebSocket. Clients keep a local replica and render from it. Sends
are optimistic and reconciled by nonce. On reconnect a client replays everything
after its last `seq`, so one that dropped off Wi-Fi or went to sleep catches up
on what it missed.

File transfers stream through the server. A channel keeps a bounded window of
messages in memory however far back you scroll, and the client evicts idle
attachment blobs. Password derivations run off the main event loop with bounded
concurrency.

### How huddles connect

The offerer creates three media slots, for microphone, camera and screen. The
answerer adopts those slots from the offer. Creating slots independently on both
ends can produce duplicate transceivers and one-way audio in Chromium. Camera
and screen changes reuse the negotiated slots without a new offer. Real-browser
tests check audio packets in both directions and decoded camera frames.

Each peer states what it is sending over the same signalling channel. The
connection cannot say. A receiver's track reports itself unmuted once the
transport is up, whether or not a frame has ever arrived. Measured in Chrome, a
silent slot showed an unmuted track and 0 bytes. Inferring from the track would
show everyone a black rectangle for a camera nobody switched on.

The speaking ring reads the audio level the browser already parses out of each
incoming packet. A Web Audio graph per participant would do the same job, and in
a six-person call you would feel it.

### Installers and tests

```sh
pnpm build:win      # Windows installer
pnpm build:linux    # Linux AppImage and .deb, on Linux
pnpm test:desktop   # drives the packaged app
pnpm build
pnpm test:e2e       # browser scenarios against the built server
```

`pnpm build:win` writes the installer to `apps/desktop/release/`. Local builds
are unsigned unless you configure a signing certificate. The browser scenarios need
`pnpm exec playwright install chromium webkit firefox` once (`--project=chromium`
runs the Chromium scenarios alone). CI covers the server, the browser client,
Docker, the Windows app and the Linux app, in parallel jobs that take about four
minutes. On Linux, run the packaged app's tests under a display, for example
`xvfb-run pnpm test:desktop --grep "packaged Linux app"`.
[CI duration and caching](docs/CI.md) has the build reuse, the installer
selection and the measured times.

The app icon is a pixel drawing in `scripts/icon-art.mjs`. After changing it, run
`node scripts/generate-palette.mjs` to rewrite the SVGs, then install Playwright's
Chromium and run `node scripts/generate-icons.mjs` for the desktop and home-screen
icons. Normal packaging uses the checked-in assets and does not need this step.

## Roadmap

- **Done lately.** Browser notifications while OwnBase is closed, moving in from
  Slack and taking a workspace out in Slack's format, a Windows app that updates
  itself, encrypted backups, search in Chinese, Japanese, Korean and Thai, a
  tested container image for amd64 and arm64, [the docs site](https://docs.ownbase.site/),
  SCIM, SAML and compliance tools in the Enterprise edition, a Linux desktop app
  (an AppImage that updates itself and a `.deb`), and email through your own
  SMTP account for invites, confirmed addresses and new passwords.
- **Later.** The interface in other languages, an SFU for larger huddles,
  optional Postgres for the database and S3 for files, signed builds, and email
  from a workspace the desktop app hosts.

[Current boundaries](docs/DEPLOYMENT.md#current-boundaries) lists what is missing
today.

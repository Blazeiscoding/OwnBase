# Running a workspace

This guide is for the owner and admins of an OwnBase workspace. It covers roles,
the settings only you can change, bringing people in, keeping conversations in
order, and what you control about apps, GIFs and history. Running the server
itself is in [Hosting OwnBase](DEPLOYMENT.md), and apps are in the
[Integration API contract](INTEGRATIONS.md).

The server checks every rule described here. When the app hides a button from
someone, it is because the server would refuse the request anyway.

## Roles

A workspace has one owner. Everyone else is an admin, a member or a guest. Apps
have a bot user that shows as **app** in People and has no role.

![Four nested boxes. A guest has public channels. A member adds private channels and direct messages. An admin adds settings, people and moderation. The owner adds managing admins, transferring ownership and downloading a copy.](diagrams/roles.svg)

Each role can do everything the one inside it can, and more:

| What                                                     | Owner | Admin | Member         | Guest          |
| -------------------------------------------------------- | ----- | ----- | -------------- | -------------- |
| Read and post in public channels                         | Yes   | Yes   | Yes            | Yes            |
| Private channels and direct messages                     | Yes   | Yes   | Yes            | No             |
| Create public or private channels                        | Yes   | Yes   | Can be limited | No             |
| Use @channel, @here and @everyone                        | Yes   | Yes   | Can be limited | Can be limited |
| Invite people to the workspace                           | Yes   | Yes   | When allowed   | No             |
| Add custom emoji                                         | Yes   | Yes   | Can be limited | No             |
| Delete anyone's message                                  | Yes   | Yes   | No             | No             |
| Workspace settings, People, Groups, Reported messages    | Yes   | Yes   | No             | No             |
| Apps and integrations                                    | Yes   | Yes   | No             | No             |
| Time out members and guests                              | Yes   | Yes   | No             | No             |
| Change, reset or deactivate an admin                     | Yes   | No    | No             | No             |
| Transfer ownership, download a copy, Sign-in, Compliance | Yes   | No    | No             | No             |
| Can be timed out                                         | No    | No    | Yes            | Yes            |

"Can be limited" means the owner or an admin can keep it to admins
in [Workspace permissions](#workspace-permissions). "When allowed" means a
member needs their own permission from People as well; see
[Letting members invite](#letting-members-invite).

Admins do not see private channels or direct messages they are not in. The one
exception is a reported message. The report shows it to admins, wherever it was
posted.

A guest joins with a name only, stays for 24 hours and sees public channels.
The full list of what guests can and cannot do is in
[Guests](DEPLOYMENT.md#guests).

### Channel managers

Each public or private channel also has people who manage it: the person who
made it, while they are still in it, and anyone they or an admin make a
manager. To make one, open the channel's name, go to **Members**, open the
person's menu and choose **Make channel manager**. Only members can be made
managers, not admins or guests.

Managers can edit, rename and archive the channel, remove members, and set
[Who can post and Slowmode](#announcement-channels-and-slowmode). They cannot
make anyone else a manager. Workspace owners and admins can do all of this in
any channel they can see.

### Where the admin tools are

Open the workspace's name at the top of the sidebar. Owners and admins see:

- **Invite people**
- **People**
- **Groups**
- **Reported messages**, with a count such as "2 waiting" when reports are open
- **Apps and integrations**
- **Workspace settings**
- **Manage hosting**, in the desktop app on the computer that hosts the
  workspace

Members see **Invite people** only when they may invite. You can also find
these in the command palette.

### Confirming it's you

More than 10 minutes after signing in, OwnBase asks for your password before a
change that could do harm in someone else's hands, such as at a computer you
left unlocked. With two-step sign-in on, it asks for a code from your
authenticator app too, or one of your recovery codes. It asks in a small window
over what you were doing, then makes the change and doesn't ask again for 10
minutes. **Cancel** leaves everything as it was.

It asks before:

- any change in **Workspace settings**, testing the GIF or AI service, and
  downloading a copy;
- changing someone's role, deactivating or reactivating them, resetting their
  password or two-step sign-in, and transferring ownership;
- creating or deleting an app, and changing its scopes, secrets, webhooks,
  commands, subscriptions or addresses;
- sharing a channel with another workspace, and accepting one;
- deactivating the author of a reported message;
- linking or unlinking your own account to single sign-on, in **Account
  settings**.

Everyday work never asks: inviting people, time outs, dismissing reports and
removing reported messages, deleting messages, user groups, and stopping a
shared channel.

Each device is asked on its own, and all of them are asked again after the
server restarts or you change your password.

If your workspace [requires single sign-on](DEPLOYMENT.md#single-sign-on),
admins have no password to give. The window offers **Sign in with** your
provider **again** instead, which opens the workspace afresh, so anything you
typed and did not save is lost. The owner can use either. An admin whose account
is not linked to the provider yet links it first, in **Account settings**, under
**Security**, and isn't asked to confirm for that.

## Workspace settings

**Workspace settings** has these tabs: **General**, **Who can join**,
**Permissions**, **Message rules**, **Welcome**, **GIFs**, **AI**, **Shared
channels** and **Storage**. The owner also sees **Experimental**, and the
owner of a workspace with an Enterprise license also sees **Sign-in** and
**Compliance**. Choices save the
moment you make them, and the window says "Saved". The name, the welcome
message, the GIF settings and the AI settings are typed, so they have a **Save**
button.

[Recent changes](#recent-changes) records every change on these tabs.

### General

- **Workspace icon.** **Upload icon** takes a PNG, JPEG or WebP picture and
  crops it to a square. It shows next to the workspace's name in the sidebar
  and on the screen where people join. **Remove** goes back to the workspace's
  initials.
- **Workspace name.** From 1 to 80 characters on one line. Everyone in the
  workspace sees it, and so do people about to join. If another admin renames
  the workspace while you are typing, **Save** tells you and asks you to save
  again.
- **Link previews.** **Show a preview of web pages linked in messages** is on
  by default. The server fetches each page, so nobody's device contacts the
  site. Turning it off stops previews on new messages; previews already shown
  stay. See [Link previews](DEPLOYMENT.md#link-previews) for what the server
  fetches.
- **Custom emoji.** **Only admins can add custom emoji**, and **Manage custom
  emoji**. See [Custom emoji](#custom-emoji).
- **Plan.** Shown only when the host set how many members the workspace's plan
  includes. See [A plan's members](DEPLOYMENT.md#a-plans-members).
- **Download a copy.** Owner only. See
  [History, copies and backups](#history-copies-and-backups).

### Storage

The **Storage** tab shows how much room everyone's files take, the host's limit,
how much is left and the largest file the server takes. Only the owner and
admins see these numbers. Members see their own files in **Account settings →
Your uploads**. When the workspace has used 80% of its limit, Your uploads says
it is almost out of room, without the numbers.

### Experimental

Owner only. Features still being tried out, each off until the owner turns it
on. A later version may change or remove any of them.

- **Faster database writes.** The database waits for the disk only now and
  then, rather than at every change, so messages and other changes save
  faster, most of all when many arrive at once. If the computer running the
  workspace loses power or its system crashes, the most recent changes can be
  lost, such as the last few messages sent. The workspace's database is never
  damaged by it, and quitting the desktop app or stopping the server the usual
  way loses nothing. It takes effect at once and stays on through restarts.
  (In SQLite's terms: `synchronous = NORMAL` in place of `FULL`, under the
  write-ahead log.)

### Sign-in and Compliance

These two tabs appear for the owner when the server has an Enterprise license.
**Sign-in** sets up single sign-on and SCIM, and **Compliance** holds legal
hold, compliance export and sending the record. They are described in
[Single sign-on](DEPLOYMENT.md#single-sign-on),
[SCIM provisioning](DEPLOYMENT.md#scim-provisioning) and
[Compliance](DEPLOYMENT.md#compliance-legal-hold-export-and-sending-the-record).

## Bringing people in

Two things decide who gets in: the workspace's rule for who can join, and the
invites you hand out.

### Who can join

**Workspace settings → Who can join** has three choices. Your choice applies
right away, and people already in the workspace stay.

- **People with an invite.** New people need an invite link or code to create
  an account. Owners and admins make invites, and so can members they allow.
- **Anyone who creates an account.** Anyone with a link to the workspace can
  create an account and join. No invite needed.
- **Anyone, guests included.** People can also join as a guest with only a
  name. Guests can still create an account later.

Moving away from **Anyone, guests included** while guests are signed in asks
**Sign every guest out?** first. **Sign guests out** ends every guest's session
at once. Their messages stay.

If you host the workspace in the desktop app, **Manage hosting** also chooses
who can join through a public link, and shows this same setting while the link
is open. See [Open and share the desktop workspace](DEPLOYMENT.md#open-and-share-the-desktop-workspace)
and [Who may join](DEPLOYMENT.md#who-may-join) for how this works with server
flags.

There is no approval step. Someone who meets the rule joins straight away, so
use **People with an invite** if you want to decide who comes in.

### The invite link

**Invite people** opens with an invite link ready to copy. It reuses a link you
made earlier that still works, or makes a new one that lasts 7 days for any
number of people.

- **Copy link** copies a link that opens the workspace in a browser with the
  invite filled in. A QR code beside it carries the same link to a phone.
- **Invite code**, with **Copy code**, is the code on its own, for someone who
  already has the address.
- **Desktop app link** opens the workspace in the desktop app.
- **Server address** is the address people need when they type it in
  themselves.
- **Change** makes a new link. **Expires after** offers 1 hour, 1 day, 7
  days, 30 days or Never. **Number of uses** offers No limit, 1, 5, 10, 25 or 100. Press **Make a new link**.

The dialog warns you when a link only works on your computer or your network,
and points to Manage hosting when the desktop app can share the workspace on
the internet.

### Sending an invite by email

When the server has an email account set up, the dialog also has **Send an
invite by email**. Each address gets an invite of its own that works once, for
7 days. Setting up email is in [Email](DEPLOYMENT.md#email).

### Invite codes

Below the link, **Invite codes** lists the codes. An admin sees every code, and
a member sees only their own. Each code shows how often it was used and one of
these states: **Active**, **Expired**, **Used up**, **Revoked**, **Creator
deactivated** or **Creator can no longer invite**.

**Revoke** stops a code letting anyone else in. Its creator or an admin can
revoke it. A revoked code stays in the list. The rules for paused codes are in
[Invites](DEPLOYMENT.md#invites).

### Letting members invite

Owners and admins can always invite. A member needs two things:

1. In **People**, open the member's menu and choose **Let them invite
   people**. Their row then says "Member · can invite". **Stop them inviting
   people** takes it back.
2. **Workspace settings → Permissions → Invite people to the workspace** is set
   to **Everyone**, which is how a workspace starts.

With **Owners and admins** chosen there, no member can invite, whatever People
says, and the links members already made stop working until you choose
**Everyone** again. Guests and apps never invite.

## Workspace permissions

**Workspace settings → Permissions** decides who can do four things. Each one is
**Everyone** or **Owners and admins**, and every workspace starts with
**Everyone** for all four. Owners and admins can always do them.

- **Create public channels.** Guests never can.
- **Create private channels.** Guests never can.
- **Use @channel and @here.** This also covers @everyone. With **Owners and
  admins**, the server refuses a message from anyone else that uses one of them,
  and the person sees why. It refuses an edit that adds
  one the same way. In a direct message these words notify nobody, so they always
  pass. With **Everyone**, guests may use them too.
- **Invite people to the workspace.** See [Letting members invite](#letting-members-invite).

Apps are not held to these. You choose which apps the workspace has.

## Managing people

**People** lists everyone by name. Its search box says **Search by name or
handle**. Each row shows the person's role, "active now" or when they were
last seen, and a time out if they have one. Deactivated accounts are hidden
until you press the **Show … deactivated accounts** link under the list, which
gives their number.

Each person's menu offers what you may do to them:

- **Make admin** or **Make member**
- **Let them invite people** or **Stop them inviting people**, for members
- **Reset password**
- **Reset two-step sign-in**, when they use two-step sign-in
- **Transfer ownership**, for the owner only
- **Time out** or **End time out**, for members and guests; see
  [Time outs](#time-outs)
- **Deactivate** or **Reactivate**

The server holds these rules:

- Nobody changes their own account from People.
- Nobody changes the owner's account from People.
- Only the owner can change another admin's role, reset their password or
  deactivate them. An admin can make a member an admin.
- A guest cannot be made a member or given a password. A guest can create an
  account from the workspace menu while the workspace lets people create
  accounts without an invite. Admins can time out or deactivate a guest.
- An app's bot user can only be deactivated.

### Resetting a password

**Reset password** replaces the person's password and signs them out on every
device. A temporary password appears once, with **Copy password**. Share it
privately. OwnBase does not save it, and only **Done** closes the panel.

If the person added an email address and the server sends email, they can
reset it themselves with **Forgot your password?** on the sign-in screen. If
the server sends no email, the sign-in screen tells them to ask an admin to
reset it in People. An owner who cannot sign in has nobody above them to ask:
see `ownbase-server recover` under [Transferring ownership](#transferring-ownership).

**Reset two-step sign-in** is for someone who lost their phone and their
recovery codes. They sign in with only their password until they set it up
again, and their devices stay signed in. Make sure the request comes from them.

### Deactivating someone

**Deactivate** asks first, then signs the person out on every device. They
cannot sign back in until an admin chooses **Reactivate**. Their messages stay,
so conversations still make sense. Invite codes they made stop working while
they are deactivated.

There is no way to delete an account. Deactivating is how someone leaves.

### Transferring ownership

The owner chooses **Transfer ownership** on another person's menu and types
that person's handle to confirm. The new owner must be an active member or
admin, not a guest or an app. You become an admin. Only the new owner can
transfer ownership again.

If the owner loses access to their account, someone with access to the server
can run `ownbase-server recover` there while the server is stopped. Recent
changes shows it as done by the host.

## Time outs

A time out stops someone from taking part for a while without removing them. An
owner or admin chooses **Time out** on a member's or guest's menu in People,
then picks **How long**:

- 1 hour
- 1 day
- 1 week

**Reason (optional)** takes up to 300 characters. Owners, admins and apps cannot
be timed out.

While it lasts, the person:

- can still read everything they could before;
- cannot post in channels or threads, edit their messages, or schedule a
  message;
- can still write in a direct message whose other people are all owners or
  admins, so they can ask about it;
- cannot add reactions, or pin and unpin messages;
- cannot start or join a call.

They see when the time out ends, and your reason if you gave one.

A time out does not take someone out of a call they are already in. It only
stops them starting or joining one.

It ends by itself at its time. To end it early, choose **End time out**.
[Recent changes](#recent-changes) records both the time out and its early end.

## Announcement channels and slowmode

Both settings are on a channel's **About** tab, which opens from the channel's
name. Only people who manage the channel see them: its creator and managers,
and workspace owners and admins. They are not offered in an archived channel.

### Who can post

**Who can post** is **Everyone** or **Channel managers and admins**. The second
makes it an announcement channel:

- Only the channel's creator and managers, and workspace owners and admins,
  post in its timeline.
- Everyone else can still react and reply in threads. A reply also sent to
  the channel counts as posting there, and the server refuses it. So does
  editing a message they posted in the timeline before.
- Only the people who post in its timeline pin and unpin its messages.
- Apps that were added to the channel can post.

Members see the rule on the channel's **About** tab: "Channel managers and
admins. Everyone can reply in threads."

### Slowmode

**Slowmode** makes each person wait between messages. The choices are **Off**,
**5 s**, **30 s**, **1 min**, **5 min**, **15 min** and **1 h**. The **About**
tab then says, for example, "One message every 5 minutes."

- The wait counts per person. The channel's timeline has one window, and each
  thread has its own.
- A reply also sent to the channel waits for both its thread and the channel.
- Voice messages and GIFs are messages, so they wait too. Edits do not wait,
  but count toward the sender's limit on how many messages they send.
- The channel's creator and managers, and workspace owners and admins, do not
  wait. Apps do not wait.
- A scheduled message goes at its time, but counts toward the sender's next
  wait.

Someone who has to wait keeps what they typed in the message box and sees how
long is left. [Recent changes](#recent-changes) records
each change to slowmode.

## Reported messages

Anyone who can read a message, except its author, can report it with **Report
message…** in the message's menu. They choose **Spam**, **Harassment or
bullying**, **Inappropriate or offensive** or **Something else**, and can add a
note of up to 500 characters. The author is not told.
Guests can report too.

Owners and admins see open reports under **Reported messages** in the workspace
menu. Each one shows the message, where it was posted, and who reported it and
why, even in a conversation you are not in. If its author deleted it, it says
so. You can:

- **Dismiss** closes the report and leaves the message.
- **Remove message** removes it for everyone, along with the replies in its
  thread.
- **Remove and deactivate**, followed by the author's name, removes the message
  and deactivates the author. When the message is already gone, this is
  **Deactivate** and the name. Deactivating follows the rules in
  [Managing people](#managing-people), so only the owner can deactivate an
  admin.

Settling a report closes every open report of the same message. Recent changes
records what was done and to whom, never what the message said.

## Welcome message and Getting started

### Welcome message

**Workspace settings → Welcome** sets a direct message that each new member
gets once. It is off until you turn it on.

1. Tick **Send each new member a welcome message**.
2. Write it in **Message**. Format it as you would any message. Write
   `#general` to link a channel.
3. Check **Preview**, then press **Save**.

The message comes from an account named after the workspace. Someone who joins
gets it when they create their account. Someone added by single sign-on or SCIM gets
it the first time they sign in. Guests do not get one. Turning it off keeps the
words for next time.

### Getting started

A short **Getting started** list shows above the channels. You do not set it
up, and guests do not see it.

- The owner's list asks them to create a channel, invite someone, turn on
  notifications and try a huddle. While the workspace still has the name "My
  Workspace", it asks them to name it first.
- It also asks the owner to turn on backups, and ticks that off once they are
  on. In the desktop app that hosts the workspace, it opens **Backups** in
  Manage hosting. For a server, it links to backups on a schedule and ticks once
  the server takes them. Viewed from another device, a workspace the desktop
  app hosts leaves this step out, since only that app knows its backups.
- Admins and members get a list for joining: add a profile picture, turn on
  notifications, say hello in #general and look through channels. In a
  browser, it also offers the desktop app.

Each person can put it away with **Hide**.

## Groups and custom emoji

### User groups

A user group gives several people one handle, such as `@design`, so anyone can
mention them all at once. Owners and admins manage groups from **Groups** in the
workspace menu, or **Make a group** and **Manage groups** at the foot of People.

**New group** asks for:

- **Name**, such as Design.
- **Handle**, the word people type after @. OwnBase fills it in from the name
  until you type one. It takes 2 to 32 lowercase letters, digits, dots, dashes
  or underscores, and starts with a letter or digit. People and groups share one set of handles.
- **Description**, optional, shown beside its name.
- **Add people**, to choose who is in it.

Press **Make group**. Each group's menu has **Edit group** and **Delete group**.
Deleting one leaves "@design" in old messages as words, and mentioning it
notifies nobody from then on. Who a group mention notifies is in
[User groups](DEPLOYMENT.md#user-groups).

### Custom emoji

**Custom emoji** opens from **Manage custom emoji** in Workspace settings, or
from the emoji picker. Any member can add emoji, unless **Only admins can add
custom emoji** is ticked under **Workspace settings → General**. Guests can use
custom emoji but never add them.

- A picture can be PNG, GIF, WebP or JPEG. It is at most 256 pixels a side and
  256 KB. The app shrinks a larger still picture for you and keeps it as PNG.
  A GIF that is too large has to be made smaller first, or it stops moving.
- A name has 1 to 32 lowercase letters, digits, dashes or underscores.
- A workspace holds up to 1,000 custom emoji.

Whoever added an emoji can remove it, and so can owners and admins. Messages
and reactions that used it then show `:name:` as text, and there is no undo.
[Recent changes](#recent-changes) records emoji added and removed.

## GIFs

GIFs are off until an owner or admin sets them up in **Workspace settings →
GIFs**. Choose a **Provider**:

- **Off**, the default. Nobody can search for or send GIFs. GIFs already sent
  stay.
- **GIPHY**, with a key from developers.giphy.com.
- **KLIPY**, with a key from partner.klipy.com.
- **Tenor-compatible service**, such as Gifbox or one you host. Enter its
  **Service address** up to and including `/v2`, and its **Key**.

Then:

- **Where searches run** appears for GIPHY and KLIPY. **Each person's app**
  follows their terms. Each app searches the provider itself, so the provider
  sees each person's address, and members can see the key. Give the provider a key
  you use for nothing else. **This server only** keeps the key and people's
  addresses on the server, but goes against GIPHY's and KLIPY's terms, and they
  may limit or block the key.
- **Content rating** is the most a GIF can be rated: **G**, **PG** or
  **PG-13**.
- **How pictures load** appears for a Tenor-compatible service: **Through this
  server** or **Straight from the service**.
- **Test** runs one search and says whether it worked.

![Two paths. Each person's app, the default: the member's app holds the key and searches GIPHY or KLIPY from the member's own address. This server only: the member's app asks the server, which holds the key and searches GIPHY or KLIPY from the server's address.](diagrams/gif-search.svg)

Press **Save**. The settings never show a saved key, only that one is saved.
Recent changes records each change, without the key. The details of
each provider are in [GIFs](INTEGRATIONS.md#gifs) and
[Where searches run](INTEGRATIONS.md#where-searches-run).

## AI

AI is off until an owner or admin turns it on in **Workspace settings → AI**. It
uses a model you choose, on any server that answers as OpenAI's chat API does:
Ollama or another model on the server's own machine or network, or a service
such as OpenAI. Nothing is sent to the model until someone asks for something.

1. Choose **On**.
2. Enter the **Address** up to and including `/v1`, such as
   `http://localhost:11434/v1` for Ollama on the same machine, or
   `https://api.openai.com/v1`.
3. Enter the **Model** as that server names it, such as `llama3.2` or
   `gpt-6-luna`. If a service retires the model you chose, people are told so when
   they ask for something; enter another here.
4. Enter a **Key** only if the server asks for one. It stays on the server and
   is never shown again; the tab only says that one is saved.
5. Press **Test**. It sends the model one short request and shows its reply, or
   says what went wrong. A model that is still loading gets a minute.
6. Under **What people can do**, choose **Summaries**, **Translation** or both,
   and press **Save**.

Then everyone in the workspace, guests included, can use what you turned on:

- **Summaries.** **Summarise thread** in a thread's **⋯ Thread options** menu,
  and **Summarise unread** in a conversation's **⋯** menu, or **Summarise
  recent** when nothing is unread. A summary is a few points
  with numbers that jump to the messages they came from. It covers only
  messages the person can read now, and is shown to them alone. Nothing is
  posted.
- **Translation.** **Translate** in someone else's message's **More actions**
  menu shows it in the
  reader's language, to them alone, marked as translated by the workspace's AI.

**Call notes** are a third feature. Under **Call notes**, enter a
**Transcription address**, a server that writes down speech as OpenAI's audio
API does (OpenAI itself, or one you run, such as faster-whisper or Speaches),
and its **Transcription model**, such as `gpt-transcribe`. Leave the address empty to
keep call notes off. Anyone in a call can then choose **Take notes** in the
call's **More call options** menu. Everyone in
the call is asked first, and only the voices of those who choose **Include me**
are written down; until someone chooses, nothing they say is sent. When the
notes stop, a summary with decisions and action items is posted in the call's
conversation, with the transcript attached as a text file. The key goes to the
transcription server only when it is on the same host as the chat model.

Each person can ask the model for 20 things, then two a minute, since a model
on a small machine can be busy with each request for a while. [Recent
changes](#recent-changes) records each change to these settings, without the
key. [AI](DEPLOYMENT.md#ai) in the hosting guide says exactly what is sent to
the model, and when, and [AI](INTEGRATIONS.md#ai) in the integrations guide
shows where each feature is in the app.

## Shared channels

You can share a channel with another OwnBase workspace, so people from both
work in it together. Each workspace keeps its own copy of the channel and its
own people. Both workspaces need a public address the other can reach, as
described in [Shared channels](DEPLOYMENT.md#shared-channels).

To share one of your channels:

1. Open the channel's details. On **About**, under **Share with another
   workspace**, press **Get a share code**.
2. Press **Copy code** and send it to an owner or admin of the other
   workspace. It works once, for seven days. **Make a new code** replaces it,
   and **Withdraw code** stops it working.

To join a channel another workspace shared:

1. Open **Workspace settings → Shared channels**.
2. Paste the code, choose the channel's **Name in this workspace**, and choose
   **Private** (only you at first) or **Public**.
3. Press **Join channel**. The channel appears in your sidebar, with the other
   workspace's people already in it.

In a shared channel:

- People from the other workspace show their workspace's name beside theirs.
  They are only in that channel: nobody can message them directly, add them
  to other channels or groups, or change their account. Their own workspace
  does that.
- Messages sent before sharing stay where they were.
- Calls and polls are turned off.
- Each workspace sets its own channel name, topic, managers, slowmode and
  posting rules, and they apply to its own people.
- Deleting a message from the other workspace removes it from your copy only.

**Workspace settings → Shared channels** lists every channel shared or offered,
with how each stands. If the other workspace cannot be reached, it says how
many changes are waiting and why, and keeps trying. **Stop sharing** ends it
for both workspaces. Both keep the messages they have.

## Apps and integrations

Only owners and admins open **Apps and integrations**. Members cannot create
apps, and guests cannot use apps or slash commands.

Under **Your apps**, type a name such as Deploy Bot to create one. Each app's
card then has:

- its **Bot token** and **Signing secret**;
- **Incoming webhooks**, one per channel;
- **What it may do**, the app's scopes;
- **How it receives** events;
- **Slash commands**, **Event subscriptions** and **Interactivity**.

Tokens, app-level tokens and webhook addresses show only once, so copy them
before you close the window. The signing secret stays hidden until you press
**Reveal** beside it, which asks you to confirm it's you, and the audit log
notes who looked. Deleting an app stops its tokens and webhooks at
once. What each part does is in
[Setting up an app](INTEGRATIONS.md#setting-up-an-app), and replacing a leaked
token is in [Replacing a leaked credential](DEPLOYMENT.md#replacing-a-leaked-credential).

The rules for people do not slow apps down. Workspace permissions, slowmode
and time outs do not apply to them, and an app added to an announcement
channel can post there. To stop an app, delete it, or deactivate its bot user
in People.

## History, copies and backups

### Deleting messages

Owners and admins can delete any message in a conversation they can read, from
the message's menu. Deleting the first message of a thread deletes every reply
in it. What the server removes, and what stays in backups, is in
[What deleting a message does](DEPLOYMENT.md#what-deleting-a-message-does).
Deleting a message this way is not recorded in Recent changes. Removing a
reported message is.

### Keeping less history

There is no setting in the app for how long messages are kept. The host sets it
on the server with `--retention-days`, and it is off by default. See
[Keeping less history](DEPLOYMENT.md#keeping-less-history).

### Download a copy

The owner can take the whole workspace away in one zip file from **Workspace
settings → General → Download a copy**. **Make a copy** starts it on the server.
It keeps going if you close the window. When it is ready, **Download** saves
it, and **Make a new copy** replaces it. The zip holds messages, channels,
people, files and settings, and also the secret keys apps use and everyone's
current sign-ins, so keep it somewhere safe. `restore --from` starts it on
another server. See
[A copy for the owner to download](DEPLOYMENT.md#a-copy-for-the-owner-to-download).

Admins do not see this section, and it does not appear on a server that cannot
make copies.

### Exports and backups

Slack-format exports, scheduled and encrypted backups, and moving in from Slack
all run on the server, by whoever hosts it:

- [Taking your data out](DEPLOYMENT.md#taking-your-data-out)
- [Backups, restore, updates](DEPLOYMENT.md#backups-restore-updates)
- [Backing up from the desktop](DEPLOYMENT.md#backing-up-from-the-desktop)
- [Moving in from Slack](DEPLOYMENT.md#moving-in-from-slack)

An attachment whose file has gone missing from the server's folder no longer
stops backups or **Download a copy**: the copy is made without it and lists it
as lost, and the server's log says how many and in which channels. Whoever
hosts the server can list them with `ownbase-server check-files`. Older
OwnBase versions refuse to restore such a copy, so restore it with this version
or later; see
[Attachments missing from the workspace folder](DEPLOYMENT.md#attachments-missing-from-the-workspace-folder).
Scheduled backups share unchanged attachments with the backup before them, so
keeping seven takes about the room of one plus what changed, and a backup that
would not fit on the disk is skipped and tried again later instead of filling
it.

## Recent changes

The workspace keeps a record of administrative changes. Open **People** and
press **Show recent changes** at the foot of the list. **Show older changes**
loads more. Each entry says who made the change, to what, and when. A change
made by the server or the desktop app that hosts it shows as made by "The
host".

It records:

- role changes, deactivating and reactivating, password and two-step resets,
  and invite permission given or taken away;
- time outs and their early end;
- settled reports;
- transferring ownership and `ownbase-server recover`;
- the workspace's name, icon, who can join, link previews, permissions, who
  can add emoji, the welcome message, GIF settings and experimental features;
- slowmode changes in channels;
- share codes made, shared channels joined, and sharing stopped;
- custom emoji added and removed, and user groups made, changed and deleted;
- invite codes made, revoked and sent by email;
- apps, webhooks, slash commands and event subscriptions made, changed and
  deleted;
- copies of the workspace made and downloaded;
- with an Enterprise license, single sign-on, SCIM and compliance changes.

It never holds a password, token, invite code or the words of a message. The
record is kept in the workspace's database and is in every backup. More detail
is in [The administrative record](DEPLOYMENT.md#the-administrative-record).

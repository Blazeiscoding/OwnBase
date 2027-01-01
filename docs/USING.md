# Using OwnBase

This guide is for members of an OwnBase workspace. It covers getting in, finding
your way around, writing and replying, calls, search and notifications. The
owner and admins have their own guide, [Running a workspace](ADMIN.md),
for the settings only they can change.

Keyboard shortcuts are written for Windows and Linux. On a Mac, press `Cmd`
where this guide says `Ctrl`, and `Option` where it says `Alt`. The app's own
hints already show the keys your keyboard has.

## Joining a workspace

A workspace runs on a server that someone in your team looks after. To join,
you need its address, and often an invite code. The person who invited you has
both. You can use OwnBase in three places:

- **The desktop app**, for Windows, macOS and Linux, from
  [ownbase.site](https://ownbase.site). The Mac app is not yet signed by Apple,
  so macOS asks you to confirm the first time you open it.
- **A browser.** Open the workspace's address, such as `https://chat.example.com`.
- **A phone's browser.** Open the same address. To get notifications on an
  iPhone or iPad, first tap **Share**, then **Add to Home Screen**, and open
  OwnBase from the home screen.

### Opening an invite link

An invite link opens the workspace in your browser with the invite code
already filled in. Someone can also send you a desktop link, which starts with
`ownbase://` and opens the desktop app instead. Either way you land on the
sign-in page with the code in place.

### Finding a workspace in the desktop app

The desktop app opens on **Find your workspace**:

- **On your network** lists workspaces the app found on your Wi-Fi or office
  network. Pick one to open it.
- **Join with an address** takes the address you were given, such as
  `192.168.1.42:8543`.
- **Your workspaces** lists the ones you joined before. **Forget this
  workspace** removes one from the list.

To add another workspace later, use **Add or join a workspace** at the bottom
of the strip of workspaces on the left.

### Signing in or creating an account

The sign-in page has up to three tabs:

- **Sign in**, with your username and password.
- **Create account.** Choose a **Username** of lowercase letters and numbers,
  such as `maya` or `sam.r`, a **Display name** that everyone sees, and a
  **Password** of at least 8 characters. Many workspaces also ask for an
  **Invite code**.
- **Join as guest**, when the workspace allows guests. You give a display name
  only, and you can read and post in public channels for a day. To stay, choose
  **Create an account** from the workspace menu before the day runs out.

If your organisation signs people in through its own provider, you see a
button such as **Sign in with Okta**. It finishes in your browser and brings you
back to OwnBase.

### Two-step sign-in and lost passwords

If you set up two-step sign-in, OwnBase asks for the 6-digit code your
authenticator app shows after your password. **Use a recovery code instead**
takes one of the codes you saved when you set it up.

**Forgot your password?** sends a link to the email address on your account.
It works only if you added an email address in Account settings first. The link
works once, for 30 minutes.

If the workspace does not send email, the sign-in screen asks you to have an
admin reset your password instead. They give you a temporary one.

## Finding your way around

The sidebar on the left holds everything you are in. At its top is the
workspace's name, which opens the workspace menu. Under it:

- **Jump to…** opens a box where you type a channel, a person or an action.
  `Ctrl+K` opens it too.
- **Unread only** hides every conversation with nothing new. Press it, or
  `Ctrl+Shift+A`, again to show them all.

### The top of the sidebar

| Row          | What it shows                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------- |
| **Activity** | Mentions, unread messages, replies, reactions to your messages, and your reminders                |
| **Threads**  | Threads you follow, with unread replies counted                                                   |
| **Saved**    | Messages you chose **Save for later** on                                                          |
| **Drafts**   | Messages you started and did not send. The row appears only while you have a draft somewhere else |

Activity has five tabs: **All**, **Mentions**, **Threads**, **Reactions** and
**Reminders**. Mentions includes messages that name you, @channel or @here, a
group you are in, or one of your keywords. You set keywords in
[Notifications](#notifications). Drafts are kept on the device where you
wrote them.

Two more panels open from elsewhere: **Files**, from a conversation's **More**
menu or from `Ctrl+K`, and **Scheduled messages**, from your account menu.

### Channels, direct messages and Starred

Below those rows come your conversations:

- **Starred**, once you star something.
- Your own sections, if you made any.
- **Channels**, with buttons to browse channels and make a new one.
- **Direct messages**, with buttons for **Friends** and **New message**.

Each row has a menu with **Mark as read**, **Star** or **Unstar**, **Move to**,
**Mute** or **Unmute**, and **Copy link**. A direct message's menu also has
**Close conversation**, which takes it out of the sidebar until someone writes
in it again.

To make a section, choose **Move to**, then **New section…** on any row. You
can also drag rows between sections. A section's own menu has **Rename
section…**, **Move up**, **Move down** and **Delete section…**.

### Unread messages

A conversation with something new shows in bold. A number beside it counts
mentions and direct messages. When you open a conversation, it starts at the
first message you have not read, under a **New messages** line. If you scroll
up, **Jump to latest** takes you back down.

To mark everything as read at once, press `Shift+Esc`. If more than two places
are unread, OwnBase asks first. To go back to a message later, choose **Mark
unread from this message** in its menu.

### On a phone

The sidebar becomes a drawer, and four tabs sit at the bottom: **Home**,
**DMs**, **Activity** and **You**. Hold a message to open its menu.

Opened from an iPhone or iPad home screen, the White theme keeps a dark strip
behind the clock and battery at the top, so they stay readable.

## Writing messages

Type in the box at the bottom of a conversation. By default `Enter` sends and
`Shift+Enter` starts a new line. To swap them, open Account settings,
**Composing**, and set **When I press Enter** to **Start a new line**. `Ctrl+Enter`
then sends.

A message can be up to 12,000 characters. A counter appears as you get close.
If you leave a conversation with something typed, it stays in the box as a
draft and shows up under **Drafts**.

A message on its way shows faded until it is sent. While you are offline it
says **Waiting for the connection…** and goes once you are back. One that could
not go says **Not sent.**, with **Retry** and **Discard**, and screen readers
announce it.

### Mentions

- `@` followed by a name suggests people. Choosing one notifies them.
- `@` also suggests groups, such as `@design`, which notify everyone in the
  group.
- `@channel` notifies everyone in the channel, and `@here` everyone in it who
  is around now. Some workspaces keep these two to admins.
- `#` followed by a name links a channel.
- `:` followed by a name suggests emoji, such as `:rocket`. Typing a whole
  name with its closing colon, such as `:tada:`, turns it into the emoji.

### Editing and deleting

Hover a message and choose **Edit message**, or press `↑` in an empty message
box to edit your last one. **Save** keeps the change and `Esc` cancels it. An
edited message says "(edited)". You can edit only your own messages, and not
polls or call notes. An edit follows the rules for sending: none in an archived
channel, while you are timed out, or where only managers post and you don't.

**Delete message** is in the message's **More** menu. OwnBase asks first, and
everyone in the conversation stops seeing it. You can delete your own
messages. Owners and admins can delete anyone's.

### Pasting

- Pasting a picture or a file attaches it.
- Pasting formatted text from a web page or a document keeps its bold,
  italics, links, quotes and lists.
- Pasting a link over selected words makes those words a link.

### The message toolbar

Hover a message to see three quick reactions and buttons for **Add a
reaction…**, **Reply**, **Reply in thread**, **Save for later** and, on your
own messages, **Edit message**. Its last button, **More**, has the rest:

- **Copy text** and **Copy link to message**
- **Forward…**, to post it in another conversation
- **Remind me about this…**, described in [Sending later and reminders](#sending-later-and-reminders)
- **Mark unread from this message**
- **Mute thread**, on a message with replies
- **Pin to channel**. The pins show in a line under the conversation's header
  and under **Pinned messages** in its **More** menu. Where only managers
  post, only they change pins
- **Report message…**, on someone else's message, which goes to the
  workspace's admins with a reason you choose
- **Delete message**

## Formatting and code blocks

The **Formatting** button under the message box shows a toolbar. Select words
and press a button, or use the keys:

| Format        | Keys           | As you type it                 |
| ------------- | -------------- | ------------------------------ |
| Bold          | `Ctrl+B`       | `*bold*`                       |
| Italic        | `Ctrl+I`       | `_italic_`                     |
| Strikethrough | `Ctrl+Shift+X` | `~struck~`                     |
| Inline code   | `Ctrl+E`       | Wrap it in single backticks    |
| Link          | `Ctrl+Shift+U` | `[words](https://example.com)` |
| Bulleted list | `Ctrl+Shift+8` | Start lines with `- `          |
| Numbered list | `Ctrl+Shift+7` | Start lines with `1. `         |
| Quote         | `Ctrl+Shift+9` | Start lines with `> `          |

**Preview** shows the message as it will look before you send it.

### Code blocks

Press **Code block**, or type three backticks on a line, your code, and three
backticks to close it. To colour the code, put the language's name right after
the opening backticks, on the same line, such as `python`. These languages get
colours:

- JavaScript (`javascript`, `js`, `jsx`) and TypeScript (`typescript`, `ts`, `tsx`)
- JSON, HTML (`html`, `xml`, `markup`) and CSS
- Python (`py`), Go, Rust (`rs`), Java, C (`c`, `h`), C++ (`cpp`) and C# (`cs`)
- Shell (`bash`, `sh`, `shell`), SQL, YAML (`yml`) and Dockerfile (`docker`)
- Diff (`patch`), Markdown (`md`), Ruby (`rb`) and PHP

OwnBase knows many more names, such as `kotlin`, `swift`, `toml` or `text`.
It hides those and shows the code without colours. A word it does not know
stays as the first line of your code.

## Files, pictures and voice messages

To attach a file, press the **+** button, **Add to message**, and choose
**Upload a file**, drag files onto the conversation, or paste them. Each file
can be up to 100 MB unless whoever runs the server set a different limit.
OwnBase tells you as you attach a file that is too big, before it uploads.
Pictures show in the conversation. Click one to see it larger. The server takes
out where a photo was taken (its GPS location) before anyone can download it.

A file starts uploading to your workspace's server as soon as you attach it, so
your message is sent sooner once you press Send. During a call it waits until
the call is over, or until you press Send. If the workspace has no room for the
file, OwnBase says so beside it while you write.

Nobody else in the workspace is shown a file before you send it. If you remove
it, the server deletes it within seconds. If you close the app with a file still
attached, the server keeps it for up to a day and then deletes it. Until it is
gone, whoever runs the server could open it, and a backup made in that time
includes it.

Videos your browser can play (MP4, WebM, and most MOV files) play in the
conversation: press the video to start it. Text and code files show their
first 64 KB in a box you can scroll; **Show all** shows the rest of one up to
1 MB. PDFs up to 32 MB open in the conversation when you press them, a page
at a time; one with a password shows as a card. A PDF over 2 MB opens before
all of it has arrived. Web pages, drawings (SVG) and
other files show as a card: press it to download the file. In a browser signed
in to a workspace at another address, a video over 48 MB shows as a card too.
So it does in the desktop app when the workspace's server is older than
0.2.0-alpha.142.

Before you send a picture, you can press **Describe** beside it and say what it
shows, in up to 1,000 characters. Screen readers read your words in place of
the file's name, wherever the picture is shown. Once a picture is sent, its
description stays as it is.

Guests cannot attach files.

To find a file later, open **Files** from a conversation's **More** menu, or
search for its name in [Search and Jump to](#search-and-jump-to).

### Recording a voice message

The microphone button beside **Send message** is **Record a voice message**.

- **With a mouse or keyboard**, press it once to start. It turns into **Stop
  recording**. Press it again to stop.
- **On a touchscreen**, hold it while you talk and let go to stop. Slide your
  finger away to throw the recording out.

A recording stops by itself at 5 minutes. When it stops, you can listen to it
first, then choose **Send voice message** or **Discard voice message**. The
first time, your browser or computer asks to let OwnBase use the microphone.

### Playing one

A voice message shows its length and a waveform. Press play, drag along it to
skip, and press the speed button to switch between 1×, 1.5× and 2×. The
download button saves the recording as a file.

## Threads and replies

There are two ways to answer a message.

### Reply in thread

**Reply in thread**, or `T` on a selected message, opens the thread beside the
conversation. Replies there stay out of the channel's main timeline, which
shows a reply count under the message instead.

- Tick **Also send to channel** under the reply box to post your reply in the
  channel too.
- Starting a thread or replying in it follows it. Followed threads show in
  **Threads** in the sidebar, and their unread replies are counted there.
- New replies in a thread you follow notify you, as a mention does, unless the
  channel is muted or set to **Nothing**.
- **Follow** and **Following** at the top of the thread switch that on and off.
- **Mute thread** means its replies notify you only if they mention you, even
  after you reply.

### Reply in place

**Reply**, or `Q`, answers a message where you are, quoting it above your
message. The box shows "Replying to" and the person's name. Beside it, the
**On** and **Off** button chooses whether they are notified. Press **Cancel
reply** or `Esc` to stop replying.

## Reactions, emoji and GIFs

To react, hover a message and press one of the three quick reactions, or **Add
a reaction…** for the full picker. Click a reaction under a message to add
yours, and again to take it away. Hover it to see who reacted.

### The emoji picker

The picker opens from **Add a reaction…** and from **Insert emoji** under the
message box. It has a search box, **Frequently used**, the workspace's
**Custom** emoji when it has any, and the usual categories. The hand button
chooses a skin tone.

### Custom emoji

Custom emoji work like any other. Type `:name:` or pick them from **Custom**.
If the workspace lets you, **Add emoji** in the picker adds one:

1. **Choose a picture** takes a PNG, GIF, WebP or JPEG. OwnBase shrinks a
   large still picture. An animated GIF must be under 256 KB.
2. Give it a **Name** of up to 32 lowercase letters, numbers, `-` and `_`.
   People write it as `:name:`.

Where only admins can add emoji, the button says **Custom emoji** and lists
them instead, and you can still remove the ones you added before. Admins set
this; see [Custom emoji](ADMIN.md#custom-emoji).

### GIFs

GIFs appear once an admin turns them on. Then you have two ways to send one:

- The **GIFs** tab in the emoji picker. Search, then click a GIF or press
  `Enter` to send the highlighted one.
- `/gif` and some words, such as `/gif happy dance`. Only you see what it
  finds. **Shuffle** shows another, **Send** posts it and **Cancel** closes it.
  `/gif` alone shows a popular GIF.

Each GIF says where it came from, such as "via GIPHY". Depending on how the
workspace is set up, your searches go either to the GIF service itself, which
then sees your device's internet address, or only to your workspace's server.
Your admins chose which; see [GIFs](ADMIN.md#gifs). Guests cannot send GIFs.

## Polls and slash commands

### Polls

Press **+**, **Add to message**, then **Create a poll**. Or type `/poll` and
your question.

- The **Question** can be up to 300 characters.
- Give between 2 and 10 choices, each up to 80 characters. **Add a choice**
  adds one.
- **Allow more than one choice** lets people pick as many as they like.
- **Anonymous** shows everyone the vote counts, but nobody sees who picked
  what, you included.

Press **Create poll** to post it. The poll says **Choose one** or **Choose
any**, and counts the votes. Whoever made it can press **Close poll**, after
which nobody can vote and the counts are final. A poll cannot be edited.

Guests cannot make polls.

### Slash commands

Type `/` at the start of the message box to see every command you can use
there. The app runs these itself:

| Command   | What it does                                                    |
| --------- | --------------------------------------------------------------- |
| `/poll`   | Make a poll, with an optional question                          |
| `/gif`    | Find a GIF to send, when GIFs are on                            |
| `/status` | Set your status, as `/status 🌴 On holiday`, or `/status clear` |
| `/away`   | Show yourself as away                                           |
| `/active` | Show yourself as active                                         |
| `/topic`  | Set the channel's topic, if you manage the channel              |
| `/invite` | Add people to this channel, as `/invite @maya @sam`             |
| `/leave`  | Leave this channel                                              |
| `/mute`   | Mute this conversation                                          |
| `/unmute` | Unmute it                                                       |
| `/remind` | Post a message to a channel on a schedule                       |

Apps your workspace added can have commands of their own. They show in the
same list, and some open a form for you to fill in.

### Repeating posts with /remind

`/remind` posts a message to a channel again and again:

```text
/remind #standup Post your update every weekday at 9:30
```

- The channel comes first. Leave it out to post in the conversation you are in.
- After `every`: `day`, `weekday`, a day such as `Monday`, or `month on the 15th`.
- After `at`: a time such as `9`, `9am`, `9:30 pm`, `17:00`, `noon` or `midnight`.
- To stop on a date, add `until 2026-12-31` or `until 31 December`.

It shows up in **Scheduled messages**, where you can change or stop it. To
remind only yourself about a message, use **Remind me about this…** instead.

## Sending later and reminders

### Send later

Once you type something, a clock button, **Send later**, appears beside **Send
message**. It offers:

- **In 30 minutes** and **In an hour**
- **This evening**, at 6 PM, while that is more than an hour away
- **Tomorrow morning** and **Monday morning**, at 9 AM
- A date and time of your own

**Repeat** can make it go **Every day**, **Every weekday**, every week on that
day or every month on that date, and **Ends** can stop it on a date. A message
with files cannot repeat. Times use your device's time zone. Send later is not
offered while you reply in place, and guests cannot use it.

Your messages wait in **Scheduled messages**, in the account menu. There you
can **Edit text**, **Change time**, **Send now** or **Remove** each one. One
that could not go says **Not sent**, with **Retry now** and **Discard**.

### Reminders

**Remind me about this…** in a message's **More** menu brings the message back
to you later. Choose **In 20 minutes**, **In 1 hour**, **In 3 hours**,
**Tomorrow morning**, **Next week**, or a time of your own.

When it is due, you get a notification and the **Activity** row counts it.
Your reminders are under **Activity**, **Reminders**, where you can:

- **Mark done** to take it off the list
- **Remind me later** to push it back
- **Change reminder** or **Cancel reminder** before it is due

## Search and Jump to

### Jump to

`Ctrl+K`, or **Jump to…** at the top of the sidebar, opens a box that finds
channels and people as you type. It also finds actions, such as **Create a
channel**, **Set a status** or **Keyboard shortcuts**. With nothing typed, it
shows the places you went recently. The last row, **Search messages for**
what you typed, starts a message search.

### Searching messages

`Ctrl+F`, or the search box in a conversation's header, opens **Search
messages** for that conversation. **Search all conversations** widens it to
everywhere you can read.

Search matches what messages say and the names of attached files. The
**Messages** and **Files** tabs split the results, and **Sort results** offers
**Most relevant**, **Newest first** and **Oldest first**.

### Filters

The **From**, **In**, **Has** and **Date** buttons add filters, or you can type
them, followed by a space:

| Filter              | Finds messages        |
| ------------------- | --------------------- |
| `from:@maya`        | By one person         |
| `in:#design`        | In one channel        |
| `has:link`          | With a link           |
| `has:file`          | With a file           |
| `type:pdf`          | With one kind of file |
| `after:2026-01-01`  | After a day           |
| `before:2026-02-01` | Before a day          |

`type:` takes `image`, `video`, `audio`, `pdf`, `document`, `spreadsheet`,
`presentation` or `archive`. The **Date** button offers **Today**, **Last 7
days** and **Last 30 days**. Your recent searches show under the box, and each
has a button to remove it.

## Channels and direct messages

### Finding and joining channels

**Browse channels**, beside **Channels** in the sidebar, opens **All
channels**. Filter by name or description, then press **Join**, or **Open** for
one you are already in. The **Archived** tab lists channels that were closed;
you can read them but not post, react, vote or change pins.

### Making a channel

**New channel**, beside **Channels**, asks for:

- **Name.** Short and lowercase works best, such as `#design` or
  `#launch-week`. OwnBase shows the name it will use.
- A description, if you want one.
- **Public** or **Private**. A public channel adds everyone in the workspace,
  and anyone can leave. A private one is seen only by the people invited to it.

Your workspace may keep making channels, or only private ones, to admins. If
so, the button or the **Private** choice is not there.

### Channel details

Click the channel's name in its header, or choose **Channel details** in its
**More** menu. The details have three tabs:

- **About** shows the topic, description and any rules about posting. The
  person who made the channel, its managers and workspace admins can change
  them.
- **Members** lists who is in it. Anyone in a channel can add people to it.
- **Notifications** sets how this channel notifies you, as in
  [Notifications](#notifications).

**Leave channel** is on the **About** tab, and `/leave` does the same. After
leaving a public channel you can join it again any time. After leaving a
private one, someone in it has to add you back.

### Shared channels

A channel with a link icon in the sidebar is shared with another OwnBase
workspace. Its header names that workspace. People from there show their
workspace's name beside theirs, and you can mention them, reply to them and
react to their messages as usual. You cannot message them directly, and calls
and polls are not available in a shared channel. Only owners and admins can
share or stop sharing a channel. See [Shared channels](ADMIN.md#shared-channels).

### Direct messages

**New message**, beside **Direct messages**, starts a conversation with one
person or a group. Choose up to 8 people; you are included. To change who is in
a group conversation, **Change participants** starts a new conversation with the
people you choose. The old one keeps its messages.

You can also open a direct message from someone's profile with **Message** and
their name.

### Friends

**Friends**, beside **Direct messages**, keeps a list of people you know in
this workspace. **Add friends** finds people by name or handle and sends a
request, and **Requests** shows the ones waiting for you.

### Blocking someone

**Block** on someone's profile stops their notifications, hides their messages
until you press **Show**, and closes your direct messages with them. They are
not told. Unblock them from their profile or in Account settings,
**Security**, **Blocked people**.

## Announcement channels, slowmode and time outs

Admins and channel managers can put limits on a channel or on a person. This is
what you see when they do. How they set it up is in
[Announcement channels and slowmode](ADMIN.md#announcement-channels-and-slowmode)
and [Time outs](ADMIN.md#time-outs).

### Announcement channels

In an announcement channel, only the channel's managers and the workspace's
admins post. Instead of the message box, everyone else sees:

> Only channel managers and admins post here. You can reply in threads.

You can still react and reply in threads, but not change its pins. **Also
send to channel** is not offered there. The channel's **About** tab names who can post.

### Slowmode

With slowmode on, each person waits between messages. A line above the message
box says so, such as "Slowmode is on: one message every 30 seconds." The wait
can be 5 seconds, 30 seconds, 1 minute, 5 minutes, 15 minutes or an hour.

After you send, the line counts down: "You can send again in 18 s." If you
press send early, your message stays in the box and the line shows how long is
left.

- The channel and each of its threads have separate waits. A reply you also
  send to the channel waits for both.
- Voice messages and GIFs count as messages.
- Editing a message you already sent does not wait.
- The channel's managers and the workspace's admins do not wait.

### Time outs

An admin can time you out for an hour, a day or a week. While it lasts, the
message box is replaced by a note saying when it ends, such as "You're timed
out until 3:00 PM. You can still read.", and the admin's reason if they gave
one. You can still read everything, but you cannot:

- post in channels or threads, edit your messages, or schedule a message
- add reactions, or pin and unpin messages
- start or join a huddle

You can still write in a direct message with owners and admins, to ask about
it. The time out ends by itself at its time.

## Huddles and calls

A huddle is a voice call in a channel or a direct message, with cameras and
screen sharing when people want them.

### Starting and joining

Press **Huddle** in the conversation's header to start one. While a huddle is
going, the button says **Join** and shows who is in it. Inside the huddle it
says **In huddle**.

In a direct message, starting a huddle rings the other people for 30 seconds.
They see "is calling" with **Decline** and **Join**. Someone who misses it gets
a **Missed huddle** note with **Call back**, and the caller sees **No answer**.

In a channel, a huddle rings nobody. To bring someone in, choose **Ask someone
to join** in **More call options**. They see "is asking you to join the call"
with the channel's name, and it rings for 30 seconds. **Copy link to call**
copies a link that opens the huddle.

To join with your microphone off every time, turn on **Join huddles with my
microphone off** in Account settings, **Voice & video**.

### The controls

| Control               | What it does                                                           |
| --------------------- | ---------------------------------------------------------------------- |
| **Mute**              | Turns your microphone off or on                                        |
| **Deafen**            | You hear nobody, and your microphone goes off too                      |
| **Camera**            | Turns your camera on or off                                            |
| **Share screen**      | Shares a screen or a window                                            |
| **Reactions**         | Sends an emoji everyone in the call sees                               |
| **Raise hand**        | Raises or lowers your hand                                             |
| **More call options** | Voice & video settings, **Ask someone to join**, **Copy link to call** |
| **Leave**             | Leaves the huddle                                                      |

**Microphone and speaker** and **Camera options**, beside those buttons, pick
the devices the call uses.
Each person's tile has a **Volume for** button to make them louder or quieter
for you only.

Reactions offers 👍 ❤️ 😂 🎉 👏 😮, and **More emoji** for any other.

### The call view

The call opens over the conversation. Its buttons:

- **Chat** shows the conversation beside the call.
- **Hide call** goes back to the conversation. The huddle keeps going, and a
  bar at the top has **Show call** to bring it back. If you open another
  conversation, a small dock keeps **Mute**, **Deafen** and **Camera** in
  reach.
- **Grid view** shows everyone the same size while someone shares a screen.
  Press it again to show the screen large.
- **Everyone else** hides or shows the strip of other people.
- **Full screen** fills the screen with the call. `Esc` leaves it.

Press the pin on someone's tile to keep them large.

### Sharing your screen

In the desktop app, **Share screen** opens **Share your screen**, with
**Windows** and **Screens** tabs. Pick one, then press **Share window** or
**Share screen**. You can set the **Resolution**, 720p or 1080p, and the **Frame
rate**, 15, 30 or 60 fps, before or during the share. 15 fps is best for text.
On Linux with Wayland, the system's own picker opens instead.

On Windows 10 version 2004 or later, the desktop app also has **Share sound**.
Everyone in the huddle then hears what your computer plays, except OwnBase's
own sound.

In a browser, the browser asks what to share.

### Push to talk and call keys

In Account settings, **Voice & video**:

- **Voice activity** sends your microphone whenever you talk, unless you mute.
- **Push to talk** sends it only while you hold the push-to-talk key, or the
  **Hold to talk** button in the huddle. **Release delay** keeps it on for a
  moment after you let go, 200 ms unless you change it.

The call keys start as:

| Key                | What it does       |
| ------------------ | ------------------ |
| `Ctrl+Shift+Space` | Mute or unmute     |
| `Ctrl+Shift+D`     | Deafen or undeafen |
| `Ctrl+Alt+Space`   | Push to talk       |

**Change** beside each one sets another key. In a browser they work only while
OwnBase's tab is in front. In the desktop app they work from any app, a game
included. With another app in front, OwnBase cannot tell when you let go, so
the push-to-talk key works as a switch there. Press it once to talk and again
to stop.

The same settings page picks your microphone, speaker and camera, and sets
**Noise suppression** to **Strong**, **Standard** or **Off**. **Play test
sound** and **Preview camera** check them.

## Notifications

OwnBase decides whether to notify you in three steps: your default, each
conversation's own setting, and any pause.

### Your default

In Account settings, **Notifications**, **Notify me about** sets your default
for every conversation:

- **Every message**
- **Direct messages and mentions**, which also covers replies in threads you
  follow
- **Nothing**

**My keywords** adds words or short phrases that count as mentions, such as
your team's name or a project.

### One conversation

In a conversation's **More** menu, **Notification settings** opens its own
choice: **Use my default** or one of the three levels. **Mute this channel**
keeps it in your sidebar but never notifies you, and its unread messages stop
standing out. **Mute** in the row's menu and `/mute` do the same.

### Pausing

- The bell beside your name at the bottom of the sidebar is **Pause
  notifications**. It pauses them for **30 minutes**, **1 hour**, or until 9:00
  the next morning, on every device you use.
- **Notification schedule** pauses them by itself outside the hours you set,
  **Every day**, on **Weekdays**, or on the days you pick under **Custom**.

### By email

Where the workspace sends email and your address is confirmed, **Email me
about what I miss** under **By email** sends you a mail when a direct message,
a mention or a reply in a thread you follow is still unread 15 minutes after it
came and you had OwnBase open nowhere. It says how many messages and where, never what they say, and comes
at most once an hour. It is off until you turn it on.

### On this device

- **The desktop app** shows its own notifications.
- **A browser** needs your permission once. Press **Turn on notifications** in
  Account settings, or **Turn on** in the banner that asks. They then show while
  OwnBase is open in a tab.
- **Notify me when OwnBase is closed** keeps them coming with every tab closed,
  on desktop browsers and Android. On an iPhone or iPad it works only from the
  home screen, after **Share**, then **Add to Home Screen**. It needs the workspace to
  be on an `https://` address.
  If the browser will not turn it on, OwnBase says why. Brave, for one, needs
  **Use Google services for push messaging** turned on in its privacy settings.

Each conversation, and each thread, keeps one notification: a newer message
replaces the last, and its title counts how many are new, such as "Maya in
#general (3 new)". Once you read the conversation, on this device or another,
its notification goes away. One pushed while every tab was closed goes away
the next time you open the workspace in that browser.

**What notifications show** chooses how much a notification says: **The
message**, **Only who sent it**, or **Nothing about it**, which shows only "New
message". **Sounds** picks a sound, or none, for **Messages and mentions** and
for **Direct messages**, and can play one when someone joins or leaves your
call. **Show unread on the app's icon** chooses whether the icon counts what is
waiting.

## Profile, status and settings

### Your profile

Open the account menu with your picture at the bottom of the sidebar, then
choose **Profile and status**. You can change your **Display name**,
**Pronouns**, title, **About** and **Phone**, upload a picture, and set your
**Time zone** so others see your local time. Members see your phone number;
guests never do. If your organisation manages titles, the title is read-only.

### Status

A status is an emoji and a few words, such as "🍜 Out for lunch". Set one from
the account menu, which offers **In a meeting**, **Heads down**, **Out for
lunch**, **On holiday** and **Off sick**, or write your own in **Profile and
status**. **Clear after** takes it away by itself after **30 minutes**, **1
hour**, **Today** or **This week**. **Don't clear** keeps it. **Clear
status** removes it now.

### Away and active

You show as away once every device you use has gone 10 minutes untouched, and
as active again when you come back. **Set yourself away** in the account menu,
or `/away`, sets it by hand.

### Account settings

The gear at the bottom of the sidebar, **Settings**, opens Account settings. Its
search box finds any setting by name. Its sections:

| Section           | What is there                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| **Profile**       | Display name and status                                                                        |
| **Notifications** | See [Notifications](#notifications)                                                            |
| **Appearance**    | Theme, density and text size                                                                   |
| **Composing**     | **When I press Enter**                                                                         |
| **Voice & video** | Devices, noise suppression, push to talk and call keys                                         |
| **Security**      | **Change password**, **Email address**, **Two-step sign-in**, **Blocked people**, **Sign out** |
| **Devices**       | **Signed-in devices**, where you can sign out other devices                                    |
| **Your uploads**  | The files you have sent, your largest ones to open or delete                                   |
| **Updates**       | In the desktop app, **Update automatically**                                                   |

### Themes

**Appearance** has three choices of **Theme**:

- **Match this device**, which follows your device's dark or light setting
- **Onyx**, a dark, near-black theme
- **White**, a light theme

**Density** is **Comfortable** or **Compact**, which fits more messages on the
screen. **Text size** makes messages and the message box **Smaller**,
**Default**, **Larger** or **Largest**. These choices belong to the device you
make them on. To switch theme from anywhere, type "theme" in `Ctrl+K`.

### Signing out

**Sign out** is at the bottom of the account menu. You need your password to
sign in again, and your drafts stay on the device. A guest who signs out needs a
new invite link to come back.

## Keyboard shortcuts

Press `Ctrl+/`, or choose **Keyboard shortcuts** in the account menu, to see
the full list in the app. It has a search box and follows the keys you chose.

### Getting around

| Keys                            | What it does                                                      |
| ------------------------------- | ----------------------------------------------------------------- |
| `Ctrl+K`                        | Jump to a channel or person                                       |
| `Ctrl+F`                        | Search this conversation                                          |
| `Alt+↑` and `Alt+↓`             | Previous or next conversation in the sidebar                      |
| `Alt+Shift+↑` and `Alt+Shift+↓` | Previous or next unread conversation                              |
| `Ctrl+Shift+A`                  | Show only unread conversations, or all of them again              |
| `Ctrl+1` to `Ctrl+9`            | Go to the workspace at that place on the left, in the desktop app |
| `Alt+←` and `Alt+→`             | Go back or forward                                                |
| `Shift+Esc`                     | Mark everything as read                                           |
| `Esc`                           | Close the open panel or dialog                                    |
| `Ctrl+/`                        | Show the list of shortcuts                                        |

### Writing

| Keys          | What it does                                              |
| ------------- | --------------------------------------------------------- |
| `Enter`       | Send, or a new line if you changed **When I press Enter** |
| `Shift+Enter` | New line                                                  |
| `Ctrl+Enter`  | Send, even with a suggestion open                         |
| `↑`           | Edit your last message, when the message box is empty     |
| `Ctrl+V`      | Paste a picture or file into the message                  |

The formatting keys are in [Formatting and code blocks](#formatting-and-code-blocks).

### Messages

Press `Tab` until the list of messages is selected. Then:

| Keys         | What it does                              |
| ------------ | ----------------------------------------- |
| `↑` `↓`      | Previous or next message                  |
| `Home` `End` | First or last message                     |
| `Enter`      | Go to the message's buttons               |
| `Esc`        | Go back to the message, or cancel an edit |
| `E`          | Edit your message                         |
| `T`          | Reply in thread                           |
| `Q`          | Reply, quoting it                         |
| `R`          | Add a reaction                            |
| `A`          | Save for later, or stop saving            |
| `U`          | Mark unread from here                     |
| `P`          | Pin or unpin                              |
| `F`          | Forward                                   |
| `Delete`     | Delete the message                        |

The keys for huddles are in [Push to talk and call keys](#push-to-talk-and-call-keys).

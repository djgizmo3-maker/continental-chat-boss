# Continental Chat Boss

Shared Discord moderation: regular lockdown with voice muting, text-only city
maintenance with announcements, slowmode, and confirmed message purging.

## Add the hosted bot

[Invite Continental Chat Boss](https://discord.com/oauth2/authorize?client_id=1577318196078452841&integration_type=0&scope=bot%20applications.commands&permissions=8)

No download, token, or local setup is needed to use the hosted bot.

1. Invite the bot to a server you manage and grant **Administrator** permission.
   This is a powerful permission: only install the bot if you trust its operator.
2. Place the bot's role above non-admin members it must server-mute.
3. For maintenance, create exactly one text or announcement channel named
   `announcement`. The bot posts only there, with an actual `@everyone` mention.
4. Use commands as a member with **Administrator** or **Manage Server** permission.
   Commands are server-only. Server owners can further restrict them through
   Discord's integration settings.

**Hosting status:** the shared bot currently runs on the operator's Windows PC,
not an always-on server. It is unavailable when that PC sleeps, loses connectivity,
or shuts down. There is no uptime guarantee. Existing permission locks and server
mutes are not automatically removed if the bot goes offline.

## Commands

| Command | Behavior |
| --- | --- |
| `/lockdown action:enable` | Blocks non-admin posting server-wide and server-mutes non-admin human members in voice, including later joins. Administrators and bots are exempt from voice muting. |
| `/lockdown action:disable` | Restores saved posting permissions and removes the bot's voice mutes. Previously server-muted members remain muted. |
| `/maintenance action:enable` | Locks text areas server-wide, leaves voice and Stage channels and mutes unchanged, and posts the city-maintenance announcement only in `#announcement`. |
| `/maintenance action:disable` | Restores saved text permissions, then posts the city-online/server-unlocked announcement with `@everyone` only in the same announcement channel. |
| `/slowmode seconds:30` | Sets a 30-second message interval in the current channel. Valid intervals are 1-30 seconds; `0` disables slowmode. |
| `/purge count:10` | Permanently deletes up to 10 recent messages in the current channel after confirmation. |
| `/purge all:true` | Permanently deletes all existing history in the current channel after confirmation. Leave `count` unused. |

Maintenance messages use the server's own name and management signature. The
destination channel ID is saved for each maintenance session, so renaming it
does not redirect the messages. Other text areas, including new channels, are
locked without receiving an announcement. Forums and media channels are locked;
existing threads inherit their parent's lockdown. Category permissions are not
modified during maintenance, so synchronized voice channels are not affected.

Disable the current lockdown mode before switching between regular and maintenance
lockdown. Announcements remain in history. Repeated Disable after completion does
not post again. If restoration or announcement delivery fails, the command reports
an error and keeps recovery state; fix the issue and retry the corresponding action.

### Important limitations

- Purges include pinned messages, cannot be undone, and exclude messages sent after
  the request. Confirmation expires after 60 seconds. Old histories can take
  hours to delete; keep the bot running and do not restart it during a purge.
- Administrators bypass channel permission lockdowns. Existing reactions and
  webhook posting are not fully blocked. Bots and some privileged members
  bypass Discord slowmode.
- Regular lockdown re-mutes manual voice unmutes while active. Self-mutes and
  Stage speaker suppression are not changed.
- Disconnected members' pending unmutes are saved and restored when they rejoin
  voice, including after a restart. Voice updates are left alone during maintenance.
- State is isolated per server, but the service has one shared host. A busy server
  can delay permission operations in another server.

## Operator setup

The source ZIP is for inspection and evaluation; operating your own instance
requires the copyright holder's permission. See [LICENSE](LICENSE).

Requirements: Node.js 24 and permission to administer the Discord application.

```powershell
npm ci
Copy-Item .env.example .env
```

Edit `.env` locally with your own bot token and application ID. Never share the
token in chat, commits, issues, or release archives. No server ID is required.

```powershell
npm test
npm run deploy
npm start
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` instead. Run all commands from this
project's directory. Registration deploys global commands, which may take time
to appear in Discord. A server-scoped testing command can override a global
command of the same name; keep testing overrides in sync when changing schemas.

In the Discord Developer Portal, enable **Public Bot**, disable the OAuth2 code
grant requirement for ordinary bot invites, and use the guild installation scopes
`bot` and `applications.commands`. The bot requests only Guilds and Guild Voice
States gateway intents; privileged Message Content and Server Members intents
are not required.

Run exactly one instance against a given data directory. Keep the process alive
and disable host sleep if using a PC. No service installation, auto-start, or 24/7
hosting is included. For continuous service, move to an always-on host with
persistent storage and supervised restarts.

### Recovery and backups

Per-server recovery state lives in `data\<server ID>\lockdown.json`; moderation
events are appended to `data\moderation.jsonl`. Back up this directory privately.
Never publish it, and do not delete recovery state while permissions or voice
mutes need restoring. Resume an interrupted restore with the corresponding
Disable action. A startup resumes saved lockdown or restoration work.

Before moving hosts, stop the old instance, copy its private environment and data
securely, and start only the new instance. Losing the state can require manual
permission and mute restoration. Removing the bot does not undo its existing
permission changes: disable active lockdowns before uninstalling.

## Privacy and support

The operator stores server, channel, member, moderator, and announcement message
IDs; saved channel names and permission/mute state; timestamps; deletion counts;
and moderation errors needed for operation and recovery. The bot reads message
history when executing a purge but does not intentionally retain deleted message
bodies or run general chat-content logging.

Recovery files and audit logs remain on the host until the operator removes them;
removing the bot from a server does not automatically erase historical data.
For support or a deletion request, contact the bot operator. You can open a
[GitHub issue](https://github.com/djgizmo3-maker/continental-chat-boss/issues)
requesting a private contact route without including identifying server data.
Do not post tokens, private logs, message contents, or personal data publicly.

## Usage terms and licensing

Use the hosted bot only in servers you are authorized to administer, and comply
with Discord's terms and applicable laws. You are responsible for moderation
actions you authorize. The bot performs destructive operations and is provided
without warranties or an uptime guarantee; try commands in a test server first.
The operator may suspend or discontinue the hosted service.

Copyright (c) 2026 djgizmo3-maker. All rights reserved. Public source visibility
does not make this an open-source project. See [LICENSE](LICENSE) for permissions
and limitations.

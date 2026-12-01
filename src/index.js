import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, Events, GatewayIntentBits,
  MessageFlags, PermissionFlagsBits as P,
} from 'discord.js';
import { configFrom } from './config.js';
import { Lockdown, purgeMessages, setSlowmode } from './moderation.js';
import { StateStore } from './state.js';

const config = configFrom(process.env);
mkdirSync(resolve('data'), { recursive: true, mode: 0o700 });
function audit(event, details = {}) {
  const record = JSON.stringify({ time: new Date().toISOString(), event, ...details });
  appendFileSync(resolve('data', 'moderation.jsonl'), `${record}\n`, { mode: 0o600 });
  console.log(record);
}
function report(error) {
  const message = String(error.message ?? error).replaceAll(config.token, '[REDACTED]');
  console.error(message);
  return message;
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
const purging = new Set();
const pending = new Map();
const guildRuntime = new Map();
let ready = false;
let stopping = false;
let queue = Promise.resolve();
function serialize(operation) {
  const result = queue.then(operation);
  queue = result.catch(error => { report(error); });
  return result;
}

async function authorize(interaction) {
  if (!interaction.guildId || !interaction.guild) throw new Error('This bot only operates inside a server.');
  const runtime = guildRuntime.get(interaction.guildId);
  if (!runtime) throw new Error('This server is not ready for moderation actions. Check the server log.');
  const member = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
  if (!member.permissions.has(P.ManageGuild)) throw new Error('Administrator or Manage Server permission is required.');
  if (!ready || stopping) throw new Error('The bot is starting or shutting down. Try again shortly.');
  const bot = await interaction.guild.members.fetchMe({ force: true });
  if (!bot.permissions.has(P.Administrator)) throw new Error('The bot requires Administrator permission for server-wide lockdown and restoration.');
  return runtime;
}

async function handlePurgeButton(interaction) {
  const request = pending.get(interaction.message.id);
  if (!request || request.expires < Date.now()) {
    await interaction.reply({ content: 'This confirmation expired. Run /purge again.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (request.userId !== interaction.user.id) {
    await interaction.reply({ content: 'Only the moderator who requested this purge can confirm it.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (request.channelId !== interaction.channelId) {
    await interaction.reply({ content: 'This confirmation belongs to another channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (interaction.customId !== 'purge-confirm' && interaction.customId !== 'purge-cancel') {
    await interaction.reply({ content: 'Unknown confirmation action.', flags: MessageFlags.Ephemeral });
    return;
  }

  pending.delete(interaction.message.id);
  const cancel = interaction.customId === 'purge-cancel';
  await interaction.update({
    content: cancel ? 'Purge cancelled. No messages deleted.' : 'Purge confirmed. Preparing to delete messages.',
    components: [],
  });
  if (cancel) return;

  let ownsPurge = false;
  let deleted = 0;
  try {
    await authorize(interaction);
    if (purging.has(interaction.channelId)) {
      await interaction.editReply({ content: 'A purge is already running in this channel.', components: [] });
      return;
    }
    purging.add(interaction.channelId);
    ownsPurge = true;
    try {
      audit('purge-started', { guildId: interaction.guildId, actorId: interaction.user.id, channelId: interaction.channelId, count: request.count });
      await interaction.editReply('Deleting confirmed history. Newer messages will be kept. Progress is recorded in the server log.');
      await purgeMessages(interaction.channel, request, async total => {
        deleted = total;
        if (total % 100 === 0) audit('purge-progress', { guildId: interaction.guildId, channelId: interaction.channelId, deleted });
      });
      audit('purge-completed', { guildId: interaction.guildId, actorId: interaction.user.id, channelId: interaction.channelId, deleted });
    } catch (error) {
      audit('purge-failed', { guildId: interaction.guildId, channelId: interaction.channelId, deleted, error: report(error) });
      throw new Error(`Purge stopped after ${deleted} deletions. Check the server log before retrying.`);
    }
    await interaction.editReply(`Purge complete: deleted ${deleted} messages.`);
  } catch (error) {
    const message = report(error);
    await interaction.editReply({ content: `Action failed: ${message}`, components: [] });
  } finally {
    if (ownsPurge) purging.delete(interaction.channelId);
  }
}

async function handle(interaction) {
  if (!interaction.isChatInputCommand() && !interaction.isButton()) return;
  if (interaction.isButton()) {
    await handlePurgeButton(interaction);
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const runtime = await authorize(interaction);
    switch (interaction.commandName) {
      case 'lockdown': {
        const action = interaction.options.getString('action', true);
        audit('lockdown-requested', { guildId: interaction.guildId, actorId: interaction.user.id, action });
        await interaction.editReply('Updating server permissions and voice mutes. This may take a while on large servers.');
        await serialize(() => action === 'enable' ? runtime.lockdown.enable() : runtime.lockdown.disable());
        audit('lockdown-completed', { guildId: interaction.guildId, actorId: interaction.user.id, action });
        await interaction.editReply(action === 'enable'
          ? 'Lockdown enabled. Non-admin posting is blocked and non-admin voice members are server-muted. Administrators and bots are exempt from voice muting.'
          : 'Lockdown disabled. Posting permissions and lockdown voice mutes have been restored. Previously server-muted members stay muted; disconnected members are restored when they rejoin voice.');
        break;
      }
      case 'maintenance': {
        const action = interaction.options.getString('action', true);
        audit('maintenance-requested', { guildId: interaction.guildId, actorId: interaction.user.id, action });
        await interaction.editReply(action === 'enable'
          ? 'Locking all text areas and posting the @everyone city maintenance announcement only in #announcement. Voice channels and mutes will not be changed.'
          : 'Restoring text permissions, then posting the @everyone city-online announcement only in #announcement. Voice channels and mutes will not be changed.');
        await serialize(() => action === 'enable'
          ? runtime.lockdown.enable('maintenance')
          : runtime.lockdown.disable('maintenance'));
        audit('maintenance-completed', { guildId: interaction.guildId, actorId: interaction.user.id, action });
        await interaction.editReply(action === 'enable'
          ? 'Maintenance lockdown enabled. All text areas are locked and the announcement was posted only in the designated #announcement channel. Voice channels and mutes are unchanged.'
          : 'Maintenance lockdown disabled. Text permissions are restored; any city-online announcement is sent only to #announcement. Voice channels and mutes are unchanged.');
        break;
      }
      case 'slowmode': {
        const channel = interaction.channel;
        const seconds = interaction.options.getInteger('seconds', true);
        await setSlowmode(channel, seconds, `Chat Boss: requested by ${interaction.user.id}`);
        audit('slowmode-changed', { guildId: interaction.guildId, actorId: interaction.user.id, channelId: channel.id, seconds });
        await interaction.editReply(seconds ? `Slowmode set to ${seconds} seconds. Discord exempts bots and some privileged members.` : 'Slowmode disabled.');
        break;
      }
      case 'purge': {
        const channel = interaction.channel;
        if (!channel?.messages || typeof channel.messages.fetch !== 'function' || channel.isDMBased()) {
          throw new Error('Use /purge inside a server text channel or thread with message history.');
        }
        const count = interaction.options.getInteger('count');
        const all = interaction.options.getBoolean('all') === true;
        if ((count !== null) === all) throw new Error('Choose exactly one: count OR all:true.');
        if (purging.has(channel.id)) throw new Error('A purge is already running in this channel.');
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('purge-confirm').setLabel('Permanently delete').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('purge-cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
        );
        const message = await interaction.editReply({
          content: `Permanently delete ${all ? 'ALL existing messages' : `up to ${count} recent messages`} in this channel, including pinned messages? This cannot be undone. Messages sent after this request are excluded. Confirmation expires in 60 seconds. Old histories can take hours; do not restart the bot during a purge.`,
          components: [row],
        });
        pending.set(message.id, {
          userId: interaction.user.id, channelId: channel.id,
          count: all ? null : count, before: interaction.id, expires: Date.now() + 60_000,
        });
        break;
      }
      default: throw new Error('Unknown command. Re-register this bot’s commands.');
    }
  } catch (error) {
    const message = report(error);
    await interaction.editReply({ content: `Action failed: ${message}`, components: [] });
  }
}

client.on(Events.InteractionCreate, interaction => {
  void handle(interaction).catch(report);
});
async function initializeGuild(guild) {
  await guild.roles.fetch();
  const bot = await guild.members.fetchMe();
  if (!bot.permissions.has(P.Administrator)) {
    throw new Error(`Grant the bot Administrator permission in server ${guild.id} before using moderation commands.`);
  }
  const store = new StateStore(resolve('data', guild.id, 'lockdown.json'));
  if (store.value.guildId && store.value.guildId !== guild.id) {
    throw new Error(`The saved state in server ${guild.id}'s data folder belongs to another server.`);
  }
  store.value.guildId = guild.id;
  store.save();
  const guildAudit = (event, details = {}) => audit(event, { guildId: guild.id, ...details });
  const lockdown = new Lockdown(store, guild, guildAudit);
  guildRuntime.set(guild.id, { lockdown });
  await serialize(async () => {
    const mode = store.value.lockdown?.mode ?? 'standard';
    if (store.value.lockdown?.phase === 'restoring') await lockdown.disable(mode);
    else if (store.value.lockdown) await lockdown.enable(mode);
    else await lockdown.restoreVoices();
  });
  guildAudit('bot-ready', { lockdown: Boolean(store.value.lockdown) });
}

client.once(Events.ClientReady, async () => {
  try {
    for (const guild of client.guilds.cache.values()) {
      try {
        await initializeGuild(guild);
      } catch (error) {
        report(new Error(`Unable to initialize server ${guild.id}: ${String(error.message ?? error)}`));
      }
    }
    ready = true;
    audit('bot-ready', { guildCount: guildRuntime.size });
  } catch (error) {
    report(error);
    client.destroy();
    process.exitCode = 1;
  }
});
function enforce(channel) {
  const runtime = guildRuntime.get(channel.guildId);
  if (!runtime || stopping) return;
  void serialize(() => runtime.lockdown.protect(channel)).catch(error => {
    console.error('LOCKDOWN ENFORCEMENT FAILED: server protection may be incomplete.');
    report(error);
  });
}
client.on(Events.GuildCreate, guild => {
  if (!ready || stopping) return;
  void initializeGuild(guild).catch(error => report(new Error(`Unable to initialize server ${guild.id}: ${String(error.message ?? error)}`)));
});
client.on(Events.GuildDelete, guild => guildRuntime.delete(guild.id));
client.on(Events.ChannelCreate, enforce);
client.on(Events.ChannelUpdate, (_old, channel) => enforce(channel));
client.on(Events.VoiceStateUpdate, (_old, voice) => {
  const runtime = guildRuntime.get(voice.guild.id);
  if (!runtime || stopping) return;
  void serialize(() => runtime.lockdown.protectVoice(voice.id)).catch(error => {
    console.error(`VOICE LOCKDOWN UPDATE FAILED in server ${voice.guild.id}: check voice protection and pending unmutes.`);
    report(error);
  });
});
client.on(Events.Error, report);
const expiry = setInterval(() => {
  for (const [id, request] of pending) if (request.expires < Date.now()) pending.delete(id);
}, 60_000);
expiry.unref();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
    console.log('Shutdown requested. Waiting for permission changes and purges to finish.');
    const drain = setInterval(() => {
      if (purging.size) return;
      clearInterval(drain);
      void queue.finally(() => client.destroy());
    }, 500);
  });
}
try {
  await client.login(config.token);
} catch (error) {
  report(error);
  client.destroy();
  process.exitCode = 1;
}

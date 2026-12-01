import { randomBytes } from 'node:crypto';
import { ChannelType, escapeMarkdown, OverwriteType, PermissionFlagsBits as P } from 'discord.js';

export function maintenanceAnnouncement(guildName) {
  const serverName = escapeMarkdown(guildName);
  return `@everyone

🔒 **SERVER LOCKDOWN | CITY MAINTENANCE**

The ${serverName} Discord server is temporarily **LOCKED** while the City undergoes maintenance.

Normal chat functionality will resume once maintenance is complete and the City is back online.

Thank you for your patience and understanding!

**— ${serverName} Management**`;
}

export function maintenanceCompleteAnnouncement(guildName) {
  const serverName = escapeMarkdown(guildName);
  return `@everyone

🟢 **CITY ONLINE | SERVER UNLOCKED**

Maintenance is complete, and the City is officially **BACK ONLINE!**

Discord chat functionality has been restored, and everyone is welcome to join the City.

Thank you for your patience, and welcome back to the streets of ${serverName}!

**— ${serverName} Management**`;
}

export const postingMask = [
  P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads,
  P.CreatePrivateThreads, P.AddReactions, P.SendVoiceMessages, P.SendPolls,
].reduce((mask, bit) => mask | bit, 0n);

export class Lockdown {
  constructor(store, guild, audit) {
    this.store = store;
    this.guild = guild;
    this.audit = audit;
    this.store.value.voiceMutes ??= {};
  }

  async setVoiceMute(voice, muted) {
    try {
      await voice.setMute(muted, `Continental Chat Boss: ${muted ? 'lockdown' : 'restore voice mute'}`);
    } catch (error) {
      if (error.code === 40032) {
        this.audit('voice-mute-deferred', { memberId: voice.id, muted, reason: 'Member disconnected from voice.' });
        return false;
      }
      throw new Error(`Could not ${muted ? 'mute' : 'unmute'} voice member ${voice.id}: ${error.message}`, { cause: error });
    }
    this.audit(muted ? 'voice-muted' : 'voice-unmuted', { memberId: voice.id });
    return true;
  }

  async restoreVoice(id) {
    const saved = this.store.value.voiceMutes;
    if (!Object.hasOwn(saved, id)) return;
    if (!saved[id]) {
      const voice = this.guild.voiceStates.cache.get(id);
      if (!voice?.channelId || !await this.setVoiceMute(voice, false)) return;
    }
    delete saved[id];
    this.store.save();
  }

  async restoreVoices() {
    for (const id of Object.keys(this.store.value.voiceMutes)) await this.restoreVoice(id);
  }

  async protectVoice(id) {
    const voice = this.guild.voiceStates.cache.get(id);
    if (!voice?.channelId) return;
    const state = this.store.value.lockdown;
    if (state?.mode === 'maintenance') return;
    if (!state || state.phase === 'restoring') {
      await this.restoreVoice(id);
      return;
    }
    const member = voice.member ?? await this.guild.members.fetch(id);
    if (member.user.bot || member.permissions.has(P.Administrator)) {
      await this.restoreVoice(id);
      return;
    }
    const saved = this.store.value.voiceMutes;
    if (!Object.hasOwn(saved, id)) {
      saved[id] = voice.serverMute === true;
      this.store.save();
    }
    if (!voice.serverMute) await this.setVoiceMute(voice, true);
  }

  async announceMaintenance(channel) {
    const state = this.store.value.lockdown;
    if (state?.mode !== 'maintenance' || state.phase === 'restoring'
      || channel.id !== state.announcementChannelId
      || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) return;
    if (state.announcements[channel.id]) return;
    const message = await channel.send({
      content: maintenanceAnnouncement(this.guild.name),
      allowedMentions: { parse: ['everyone'] },
    });
    state.announcements[channel.id] = message.id;
    this.store.save();
    this.audit('maintenance-announcement-posted', { channelId: channel.id, messageId: message.id });
  }

  async announceMaintenanceComplete() {
    const state = this.store.value.lockdown;
    if (state.onlineAnnouncementId) return;
    try {
      if (!state.announcementChannelId) throw new Error('The saved #announcement channel is missing.');
      const channel = await this.guild.channels.fetch(state.announcementChannelId);
      if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        throw new Error('The saved #announcement channel is unavailable or cannot receive messages.');
      }
      if (!state.onlineAnnouncementNonce) {
        state.onlineAnnouncementNonce = randomBytes(12).toString('hex');
        this.store.save();
      }
      const message = await channel.send({
        content: maintenanceCompleteAnnouncement(this.guild.name),
        allowedMentions: { parse: ['everyone'] },
        nonce: state.onlineAnnouncementNonce,
        enforceNonce: true,
      });
      state.onlineAnnouncementId = message.id;
      this.store.save();
      this.audit('maintenance-complete-announcement-posted', { channelId: channel.id, messageId: message.id });
    } catch (error) {
      throw new Error(`Text permissions are restored, but the city-online announcement failed: ${error.message} Check #announcement and retry /maintenance action:Disable.`, { cause: error });
    }
  }

  async protect(channel) {
    const state = this.store.value.lockdown;
    if (!state || state.phase === 'restoring' || channel.isThread() || !channel.permissionOverwrites) return;
    // Category overwrites would also change synchronized voice channels.
    if (state.mode === 'maintenance' && (channel.isVoiceBased() || channel.type === ChannelType.GuildCategory)) return;
    await channel.fetch();
    const current = [...channel.permissionOverwrites.cache.values()];
    if (state.channels[channel.id]
      && current.some(overwrite => overwrite.id === this.guild.id)
      && current.every(overwrite => (overwrite.allow.bitfield & postingMask) === 0n
        && (overwrite.deny.bitfield & postingMask) === postingMask)) {
      await this.announceMaintenance(channel);
      return;
    }
    if (!state.channels[channel.id]) {
      state.channels[channel.id] = {
        name: channel.name,
        overwrites: [...channel.permissionOverwrites.cache.values()].map(overwrite => ({
          id: overwrite.id, type: overwrite.type,
          allow: (overwrite.allow.bitfield & postingMask).toString(),
          deny: (overwrite.deny.bitfield & postingMask).toString(),
        })),
      };
      this.store.save();
    }
    const overwrites = [...channel.permissionOverwrites.cache.values()].map(overwrite => ({
      id: overwrite.id, type: overwrite.type,
      allow: overwrite.allow.bitfield & ~postingMask,
      deny: overwrite.deny.bitfield | postingMask,
    }));
    if (!overwrites.some(overwrite => overwrite.id === this.guild.id)) {
      overwrites.push({ id: this.guild.id, type: OverwriteType.Role, allow: 0n, deny: postingMask });
    }
    await channel.permissionOverwrites.set(overwrites, 'Continental Chat Boss: lockdown');
    this.audit('channel-locked', { channelId: channel.id });
    await this.announceMaintenance(channel);
  }

  checkMode(mode) {
    const current = this.store.value.lockdown;
    if (current && (current.mode ?? 'standard') !== mode) {
      const command = current.mode === 'maintenance' ? 'maintenance' : 'lockdown';
      throw new Error(`Another lockdown mode is already in progress. Run /${command} action:Disable first.`);
    }
  }

  async enable(mode = 'standard') {
    this.checkMode(mode);
    if (this.store.value.lockdown?.phase === 'restoring') {
      const command = mode === 'maintenance' ? 'maintenance' : 'lockdown';
      throw new Error(`Restoration is incomplete. Run /${command} action:Disable first.`);
    }
    const channels = await this.guild.channels.fetch();
    let announcementChannelId;
    if (mode === 'maintenance') {
      const savedId = this.store.value.lockdown?.announcementChannelId;
      const matches = [...channels.values()].filter(channel => channel
        && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)
        && (savedId ? channel.id === savedId : channel.name === 'announcement'));
      if (matches.length !== 1) {
        throw new Error(savedId
          ? 'The saved maintenance announcement channel is unavailable. Disable maintenance before selecting a new #announcement channel.'
          : 'Maintenance requires exactly one text or announcement channel named #announcement. Create or rename that channel before enabling maintenance.');
      }
      announcementChannelId = matches[0].id;
    }
    if (!this.store.value.lockdown) {
      this.store.value.lockdown = { mode, phase: 'applying', channels: {}, announcements: {} };
      this.store.save();
    }
    if (mode === 'maintenance') {
      this.store.value.lockdown.announcementChannelId = announcementChannelId;
      this.store.save();
      const failures = [];
      for (const channel of channels.values()) {
        if (!channel) continue;
        try {
          await this.protect(channel);
        } catch (error) {
          failures.push(error);
          this.audit('maintenance-channel-failed', { channelId: channel.id, error: String(error.message ?? error) });
        }
      }
      if (failures.length) {
        throw new AggregateError(failures, `${failures.length} maintenance channel(s) failed. Protection or announcements may be incomplete. Check the server log and retry /maintenance action:Enable.`);
      }
    } else {
      for (const channel of channels.values()) if (channel) await this.protect(channel);
      for (const id of this.guild.voiceStates.cache.keys()) await this.protectVoice(id);
    }
    this.store.value.lockdown.phase = 'active';
    this.store.save();
  }

  async disable(mode = 'standard') {
    this.checkMode(mode);
    const state = this.store.value.lockdown;
    if (!state) {
      if (mode !== 'maintenance') await this.restoreVoices();
      return;
    }
    state.phase = 'restoring';
    this.store.save();
    for (const [id, saved] of Object.entries(state.channels)) {
      const channel = await this.guild.channels.fetch(id).catch(error => {
        if (error.code === 10003) return null;
        throw error;
      });
      if (channel) {
        const originals = new Map(saved.overwrites.map(overwrite => [overwrite.id, overwrite]));
        const restored = [...channel.permissionOverwrites.cache.values()].flatMap(overwrite => {
          const original = originals.get(overwrite.id);
          const allow = (overwrite.allow.bitfield & ~postingMask) | BigInt(original?.allow ?? 0);
          const deny = (overwrite.deny.bitfield & ~postingMask) | BigInt(original?.deny ?? 0);
          if (!original && allow === 0n && deny === 0n) return [];
          return [{ id: overwrite.id, type: overwrite.type, allow, deny }];
        });
        const existing = new Set(restored.map(overwrite => overwrite.id));
        for (const original of saved.overwrites) {
          if (existing.has(original.id)) continue;
          const exists = original.type === OverwriteType.Role
            ? this.guild.roles.cache.has(original.id)
            : await this.guild.members.fetch(original.id).then(() => true, error => {
              if (error.code === 10007) return false;
              throw error;
            });
          if (exists) restored.push({ ...original, allow: BigInt(original.allow), deny: BigInt(original.deny) });
        }
        await channel.permissionOverwrites.set(restored, 'Continental Chat Boss: restore lockdown permissions');
      }
      delete state.channels[id];
      this.store.save();
      this.audit('channel-restored', { channelId: id });
    }
    if (mode === 'maintenance') await this.announceMaintenanceComplete();
    else await this.restoreVoices();
    this.store.value.lockdown = null;
    this.store.save();
  }
}

export async function setSlowmode(channel, seconds, reason) {
  if (!channel || typeof channel.setRateLimitPerUser !== 'function') {
    throw new Error('Slowmode is not supported in this channel.');
  }
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 30) {
    throw new Error('Slowmode must be a whole number from 0 to 30 seconds; 0 disables it.');
  }
  await channel.setRateLimitPerUser(seconds, reason);
}

export async function purgeMessages(channel, { count, before }, progress = async () => {}) {
  let deleted = 0;
  let cursor = before;
  while (count === null || deleted < count) {
    const limit = count === null ? 100 : Math.min(100, count - deleted);
    const messages = await channel.messages.fetch({ limit, before: cursor, cache: false });
    if (!messages.size) break;
    const ordered = [...messages.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
    cursor = ordered[0].id;
    // Sequential deletion also supports messages older than Discord's bulk-delete limit.
    for (const message of ordered) {
      await message.delete();
      deleted++;
      await progress(deleted);
    }
  }
  return deleted;
}

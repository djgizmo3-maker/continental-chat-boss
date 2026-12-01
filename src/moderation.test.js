import assert from 'node:assert/strict';
import test from 'node:test';
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { Lockdown, postingMask, setSlowmode } from './moderation.js';

test('slowmode supports disabling, intermediate intervals, and the 30-second limit', async () => {
  const calls = [];
  const channel = { setRateLimitPerUser: async (...args) => { calls.push(args); } };
  for (const seconds of [0, 15, 30]) {
    await setSlowmode(channel, seconds, 'moderator request');
  }
  assert.deepEqual(calls, [
    [0, 'moderator request'],
    [15, 'moderator request'],
    [30, 'moderator request'],
  ]);
});

test('slowmode rejects out-of-range and non-integer intervals before changing Discord', async () => {
  const channel = { setRateLimitPerUser: async () => assert.fail('Must not update Discord') };
  for (const seconds of [-1, 31, 21600, 1.5]) {
    await assert.rejects(setSlowmode(channel, seconds, 'moderator request'), /0 to 30 seconds/);
  }
});

function voiceFixture(guildName = 'Continental Gaming') {
  const voices = new Map();
  const channels = new Map();
  const calls = [];
  const events = [];
  const announcements = [];
  let saved;
  const store = {
    value: { version: 1, guildId: 'guild', lockdown: null },
    save() { saved = structuredClone(this.value); },
  };
  const guild = {
    id: 'guild',
    name: guildName,
    voiceStates: { cache: voices },
    channels: { fetch: async id => id ? channels.get(id) : channels },
    roles: { cache: new Map([['guild', {}]]) },
  };
  const audit = (event, details) => events.push({ event, ...details });
  const lockdown = new Lockdown(store, guild, audit);
  function addVoice(id, { admin = false, bot = false, muted = false, selfMute = false } = {}) {
    const voice = {
      id, channelId: 'voice-channel', serverMute: muted, selfMute,
      member: {
        user: { bot },
        permissions: { has: permission => admin && permission === P.Administrator },
      },
      async setMute(value) {
        assert.ok(Object.hasOwn(saved.voiceMutes, id), 'Save original mute before changing Discord');
        calls.push([id, value]);
        this.serverMute = value;
      },
    };
    voices.set(id, voice);
    return voice;
  }
  function restart() {
    store.value = structuredClone(saved);
    return new Lockdown(store, guild, audit);
  }
  function addChannel(id, type = ChannelType.GuildText) {
    const channel = {
      id, name: id, type, edits: [],
      isThread: () => type === ChannelType.PublicThread,
      isVoiceBased: () => [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(type),
      fetch: async () => channel,
      permissionOverwrites: {
        cache: new Map([['guild', {
          id: 'guild', type: OverwriteType.Role,
          allow: { bitfield: P.SendMessages | P.ViewChannel }, deny: { bitfield: 0n },
        }]]),
        async set(overwrites) {
          channel.edits.push(overwrites);
          this.cache = new Map(overwrites.map(overwrite => [overwrite.id, {
            ...overwrite, allow: { bitfield: overwrite.allow }, deny: { bitfield: overwrite.deny },
          }]));
        },
      },
      async send(payload) {
        if (channel.failSend) throw new Error('Cannot send announcement');
        if (saved.lockdown.phase === 'restoring') {
          assert.deepEqual(saved.lockdown.channels, {}, 'Restore all channels before announcing city online');
          assert.equal(payload.nonce, saved.lockdown.onlineAnnouncementNonce);
          assert.equal(payload.enforceNonce, true);
        } else {
          assert.ok(Object.hasOwn(saved.lockdown.channels, id), 'Save permissions before announcing');
        }
        announcements.push({ channelId: id, ...payload });
        return { id: `announcement-${announcements.length}` };
      },
    };
    channels.set(id, channel);
    return channel;
  }
  return { lockdown, store, voices, calls, events, announcements, addVoice, addChannel, restart };
}

test('lockdown mutes non-admin humans and restores only its own server mutes', async () => {
  const fixture = voiceFixture();
  const member = fixture.addVoice('member', { selfMute: true });
  const alreadyMuted = fixture.addVoice('already-muted', { muted: true });
  const admin = fixture.addVoice('admin', { admin: true });
  const bot = fixture.addVoice('bot', { bot: true });
  await fixture.lockdown.enable();
  assert.equal(member.serverMute, true);
  assert.equal(admin.serverMute, false);
  assert.equal(bot.serverMute, false);

  await fixture.restart().enable();
  await fixture.lockdown.disable();
  assert.deepEqual(fixture.calls, [['member', true], ['member', false]]);
  assert.equal(member.selfMute, true);
  assert.equal(alreadyMuted.serverMute, true);
  assert.deepEqual(fixture.store.value.voiceMutes, {});
  assert.equal(fixture.store.value.lockdown, null);
});

test('lockdown covers voice joins and moves, and re-mutes without replacing the original state', async () => {
  const fixture = voiceFixture();
  await fixture.lockdown.enable();
  const member = fixture.addVoice('late-join');
  await fixture.lockdown.protectVoice(member.id);
  member.channelId = 'another-voice-channel';
  await fixture.lockdown.protectVoice(member.id);
  member.serverMute = false;
  await fixture.lockdown.protectVoice(member.id);
  assert.deepEqual(fixture.calls, [['late-join', true], ['late-join', true]]);
  assert.equal(fixture.store.value.voiceMutes[member.id], false);
  await fixture.lockdown.disable();
  assert.equal(member.serverMute, false);
});

test('disconnected members retain pending restoration across a restart and restore on rejoin', async () => {
  const fixture = voiceFixture();
  const member = fixture.addVoice('member');
  await fixture.lockdown.enable();
  fixture.voices.delete(member.id);
  await fixture.lockdown.disable();
  assert.equal(fixture.store.value.lockdown, null);
  assert.deepEqual(fixture.store.value.voiceMutes, { member: false });

  const restarted = fixture.restart();
  await restarted.restoreVoices();
  const rejoined = fixture.addVoice('member', { muted: true });
  await restarted.protectVoice(rejoined.id);
  assert.equal(rejoined.serverMute, false);
  assert.deepEqual(fixture.store.value.voiceMutes, {});
});

test('a disconnect during a mute request is logged and enforcement resumes on rejoin', async () => {
  const fixture = voiceFixture();
  const member = fixture.addVoice('member');
  const setMute = member.setMute;
  member.setMute = async () => {
    member.channelId = null;
    throw Object.assign(new Error('Not connected to voice'), { code: 40032 });
  };
  await fixture.lockdown.enable();
  assert.ok(fixture.events.some(event => event.event === 'voice-mute-deferred'));
  member.setMute = setMute;
  member.channelId = 'voice-channel';
  await fixture.lockdown.protectVoice(member.id);
  assert.equal(member.serverMute, true);
  await fixture.lockdown.disable();
  assert.equal(member.serverMute, false);
});

test('voice permission failures surface and preserve saved state for a retry', async () => {
  const fixture = voiceFixture();
  const member = fixture.addVoice('member');
  const setMute = member.setMute;
  member.setMute = async () => { throw new Error('Missing Permissions'); };
  await assert.rejects(fixture.lockdown.enable(), /Could not mute voice member member: Missing Permissions/);
  assert.equal(fixture.store.value.lockdown.phase, 'applying');
  assert.equal(fixture.store.value.voiceMutes.member, false);
  member.setMute = setMute;
  await fixture.restart().enable();

  member.setMute = async () => { throw new Error('Missing Permissions'); };
  await assert.rejects(fixture.lockdown.disable(), /Could not unmute voice member member: Missing Permissions/);
  assert.equal(fixture.store.value.lockdown.phase, 'restoring');
  assert.equal(fixture.store.value.voiceMutes.member, false);
  member.setMute = setMute;
  await fixture.restart().disable();
  assert.equal(member.serverMute, false);
  assert.deepEqual(fixture.store.value.voiceMutes, {});
});

test('voice restoration from one server does not affect a different server', async () => {
  const first = voiceFixture();
  const second = voiceFixture();
  const firstMember = first.addVoice('shared-member');
  const secondMember = second.addVoice('shared-member');
  await first.lockdown.enable();
  await second.lockdown.enable();
  await first.lockdown.disable();
  assert.equal(firstMember.serverMute, false);
  assert.equal(secondMember.serverMute, true);
  assert.equal(second.store.value.voiceMutes['shared-member'], false);
});

test('maintenance locks all text areas but posts only in #announcement without changing voice or categories', async () => {
  const fixture = voiceFixture();
  const text = fixture.addChannel('text');
  const news = fixture.addChannel('announcement', ChannelType.GuildAnnouncement);
  const liveNews = fixture.addChannel('live-announcements');
  const forum = fixture.addChannel('forum', ChannelType.GuildForum);
  const media = fixture.addChannel('media', ChannelType.GuildMedia);
  const voice = fixture.addChannel('voice', ChannelType.GuildVoice);
  const stage = fixture.addChannel('stage', ChannelType.GuildStageVoice);
  const category = fixture.addChannel('category', ChannelType.GuildCategory);
  const thread = fixture.addChannel('thread', ChannelType.PublicThread);
  const member = fixture.addVoice('member');
  const muted = fixture.addVoice('muted', { muted: true });

  await fixture.lockdown.enable('maintenance');
  for (const channel of [text, news, liveNews, forum, media]) {
    const overwrite = channel.permissionOverwrites.cache.get('guild');
    assert.equal(overwrite.allow.bitfield & postingMask, 0n);
    assert.equal(overwrite.deny.bitfield & postingMask, postingMask);
  }
  for (const channel of [voice, stage, category, thread]) assert.equal(channel.edits.length, 0);
  assert.deepEqual(fixture.announcements.map(message => message.channelId), ['announcement']);
  const expectedContent = `@everyone

🔒 **SERVER LOCKDOWN | CITY MAINTENANCE**

The Continental Gaming Discord server is temporarily **LOCKED** while the City undergoes maintenance.

Normal chat functionality will resume once maintenance is complete and the City is back online.

Thank you for your patience and understanding!

**— Continental Gaming Management**`;
  for (const message of fixture.announcements) {
    assert.equal(message.content, expectedContent);
    assert.deepEqual(message.allowedMentions, { parse: ['everyone'] });
  }
  await fixture.lockdown.protectVoice(member.id);
  await fixture.lockdown.protectVoice(muted.id);
  await fixture.lockdown.disable('maintenance');
  for (const channel of [text, news, liveNews, forum, media]) {
    const overwrite = channel.permissionOverwrites.cache.get('guild');
    assert.equal(overwrite.allow.bitfield, P.SendMessages | P.ViewChannel);
    assert.equal(overwrite.deny.bitfield, 0n);
  }
  for (const channel of [voice, stage, category, thread]) assert.equal(channel.edits.length, 0);
  assert.deepEqual(fixture.calls, []);
  assert.equal(member.serverMute, false);
  assert.equal(muted.serverMute, true);
  assert.equal(fixture.store.value.lockdown, null);
});

test('maintenance retains its destination after rename and restart, and locks new channels without pinging them', async () => {
  const fixture = voiceFixture();
  const text = fixture.addChannel('announcement');
  await fixture.lockdown.enable('maintenance');
  text.name = 'renamed-during-maintenance';
  const restarted = fixture.restart();
  await restarted.enable('maintenance');
  await restarted.protect(text);
  assert.equal(fixture.announcements.length, 1);
  const added = fixture.addChannel('new-text');
  await restarted.protect(added);
  await restarted.protect(added);
  assert.deepEqual(fixture.announcements.map(message => message.channelId), ['announcement']);
  assert.equal(added.permissionOverwrites.cache.get('guild').deny.bitfield & postingMask, postingMask);
  await restarted.disable('maintenance');
  text.name = 'announcement';
  await restarted.enable('maintenance');
  assert.equal(fixture.announcements.length, 3);
});

test('maintenance reports failed announcements, attempts other channels, and retries only missing posts', async () => {
  const fixture = voiceFixture();
  const failed = fixture.addChannel('announcement');
  failed.failSend = true;
  const working = fixture.addChannel('working');
  await assert.rejects(fixture.lockdown.enable('maintenance'), /1 maintenance channel\(s\) failed/);
  assert.deepEqual(fixture.announcements, []);
  assert.equal(working.permissionOverwrites.cache.get('guild').deny.bitfield & postingMask, postingMask);
  assert.ok(fixture.events.some(event => event.event === 'maintenance-channel-failed' && event.channelId === 'announcement'));
  assert.equal(fixture.store.value.lockdown.phase, 'applying');
  failed.failSend = false;
  await fixture.restart().enable('maintenance');
  assert.deepEqual(fixture.announcements.map(message => message.channelId), ['announcement']);
  assert.equal(fixture.store.value.lockdown.phase, 'active');
});

test('maintenance rejects missing or ambiguous announcement channels before changing permissions', async () => {
  for (const count of [0, 2]) {
    const fixture = voiceFixture();
    const text = fixture.addChannel('text');
    for (let index = 0; index < count; index++) {
      fixture.addChannel(`candidate-${index}`).name = 'announcement';
    }
    await assert.rejects(fixture.lockdown.enable('maintenance'), /exactly one.*#announcement/);
    assert.equal(fixture.store.value.lockdown, null);
    assert.equal(text.edits.length, 0);
    assert.deepEqual(fixture.announcements, []);
  }
});

test('an active broadcast-era maintenance lockdown migrates without reposting its existing announcement', async () => {
  const fixture = voiceFixture();
  fixture.addChannel('announcement');
  fixture.addChannel('text');
  await fixture.lockdown.enable('maintenance');
  delete fixture.store.value.lockdown.announcementChannelId;
  fixture.store.value.lockdown.announcements.text = 'legacy-broadcast-message';
  fixture.store.save();
  const restarted = fixture.restart();
  await restarted.enable('maintenance');
  const added = fixture.addChannel('new-text');
  await restarted.protect(added);
  assert.deepEqual(fixture.announcements.map(message => message.channelId), ['announcement']);
  assert.equal(fixture.store.value.lockdown.announcementChannelId, 'announcement');
  assert.equal(added.permissionOverwrites.cache.get('guild').deny.bitfield & postingMask, postingMask);
});

test('regular and maintenance lockdown cannot replace or restore each other', async () => {
  const fixture = voiceFixture();
  fixture.addVoice('member');
  await fixture.lockdown.enable();
  // Saved lockdowns from before mode support must still resume as regular lockdowns.
  delete fixture.store.value.lockdown.mode;
  fixture.store.save();
  const restarted = fixture.restart();
  await restarted.enable();
  await assert.rejects(restarted.enable('maintenance'), /\/lockdown action:Disable first/);
  await assert.rejects(restarted.disable('maintenance'), /\/lockdown action:Disable first/);
  await restarted.disable();
  fixture.addChannel('announcement');
  await restarted.enable('maintenance');
  await assert.rejects(restarted.enable(), /\/maintenance action:Disable first/);
  await assert.rejects(restarted.disable(), /\/maintenance action:Disable first/);
  await restarted.disable('maintenance');
});

test('maintenance disable posts the exact city-online message only in the saved announcement channel', async () => {
  const fixture = voiceFixture();
  const announcement = fixture.addChannel('announcement');
  fixture.addChannel('text');
  await fixture.lockdown.enable('maintenance');
  announcement.name = 'renamed-during-maintenance';
  await fixture.lockdown.disable('maintenance');
  assert.equal(fixture.announcements.length, 2);
  const message = fixture.announcements[1];
  assert.equal(message.channelId, announcement.id);
  assert.equal(message.content, `@everyone

🟢 **CITY ONLINE | SERVER UNLOCKED**

Maintenance is complete, and the City is officially **BACK ONLINE!**

Discord chat functionality has been restored, and everyone is welcome to join the City.

Thank you for your patience, and welcome back to the streets of Continental Gaming!

**— Continental Gaming Management**`);
  assert.deepEqual(message.allowedMentions, { parse: ['everyone'] });
  assert.ok(fixture.events.some(event => event.event === 'maintenance-complete-announcement-posted'));
  await fixture.lockdown.disable('maintenance');
  await fixture.restart().disable('maintenance');
  assert.equal(fixture.announcements.length, 2);
});

test('a failed city-online post retains restoration state and can be retried after restart', async () => {
  const fixture = voiceFixture();
  const announcement = fixture.addChannel('announcement');
  const text = fixture.addChannel('text');
  await fixture.lockdown.enable('maintenance');
  announcement.failSend = true;
  await assert.rejects(fixture.lockdown.disable('maintenance'), /Text permissions are restored.*city-online announcement failed/);
  assert.equal(fixture.store.value.lockdown.phase, 'restoring');
  assert.deepEqual(fixture.store.value.lockdown.channels, {});
  assert.equal(text.permissionOverwrites.cache.get('guild').allow.bitfield & P.SendMessages, P.SendMessages);
  const nonce = fixture.store.value.lockdown.onlineAnnouncementNonce;
  const edits = text.edits.length;
  announcement.failSend = false;
  await fixture.restart().disable('maintenance');
  assert.equal(text.edits.length, edits);
  assert.equal(fixture.announcements[1].nonce, nonce);
  assert.equal(fixture.store.value.lockdown, null);
});

test('maintenance does not announce city online when any text restoration fails', async () => {
  const fixture = voiceFixture();
  fixture.addChannel('announcement');
  const text = fixture.addChannel('text');
  await fixture.lockdown.enable('maintenance');
  const set = text.permissionOverwrites.set;
  text.permissionOverwrites.set = async () => { throw new Error('Cannot restore permissions'); };
  await assert.rejects(fixture.lockdown.disable('maintenance'), /Cannot restore permissions/);
  assert.equal(fixture.announcements.length, 1);
  assert.ok(fixture.store.value.lockdown.channels.text);
  text.permissionOverwrites.set = set;
  await fixture.restart().disable('maintenance');
  assert.equal(fixture.announcements.length, 2);
});

test('a saved city-online message is not reposted when restart resumes final state cleanup', async () => {
  const fixture = voiceFixture();
  fixture.addChannel('announcement');
  await fixture.lockdown.enable('maintenance');
  const save = fixture.store.save;
  fixture.store.save = function () {
    if (this.value.lockdown === null) throw new Error('Simulated shutdown before final state save');
    save.call(this);
  };
  await assert.rejects(fixture.lockdown.disable('maintenance'), /Simulated shutdown/);
  fixture.store.save = save;
  const restarted = fixture.restart();
  assert.ok(fixture.store.value.lockdown.onlineAnnouncementId);
  await restarted.disable('maintenance');
  assert.equal(fixture.announcements.length, 2);
  assert.equal(fixture.store.value.lockdown, null);
});

test('maintenance messages use each server name without allowing its Markdown to change the formatting', async () => {
  const fixture = voiceFixture('Harbor *City*');
  fixture.addChannel('announcement');
  await fixture.lockdown.enable('maintenance');
  await fixture.lockdown.disable('maintenance');
  const [locked, unlocked] = fixture.announcements;
  assert.ok(locked.content.includes('The Harbor \\*City\\* Discord server'));
  assert.ok(unlocked.content.includes('streets of Harbor \\*City\\*!'));
  for (const message of [locked, unlocked]) {
    assert.ok(message.content.endsWith('**— Harbor \\*City\\* Management**'));
    assert.ok(!message.content.includes('Continental Gaming'));
  }
});

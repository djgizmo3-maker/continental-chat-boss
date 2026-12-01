import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';

const command = (name, description) => new SlashCommandBuilder()
  .setName(name).setDescription(description)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(0);

export const commands = [
  command('lockdown', 'Block non-admin posting and mute non-admin voice members, or restore lockdown changes.')
    .addStringOption(option => option.setName('action').setDescription('Enable or disable lockdown')
      .setRequired(true).addChoices({ name: 'Enable', value: 'enable' }, { name: 'Disable', value: 'disable' })),
  command('maintenance', 'Lock all text areas; post city maintenance only in #announcement. Voice stays unchanged.')
    .addStringOption(option => option.setName('action').setDescription('Enable or disable maintenance lockdown')
      .setRequired(true).addChoices({ name: 'Enable', value: 'enable' }, { name: 'Disable', value: 'disable' })),
  command('slowmode', 'Set slowmode in this channel; 0 disables it.')
    .addIntegerOption(option => option.setName('seconds').setDescription('Seconds between messages (0 to 30; 0 disables)')
      .setMinValue(0).setMaxValue(30).setRequired(true)),
  command('purge', 'Permanently delete recent messages or all history in this channel.')
    .addIntegerOption(option => option.setName('count').setDescription('Number of recent messages to delete').setMinValue(1))
    .addBooleanOption(option => option.setName('all').setDescription('Delete ALL existing history, including pinned messages')),
].map(builder => builder.toJSON());

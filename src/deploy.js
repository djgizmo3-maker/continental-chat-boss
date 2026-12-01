import { REST, Routes } from 'discord.js';
import { configFrom } from './config.js';
import { commands } from './commands.js';

const config = configFrom(process.env);
try {
  await new REST().setToken(config.token).put(
    Routes.applicationCommands(config.clientId), { body: commands },
  );
  console.log('Registered global /lockdown, /maintenance, /slowmode, and /purge commands.');
} catch (error) {
  console.error(`Command registration failed: ${String(error.message).replaceAll(config.token, '[REDACTED]')}`);
  process.exitCode = 1;
}

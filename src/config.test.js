import assert from 'node:assert/strict';
import test from 'node:test';
import { configFrom } from './config.js';

test('config requires an application ID and token but no server ID', () => {
  assert.deepEqual(configFrom({
    DISCORD_TOKEN: 'token',
    DISCORD_CLIENT_ID: '11111111111111111',
  }), {
    token: 'token',
    clientId: '11111111111111111',
  });
});

test('config rejects an invalid application ID', () => {
  assert.throws(() => configFrom({
    DISCORD_TOKEN: 'token',
    DISCORD_CLIENT_ID: 'not-an-id',
  }), /DISCORD_CLIENT_ID must be a Discord ID/);
});

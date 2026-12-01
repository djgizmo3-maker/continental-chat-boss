import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class StateStore {
  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      this.value = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.value = { version: 1, guildId: null, lockdown: null };
    }
    if (this.value.version !== 1 || !Object.hasOwn(this.value, 'lockdown')) {
      throw new Error('Unsupported or damaged lockdown state; restore a backup before starting.');
    }
  }

  save() {
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.value, null, 2), { mode: 0o600, flush: true });
    renameSync(`${this.path}.tmp`, this.path);
  }
}

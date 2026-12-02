import { randomBytes } from 'node:crypto';
import type { SaltSource } from './types.js';

/** Process-local salts: a random 32-byte salt per UTC day, kept in memory. */
export function memorySaltSource(): SaltSource {
  const salts = new Map<string, Uint8Array>();
  return {
    saltFor(day) {
      let salt = salts.get(day);
      if (salt === undefined) {
        salt = new Uint8Array(randomBytes(32));
        salts.set(day, salt);
      }
      return salt;
    },
  };
}

import { createHash } from 'node:crypto';
import type { IdentitySource } from '../profiles.js';
import type { SaltSource } from './types.js';
import { utcDay } from './time.js';

export interface Identity {
  userId?: string;
  ip?: string;
  userAgent?: string;
}

/** The event's day is closed: its salt is gone, so it is not recorded. */
export class DayClosedError extends Error {
  readonly code = 'day_closed';
  constructor(readonly day: string) {
    super(`ingest: day ${day} is closed`);
    this.name = 'DayClosedError';
  }
}

/**
 * Daily visitor hash, byte layout per spec "Visitor hash":
 * sha256(salt ‖ app ‖ 0x00 ‖ identity)[0..16] as 32 lowercase hex chars,
 * identity being `u:<user id>` or `a:<ip>` ‖ 0x00 ‖ `<user agent>`.
 * Returns null when no allowed identity source is available, and throws
 * `DayClosedError` when the day is closed.
 */
export async function visitorHash(
  order: readonly IdentitySource[],
  identity: Identity,
  app: string,
  at: number,
  salts: SaltSource,
): Promise<string | null> {
  const bytes = identityBytes(order, identity);
  if (bytes === null) return null;
  const day = utcDay(at);
  const salt: unknown = await salts.saltFor(day);
  if (salt === null) throw new DayClosedError(day);
  if (!(salt instanceof Uint8Array) || salt.length !== 32) {
    throw new TypeError(
      'ingest: salt must be a Uint8Array of exactly 32 bytes',
    );
  }
  const digest = createHash('sha256')
    .update(salt)
    .update(app, 'utf8')
    .update(Uint8Array.of(0))
    .update(bytes)
    .digest();
  return digest.subarray(0, 16).toString('hex');
}

function identityBytes(
  order: readonly IdentitySource[],
  id: Identity,
): Buffer | null {
  for (const source of order) {
    if (source === 'user_id' && id.userId !== undefined) {
      return Buffer.from(`u:${id.userId}`, 'utf8');
    }
    if (source === 'ip_ua' && id.ip !== undefined) {
      return Buffer.from(`a:${id.ip}\u0000${id.userAgent ?? ''}`, 'utf8');
    }
  }
  return null;
}

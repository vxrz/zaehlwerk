export type StoreErrorCode =
  | 'invalid_prefix'
  | 'invalid_migration'
  | 'invalid_dialect'
  | 'unsupported_database';

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

const PREFIX = /^[a-z0-9_]{1,16}$/;

/**
 * Validates a table prefix. Every place that pastes a prefix into SQL
 * must call this first; it is what keeps the pasting safe.
 */
export function validatePrefix(prefix: string): string {
  if (typeof prefix !== 'string' || !PREFIX.test(prefix)) {
    throw new StoreError(
      'invalid_prefix',
      'table prefix must match [a-z0-9_]{1,16}',
    );
  }
  return prefix;
}

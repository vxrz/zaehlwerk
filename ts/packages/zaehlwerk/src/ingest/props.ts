import type { PropValue } from './types.js';

const MAX_STRING = 64;

/**
 * Keeps only allow-listed keys with string (max 64 chars), finite number or
 * boolean values. Returns null when nothing is left.
 */
export function filterProps(
  props: Record<string, unknown> | undefined,
  allowed: readonly string[] | undefined,
): Record<string, PropValue> | null {
  if (props === undefined || allowed === undefined) return null;
  // Callers outside the type system may pass anything; only a record counts.
  const given: unknown = props;
  if (typeof given !== 'object' || given === null || Array.isArray(given))
    return null;
  const out: Record<string, PropValue> = {};
  for (const key of allowed) {
    if (!Object.hasOwn(props, key)) continue;
    const value = props[key];
    if (
      (typeof value === 'string' && value.length <= MAX_STRING) ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

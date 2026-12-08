import type { NumericProp, PropValue } from './types.js';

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

/**
 * Keeps the declared numeric props whose value is a safe integer, clamped
 * to the bounds; any other value is dropped (decision 0017). Returns null
 * when nothing is left.
 */
export function filterNumeric(
  props: Record<string, unknown> | undefined,
  declared: Record<string, NumericProp> | undefined,
): Record<string, number> | null {
  if (props === undefined || declared === undefined) return null;
  const out: Record<string, number> = {};
  for (const [key, { min, max }] of Object.entries(declared)) {
    if (!Object.hasOwn(props, key)) continue;
    const value = props[key];
    if (typeof value === 'number' && Number.isSafeInteger(value))
      out[key] = Math.min(max, Math.max(min, value));
  }
  return Object.keys(out).length > 0 ? out : null;
}

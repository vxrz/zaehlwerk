/**
 * Annotations: short operator notes on a day (spec "Storage, rollups and
 * retention", "Annotations"). The text is typed by the host; nothing here
 * reads an event, a request or an identity.
 */

/** The longest text, in Unicode code points. */
export const ANNOTATION_MAX_TEXT = 200;
/** The most annotations one listing returns. */
export const ANNOTATION_MAX_LIST = 1000;

export interface AnnotationInput {
  /** A real date, `YYYY-MM-DD` (UTC day). */
  day: string;
  /** 1 to 200 characters, one line. Operators must not put personal data in it. */
  text: string;
}

export interface Annotation {
  id: number;
  day: string;
  text: string;
  /** Ms UTC. */
  created_at: number;
}

/** A refused annotation or listing; nothing was stored. */
export class AnnotationError extends Error {
  readonly code = 'invalid_annotation';
  constructor(message: string) {
    super(`zaehlwerk: invalid annotation: ${message}`);
    this.name = 'AnnotationError';
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Control characters, line and paragraph separators and bidi overrides:
// one plain line of text, which cannot reorder what is around it.
const FORBIDDEN = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;

/** `day` itself when it is a real date, else an `AnnotationError`. */
export function checkDay(day: unknown, what = 'day'): string {
  if (typeof day !== 'string' || !DATE.test(day))
    throw new AnnotationError(`${what} must be a date, YYYY-MM-DD`);
  const t = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day)
    throw new AnnotationError(`${day} is not a real date`);
  return day;
}

/** The trimmed text when it is 1 to 200 characters on one line. */
export function checkText(text: unknown): string {
  if (typeof text !== 'string')
    throw new AnnotationError('text must be a string');
  const trimmed = text.trim();
  const length = Array.from(trimmed).length;
  if (length === 0) throw new AnnotationError('text must not be empty');
  if (length > ANNOTATION_MAX_TEXT)
    throw new AnnotationError(
      `text is ${String(length)} characters; the longest allowed is ${String(ANNOTATION_MAX_TEXT)}`,
    );
  if (FORBIDDEN.test(trimmed))
    throw new AnnotationError(
      'text must be one line without control characters',
    );
  return trimmed;
}

/** The checked input, or an `AnnotationError`. */
export function checkAnnotation(input: unknown): AnnotationInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new AnnotationError('give { day, text }');
  const o = input as Record<string, unknown>;
  for (const key of Object.keys(o))
    if (key !== 'day' && key !== 'text')
      throw new AnnotationError(`unknown member ${key}`);
  return { day: checkDay(o.day), text: checkText(o.text) };
}

/** A checked, ordered period of days. */
export function checkPeriod(
  from: unknown,
  to: unknown,
): { from: string; to: string } {
  const a = checkDay(from, 'from');
  const b = checkDay(to, 'to');
  if (a > b) throw new AnnotationError('from must not be after to');
  return { from: a, to: b };
}

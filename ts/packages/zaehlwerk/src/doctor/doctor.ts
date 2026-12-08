import { readFileSync } from 'node:fs';
import { describeConfiguration } from '../compliance/describe.js';
import { resolveProfile } from '../core/config.js';
import type { JobStatus } from '../jobs/index.js';

export type FindingSeverity = 'error' | 'warning' | 'info';

/** One thing a host should look at. Codes are stable kebab-case strings. */
export interface DoctorFinding {
  code: string;
  severity: FindingSeverity;
  message: string;
  /** The guide section that explains the finding and the fix. */
  link: string;
}

export interface DoctorOptions {
  /** Path of a compliance annex (Markdown) whose fingerprint is checked. */
  annex?: string;
}

/**
 * What a running instance has seen since it started. Booleans only: no
 * header value, path or address is kept.
 */
export interface RuntimeEvidence {
  /** An `X-Forwarded-For` header arrived while `trustProxy` was off. */
  forwardedSeen: boolean;
  /** A `POST` to a path ending in `/collect` outside `<basePath>/collect`. */
  misdirectedBeacon: boolean;
  /** The job status, or null when the database could not be read. */
  jobs: JobStatus | null;
}

const GUIDE =
  'https://github.com/vxrz/zaehlwerk/blob/main/docs/guide/typescript.md';

/** Every code, with its severity; a test keeps this and the spec in step. */
export const DOCTOR_CODES = {
  'config-invalid': 'error',
  'database-unavailable': 'error',
  'day-close-overdue': 'error',
  'proxy-headers-without-trust-proxy': 'warning',
  'identify-missing': 'warning',
  'collector-without-routes': 'error',
  'beacon-outside-base-path': 'warning',
  'access-log-off': 'warning',
  'annex-fingerprint-mismatch': 'error',
  'annex-unreadable': 'error',
} as const satisfies Record<string, FindingSeverity>;

export type DoctorCode = keyof typeof DOCTOR_CODES;

function finding(
  code: DoctorCode,
  message: string,
  severity: FindingSeverity = DOCTOR_CODES[code],
): DoctorFinding {
  return { code, severity, message, link: `${GUIDE}#${code}` };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const detail = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type Describable = Parameters<typeof describeConfiguration>[0];

const FINGERPRINT = /Fingerprint:\s*`?(sha256:[0-9a-f]{64})/i;

function checkAnnex(config: unknown, path: string): DoctorFinding[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return [
      finding(
        'annex-unreadable',
        `The annex ${path} cannot be read: ${detail(error)}`,
      ),
    ];
  }
  const given = FINGERPRINT.exec(text)?.[1];
  if (given === undefined)
    return [
      finding(
        'annex-unreadable',
        `The annex ${path} names no fingerprint (a line "Fingerprint: sha256:...").`,
      ),
    ];
  let running: string;
  try {
    running = describeConfiguration(config as Describable).fingerprint;
  } catch {
    return []; // config-invalid reports it
  }
  if (running === given) return [];
  return [
    finding(
      'annex-fingerprint-mismatch',
      `The annex ${path} was made for ${given}, but this configuration has the fingerprint ${running}; the annex no longer describes it.`,
    ),
  ];
}

/**
 * Checks a configuration, and with `runtime` what an instance has seen.
 * Reads no database and calls no callback; the one thing it opens is the
 * annex file, when asked. Never throws for a finding.
 */
export function diagnoseConfiguration(
  config: unknown,
  runtime?: RuntimeEvidence,
  options: DoctorOptions = {},
): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  if (!isObject(config))
    return [finding('config-invalid', 'The configuration must be an object.')];

  let profile;
  try {
    profile = resolveProfile(config.profile).profile;
  } catch (error) {
    return [finding('config-invalid', detail(error))];
  }

  const collector = config.collector;
  if (collector !== undefined && collector !== false) {
    const routes = isObject(collector) ? collector.routes : undefined;
    if (profile.collector.routes_required && routes === undefined)
      out.push(
        finding(
          'collector-without-routes',
          'The collector is on, but this profile accepts it only with collector.routes, the allow-list of routes.',
        ),
      );
  }

  if (
    profile.visitor.identity.includes('user_id') &&
    typeof config.identify !== 'function'
  )
    out.push(
      finding(
        'identify-missing',
        'This profile counts visitors by user id, but no identify function is set; visitors are counted by address and user agent only.',
      ),
    );

  const accessLog = config.accessLog ?? profile.access_log.enabled;
  if (accessLog === false)
    out.push(
      finding(
        'access-log-off',
        profile.access_log.required
          ? 'The access log is off, but this profile requires it.'
          : 'The access log is off: who looked at the analytics is not recorded.',
        profile.access_log.required ? 'error' : 'warning',
      ),
    );

  // A configuration the explained findings already refuse needs no second
  // message; anything else createZaehlwerk would refuse is reported as is.
  if (!out.some((f) => f.severity === 'error')) {
    try {
      describeConfiguration(config as Describable);
    } catch (error) {
      out.push(finding('config-invalid', detail(error)));
    }
  }

  if (options.annex !== undefined)
    out.push(...checkAnnex(config, options.annex));

  if (runtime !== undefined) {
    if (runtime.jobs === null)
      out.push(
        finding(
          'database-unavailable',
          'The database could not be read, so day close cannot be checked.',
        ),
      );
    else if (runtime.jobs.day_close_overdue)
      out.push(
        finding(
          'day-close-overdue',
          `Day close is overdue; the last closed day is ${runtime.jobs.last_day_close ?? 'none'}. Until it runs, salts and single events are kept longer than the profile promises.`,
        ),
      );
    if (runtime.forwardedSeen)
      out.push(
        finding(
          'proxy-headers-without-trust-proxy',
          'An X-Forwarded-For header arrived while trustProxy is off; every client behind the proxy counts as the proxy.',
        ),
      );
    if (runtime.misdirectedBeacon)
      out.push(
        finding(
          'beacon-outside-base-path',
          'A beacon was posted to a path ending in /collect that is not <basePath>/collect; the collector answers only under the base path.',
        ),
      );
  }
  return out;
}

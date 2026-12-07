import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diagnoseConfiguration } from './doctor.js';
import type { DoctorFinding } from './doctor.js';

const USAGE = 'usage: zaehlwerk doctor <config module> [--annex <file>]';

interface Instance {
  doctor(options?: { annex?: string }): Promise<DoctorFinding[]>;
  close?(): Promise<void>;
}

const isInstance = (v: unknown): v is Instance =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { doctor?: unknown }).doctor === 'function';

export function formatFindings(findings: readonly DoctorFinding[]): string {
  if (findings.length === 0) return 'zaehlwerk doctor: no findings';
  return findings
    .map((f) => `${f.severity} ${f.code}: ${f.message}\n  ${f.link}`)
    .join('\n');
}

/**
 * `doctor <module> [--annex <file>]`: imports the module, whose default
 * export is a Zählwerk instance or a configuration object, and returns the
 * report and the exit code (1 on any error-severity finding or bad usage).
 */
export async function runDoctorCli(
  args: readonly string[],
): Promise<{ output: string; code: number }> {
  let module: string | undefined;
  let annex: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--annex') annex = args[++i];
    else if (module === undefined) module = a;
    else return { output: USAGE, code: 1 };
  }
  if (module === undefined || (args.includes('--annex') && !annex))
    return { output: USAGE, code: 1 };

  let exported: unknown;
  try {
    exported = (
      (await import(pathToFileURL(resolve(module)).href)) as {
        default?: unknown;
      }
    ).default;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      output: `zaehlwerk doctor: cannot import ${module}: ${why}`,
      code: 1,
    };
  }
  if (exported === undefined)
    return {
      output: `zaehlwerk doctor: ${module} has no default export (a Zählwerk instance or a configuration)`,
      code: 1,
    };

  const options = annex === undefined ? {} : { annex };
  let findings: DoctorFinding[];
  if (isInstance(exported)) {
    try {
      findings = await exported.doctor(options);
    } finally {
      await exported.close?.();
    }
  } else {
    findings = diagnoseConfiguration(exported, undefined, options);
  }
  return {
    output: formatFindings(findings),
    code: findings.some((f) => f.severity === 'error') ? 1 : 0,
  };
}

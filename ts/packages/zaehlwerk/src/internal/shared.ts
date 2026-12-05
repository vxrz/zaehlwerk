// Helpers shared by all adapters; no node: imports (zaehlwerk/web runs on
// Deno, Bun and Workers).
import type { Zaehlwerk } from '../core/index.js';

/** Whether a pathname is `basePath` or below it. */
export function inMount(pathname: string, basePath: string): boolean {
  if (basePath === '/') return true;
  return pathname === basePath || pathname.startsWith(`${basePath}/`);
}

/** Reports a failed `record()` through the core's warning path. */
export function recordFailed(zw: Zaehlwerk, error: unknown): void {
  zw.warn({
    code: 'record_failed',
    message: `Zählwerk: a view could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
    error,
  });
}

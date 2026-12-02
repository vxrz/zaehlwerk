/** Lowercase host of a referrer URL; no port, path or query. Null if invalid. */
export function referrerHost(referrer: string | undefined): string | null {
  if (referrer === undefined || referrer === '') return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host === '' ? null : host;
  } catch {
    return null;
  }
}

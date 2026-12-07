// zaehlwerk/browser: the cookieless page-view beacon (spec "Collector").
// It stores nothing on the device and sends only the route template and,
// on the first view of a page load, the external referrer. Keep it tiny:
// no imports, under 1 kB.

export interface BeaconOptions {
  /** The collector's full URL or path. Wins over `basePath`. */
  endpoint?: string;
  /**
   * The `basePath` Zählwerk is mounted at, as the browser sees it; the
   * beacon posts to `<basePath>/collect`. Default `/zw`. An absolute
   * path on the page's own origin, such as `/analytics`; the collector
   * takes same-origin requests only.
   */
  basePath?: string;
  /** Send nothing when the browser signals Global Privacy Control. */
  respectGpc?: boolean;
}

let referred = false;

/**
 * Sends one page view for `route`, a route template such as
 * `/processes/:id` (never the raw path). Returns whether it was handed to
 * the browser. Never throws.
 */
export function pageview(route: string, options: BeaconOptions = {}): boolean {
  try {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (options.respectGpc === true && nav.globalPrivacyControl === true)
      return false;
    const body: { route: string; referrer?: string } = { route };
    if (!referred) {
      referred = true;
      try {
        // Only an external referrer, and only its origin; the server keeps
        // its host at most.
        const ref = new URL(document.referrer).origin;
        if (ref !== location.origin) body.referrer = ref;
      } catch {
        // No referrer, or not a URL.
      }
    }
    const url =
      options.endpoint ??
      (options.basePath ?? '/zw').replace(/\/+$/, '') + '/collect';
    const data = JSON.stringify(body);
    if (typeof nav.sendBeacon === 'function' && nav.sendBeacon(url, data))
      return true;
    void fetch(url, {
      method: 'POST',
      body: data,
      keepalive: true,
      // Like sendBeacon: the session cookie lets identify() see the user.
      credentials: 'same-origin',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

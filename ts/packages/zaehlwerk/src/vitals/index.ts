// zaehlwerk/vitals: one Web Vitals sample per hard page load (spec
// "Collector", decision 0018). It stores nothing on the device and sends only the route
// template and three integers. Keep it small: no imports, under 1.5 kB.

export interface VitalsOptions {
  /** The collector; default `/zw/collect` (`<basePath>/collect`). */
  endpoint?: string;
  /** Send nothing when the browser signals Global Privacy Control. */
  respectGpc?: boolean;
}

type Entry = PerformanceEntry & {
  value?: number;
  hadRecentInput?: boolean;
  interactionId?: number;
};

// Set by the first call: the browser's entries belong to the document, so
// a second call (a soft navigation) would replay the first page's values.
let started = false;

/**
 * Observes LCP, INP and CLS and sends `{ route, vitals }` once, when the
 * page is first hidden. `route` is the route template of the page that
 * was loaded, such as `/processes/:id` (never the raw path). Only the
 * first call in a document does anything; later calls return a function
 * that does nothing. Returns a function that sends now and stops
 * observing; a single-page app may call it when it leaves the first
 * route. Never throws.
 */
export function vitals(route: string, options: VitalsOptions = {}): () => void {
  if (started) return () => 0;
  started = true;
  const v: Record<string, number> = {};
  const obs: [PerformanceObserver, (e: Entry) => void][] = [];
  let win = 0;
  let first = 0;
  let last = 0;
  let done = false;

  const observe = (type: string, fn: (e: Entry) => void, init = {}) => {
    try {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
      const o = new PerformanceObserver((l) => {
        l.getEntries().forEach(fn);
      });
      o.observe({ type, buffered: true, ...init });
      return obs.push([o, fn]);
    } catch {
      // Not supported here: that value is left out.
    }
  };

  const send = () => {
    if (done) return;
    done = true;
    try {
      for (const [o, fn] of obs) {
        o.takeRecords().forEach(fn);
        o.disconnect();
      }
      const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
      if (options.respectGpc && nav.globalPrivacyControl) return;
      // Integers: ms for LCP and INP, thousandths for CLS.
      for (const k in v) v[k] = Math.round(v[k] ?? 0);
      if (Object.keys(v).length)
        nav.sendBeacon(
          options.endpoint ?? '/zw/collect',
          JSON.stringify({ route, vitals: v }),
        );
    } catch {
      // Nothing is sent.
    }
  };

  observe('largest-contentful-paint', (e) => (v.lcp = e.startTime));
  // INP: the longest interaction (exact for fewer than 50 interactions).
  observe(
    'event',
    (e) => {
      if (e.interactionId) v.inp = Math.max(v.inp ?? 0, e.duration);
    },
    { durationThreshold: 40 },
  );
  // CLS: the largest session window (gaps under 1 s, at most 5 s long).
  if (
    observe('layout-shift', (e) => {
      if (e.hadRecentInput) return;
      const t = e.startTime;
      const shift = (e.value ?? 0) * 1e3;
      if (last && t - last < 1e3 && t - first < 5e3) win += shift;
      else {
        win = shift;
        first = t;
      }
      last = t;
      v.cls = Math.max(v.cls ?? 0, win);
    })
  )
    v.cls = 0;
  addEventListener('visibilitychange', () => {
    if (document.visibilityState == 'hidden') send();
  });
  addEventListener('pagehide', send);
  return send;
}

import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A fresh module: it remembers whether it was started in this document. */
const load = async () => (await import('./index.js')).vitals;

type Fed = Record<string, unknown>;

/** Stubs the browser: observers by entry type, listeners and the beacon. */
function browser(env: { types?: string[]; gpc?: boolean } = {}) {
  const sent: { url: string; data: string }[] = [];
  const observers = new Map<
    string,
    { cb: (l: { getEntries(): Fed[] }) => void; init: Fed; pending: Fed[] }
  >();
  const listeners = new Map<string, () => void>();
  const doc = { visibilityState: 'visible' };
  class FakeObserver {
    static supportedEntryTypes = env.types ?? [
      'largest-contentful-paint',
      'event',
      'layout-shift',
    ];
    private type = '';
    constructor(private cb: (l: { getEntries(): Fed[] }) => void) {}
    observe(init: Fed) {
      this.type = String(init.type);
      observers.set(this.type, { cb: this.cb, init, pending: [] });
    }
    takeRecords() {
      const o = observers.get(this.type);
      return o ? o.pending.splice(0) : [];
    }
    disconnect() {
      observers.delete(this.type);
    }
  }
  vi.stubGlobal('PerformanceObserver', FakeObserver);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', (type: string, fn: () => void) =>
    listeners.set(type, fn),
  );
  vi.stubGlobal('navigator', {
    globalPrivacyControl: env.gpc,
    sendBeacon: (url: string, data: string) => {
      sent.push({ url, data });
      return true;
    },
  });
  const feed = (type: string, ...entries: Fed[]) => {
    observers.get(type)?.cb({ getEntries: () => entries });
  };
  const hide = () => {
    doc.visibilityState = 'hidden';
    listeners.get('visibilitychange')?.();
  };
  return { sent, observers, listeners, feed, hide };
}

describe('vitals', () => {
  it('sends LCP, INP and CLS as integers once, when the page is hidden', async () => {
    const b = browser();
    const vitals = await load();
    vitals('/processes/:id');
    expect(b.observers.get('event')?.init).toMatchObject({
      durationThreshold: 40,
      buffered: true,
    });
    b.feed('largest-contentful-paint', { startTime: 900.4 });
    b.feed('largest-contentful-paint', { startTime: 1210.6 });
    b.feed(
      'event',
      { interactionId: 7, duration: 96 },
      { interactionId: 0, duration: 500 },
      { interactionId: 8, duration: 152 },
    );
    // Two session windows: 0.05 + 0.03, then 0.02 after a gap over 1 s.
    b.feed(
      'layout-shift',
      { startTime: 100, value: 0.05 },
      { startTime: 600, value: 0.03 },
      { startTime: 800, value: 0.4, hadRecentInput: true },
      { startTime: 3000, value: 0.02 },
    );
    expect(b.sent).toEqual([]);
    b.hide();
    b.listeners.get('pagehide')?.();
    expect(b.sent).toEqual([
      {
        url: '/zw/collect',
        data: '{"route":"/processes/:id","vitals":{"cls":80,"lcp":1211,"inp":152}}',
      },
    ]);
    expect(b.observers.size).toBe(0);
  });

  it('can be sent early, once', async () => {
    const b = browser({ types: ['layout-shift'] });
    const vitals = await load();
    const send = vitals('/a', { endpoint: '/admin/zw/collect' });
    send();
    send();
    b.hide();
    expect(b.sent).toEqual([
      { url: '/admin/zw/collect', data: '{"route":"/a","vitals":{"cls":0}}' },
    ]);
  });

  it('takes one sample per document: a second call does nothing', async () => {
    const b = browser();
    const vitals = await load();
    vitals('/a');
    b.feed('largest-contentful-paint', { startTime: 900 });
    // A soft navigation: buffered entries would replay the first page's.
    const second = vitals('/b');
    expect(b.observers.size).toBe(3);
    second();
    expect(b.sent).toEqual([]);
    b.hide();
    expect(b.sent).toEqual([
      {
        url: '/zw/collect',
        data: '{"route":"/a","vitals":{"cls":0,"lcp":900}}',
      },
    ]);
  });

  it('sends nothing without a value', async () => {
    const none = browser({ types: [] });
    (await load())('/a')();
    expect(none.sent).toEqual([]);
  });

  it('sends nothing under Global Privacy Control', async () => {
    const gpc = browser({ gpc: true });
    const send = (await load())('/a', { respectGpc: true });
    gpc.feed('largest-contentful-paint', { startTime: 800 });
    send();
    expect(gpc.sent).toEqual([]);
  });

  it('never throws where PerformanceObserver is missing', async () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    vi.stubGlobal('addEventListener', () => undefined);
    const vitals = await load();
    expect(() => {
      vitals('/a')();
    }).not.toThrow();
  });
});

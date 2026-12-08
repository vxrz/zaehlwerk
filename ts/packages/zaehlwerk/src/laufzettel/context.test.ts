import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../store/index.js';
import { loadProfiles } from '../profiles.js';
import type { JobsContext } from '../jobs/index.js';
import { WORKFLOW_DAY_CLOSE, laufzettel } from './index.js';
import type { JobInput, LaufzettelLike, WorkflowContextLike } from './index.js';

const seen = vi.hoisted(() => ({ opts: [] as unknown[] }));
vi.mock('../jobs/index.js', async (orig) => ({
  ...(await orig<typeof import('../jobs/index.js')>()),
  dayClose: (_store: unknown, opts: unknown) => {
    seen.opts.push(opts);
    return Promise.resolve({ days: 0, from: null, to: null });
  },
}));

describe('laufzettel(lz) day close inputs', () => {
  beforeEach(() => {
    seen.opts.length = 0;
  });

  it('passes the context inputs the built-in runner passes', async () => {
    let fn:
      ((c: WorkflowContextLike, i: JobInput) => Promise<unknown>) | undefined;
    const lz = {
      workflow: (name: string, _o: unknown, f: typeof fn) => {
        if (name === WORKFLOW_DAY_CLOSE) fn = f;
      },
    } as unknown as LaufzettelLike;
    const ctx: JobsContext = {
      store: {} as Store,
      profile: loadProfiles().product,
      props: { export: ['format'] },
      modules: { depth: 3 },
      utmSource: true,
      warn: () => {},
    };
    laufzettel(lz).bind(ctx);
    await fn?.({ step: (_k, f) => Promise.resolve(f()) }, { now: 1 });
    expect(seen.opts).toEqual([
      {
        now: 1,
        profile: ctx.profile,
        props: { export: ['format'] },
        modules: { depth: 3 },
        utmSource: true,
      },
    ]);
  });
});

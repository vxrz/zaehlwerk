import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { waitForAnswer } from './pg-sync.fixture.js';

describe('waitForAnswer', () => {
  it('keeps waiting after a notify that came without an answer', async () => {
    // The bridge's worker sets the flag and then notifies. The notify of one
    // call can arrive in the wait of the next, before that call is answered.
    const flag = new SharedArrayBuffer(4);
    const signal = new Int32Array(flag);
    const worker = new Worker(
      `const { workerData } = require('node:worker_threads');
       const s = new Int32Array(workerData);
       setTimeout(() => Atomics.notify(s, 0), 50);
       setTimeout(() => { Atomics.store(s, 0, 1); Atomics.notify(s, 0); }, 150);`,
      { eval: true, workerData: flag },
    );
    const t0 = performance.now();
    expect(waitForAnswer(signal, 5000)).toBe(true);
    expect(performance.now() - t0).toBeGreaterThan(100);
    await worker.terminate();
  });

  it('returns at once when the answer is already there', () => {
    const signal = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(signal, 0, 1);
    expect(waitForAnswer(signal, 5000)).toBe(true);
  });

  it('gives up when no answer comes in time', () => {
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const t0 = performance.now();
    expect(waitForAnswer(signal, 60)).toBe(false);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(55);
  });
});

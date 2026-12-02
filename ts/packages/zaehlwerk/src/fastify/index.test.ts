import { describe, expect, it } from 'vitest';
import { ADAPTER } from './index.js';

describe('zaehlwerk/fastify', () => {
  it('names the fastify adapter', () => {
    expect(ADAPTER).toBe('fastify');
  });
});

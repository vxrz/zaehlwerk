import { describe, expect, it } from 'vitest';
import { VERSION } from './index.js';

describe('zaehlwerk', () => {
  it('exposes a version string', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

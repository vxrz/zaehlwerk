import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAME } from './index.js';

describe('@zaehlwerk/dashboard', () => {
  it('exports its package name', () => {
    expect(DASHBOARD_NAME).toBe('@zaehlwerk/dashboard');
  });
});

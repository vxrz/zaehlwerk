import { afterEach, describe, expect, it } from 'vitest';
import { expectNoAxeViolations } from './axe.js';

const hosts: Element[] = [];
function host(inner: string): Element {
  const el = document.createElement('div');
  el.attachShadow({ mode: 'open' }).innerHTML = inner;
  document.body.append(el);
  hosts.push(el);
  return el;
}

afterEach(() => {
  for (const el of hosts.splice(0)) el.remove();
});

describe('expectNoAxeViolations', () => {
  it('passes accessible markup in a shadow root', async () => {
    await expectNoAxeViolations(host('<main><h1>Title</h1><p>Text</p></main>'));
  });

  it('fails on a violation inside the shadow root', async () => {
    const el = host('<main><h1>Title</h1><img src="data:," /></main>');
    await expect(expectNoAxeViolations(el)).rejects.toThrow(/image-alt/);
  });

  it('checks colour contrast', async () => {
    const el = host(
      '<main><h1>Title</h1><p style="color:#ccc;background:#fff">faint</p></main>',
    );
    await expect(expectNoAxeViolations(el)).rejects.toThrow(/color-contrast/);
  });
});

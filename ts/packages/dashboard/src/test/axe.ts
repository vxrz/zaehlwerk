import axe from 'axe-core';

/**
 * Fails when axe finds a violation in `el`, including inside its shadow
 * root. Colour contrast is on. Browser tests only.
 */
export async function expectNoAxeViolations(el: Element): Promise<void> {
  const results = await axe.run(el, {
    runOnly: {
      type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
    },
    rules: { 'color-contrast': { enabled: true } },
  });
  if (results.violations.length > 0) {
    const text = results.violations
      .map(
        (v) =>
          `${v.id}: ${v.help}\n` +
          v.nodes.map((n) => `  ${n.target.join(' ')}`).join('\n'),
      )
      .join('\n');
    throw new Error(
      `axe found ${String(results.violations.length)} violation(s):\n${text}`,
    );
  }
}

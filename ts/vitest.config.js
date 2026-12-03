import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Two projects: Node tests (`*.test.ts`) and browser tests
// (`*.browser.test.ts`, real Chromium through Playwright).
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          include: ['packages/**/*.test.ts'],
          exclude: ['**/*.browser.test.ts', '**/node_modules/**', '**/dist/**'],
        },
      },
      {
        test: {
          name: 'browser',
          // Pre-bundle what the components import, so Vite does not find it
          // mid-run and reload the page on a cold cache.
          optimizeDeps: {
            include: [
              'lit',
              'lit/directives/repeat.js',
              'lit/directives/guard.js',
              'axe-core',
            ],
          },
          include: ['packages/**/*.browser.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});

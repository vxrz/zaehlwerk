import { defineConfig } from 'vite';

// One ES module with Lit inlined: dist/zaehlwerk-dashboard.js.
export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      formats: ['es'],
      fileName: () => 'zaehlwerk-dashboard.js',
    },
    target: 'es2022',
    minify: true,
    emptyOutDir: true,
  },
});

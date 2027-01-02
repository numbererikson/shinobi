import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests stay on fulltext search unless a test sets its own provider:
    // no embedding model download, no network probes.
    env: { SHINOBI_EMBED_PROVIDER: 'none' },
    // A home folder of its own for every test file: nothing reaches the owner's ~/.shinobi.
    setupFiles: ['./src/__tests__/isolated-home.ts'],
  },
});

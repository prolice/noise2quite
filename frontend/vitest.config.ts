import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Runs src/test-setup.ts before every spec file.
    // This file calls TestBed.initTestEnvironment() once so specs that use
    // TestBed.configureTestingModule() work without the
    // "Need to call TestBed.initTestEnvironment() first" error.
    setupFiles: ['./src/test-setup.ts'],

    // jsdom gives us window / document for specs that access the DOM.
    environment: 'jsdom',

    // Match all *.spec.ts files under src/.
    include: ['src/**/*.spec.ts'],

    // Globals (describe / it / expect / vi / …) are provided via
    // tsconfig.spec.json "types": ["vitest/globals"].
    // We set globals: true here too so plain JS files see them.
    globals: true,
  },
});


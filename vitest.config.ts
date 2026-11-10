import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // vitest 4 removed environmentMatchGlobs — DOM tests declare `// @vitest-environment happy-dom` per file.
  },
});

import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    // BrowserBundle bundling can exceed the 5s default under CI load;
    // assertions are unchanged.
    testTimeout: 15000,
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["src/**/*.ts"],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100
      }
    }
  }
})

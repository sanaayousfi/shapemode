import { defineConfig } from "vitest/config"

/**
 * The integration tests run a real agent against a real model: they need an API key, they cost money
 * and they take minutes. They have their own config so that `pnpm test:unit`, the coverage gate
 * and the commit hook never start them.
 */
export default defineConfig({
  test: {
    /** `pnpm benchmark` runs the benchmark files instead of the tests. */
    include: [process.env.SHAPEMODE_BENCHMARK ? "integration__tests/**/*.bench.ts" : "integration__tests/**/*.test.ts"],
    globals: true,
    testTimeout: 600_000,
    hookTimeout: 300_000,
    /** One agent at a time: the measurements are about time, and two runs would slow each other down. */
    fileParallelism: false,
    /** The report is the point of these tests: print it as it is, even when every test passes. */
    silent: false,
    disableConsoleIntercept: true,
  },
})

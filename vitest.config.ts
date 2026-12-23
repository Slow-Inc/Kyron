import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next.js keeps JSX as it is in tsconfig, so tests have to compile it.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["tests/**/*.test.ts", "packages/**/src/**/*.test.ts", "apps/**/src/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
    fileParallelism: false,
  },
});

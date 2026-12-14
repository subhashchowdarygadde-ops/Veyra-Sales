import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Test against workspace package sources, so a stale dist/ can never mask a change.
    alias: {
      "@veyra-sales/money": fileURLToPath(new URL("../../packages/money/src/index.ts", import.meta.url)),
    },
  },
  test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 },
});

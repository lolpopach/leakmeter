import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Keep leakmeter caches out of the real ~/.cache during tests.
    env: { XDG_CACHE_HOME: path.join(os.tmpdir(), "leakmeter-test-cache") },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./packages/web/src"),
      "@shared": path.resolve(import.meta.dirname, "./packages/web/shared"),
    },
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  test: {
    include: ["test/**/*.test.ts", "{apps,packages}/*/{src,test}/**/*.{test,spec}.{ts,tsx}"],
    allowOnly: false,
  },
});

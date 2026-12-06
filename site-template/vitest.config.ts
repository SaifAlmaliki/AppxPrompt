import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// The site's own tests, such as server/**/*.test.ts. The kit's tests run with appx/vitest.kit.config.ts.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./lib/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    passWithNoTests: true,
    exclude: [
      ...configDefaults.exclude,
      "**/.next/**",
      "**/.next-*/**",
      "appx/**",
    ],
  },
});

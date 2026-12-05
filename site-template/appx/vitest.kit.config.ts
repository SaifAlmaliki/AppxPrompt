import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

// The UI kit's and the section library's tests, run with `npm run test:kit`.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("..", import.meta.url)),
      "server-only": fileURLToPath(new URL("../lib/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    root: fileURLToPath(new URL("..", import.meta.url)),
    environment: "node",
    include: ["appx/tests/**/*.test.tsx"],
  },
})

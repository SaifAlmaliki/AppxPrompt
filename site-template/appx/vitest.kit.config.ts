import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

// The UI kit's, the section library's and the preview inspector's tests, run with `npm run test:kit`.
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
    include: ["appx/tests/**/*.test.{ts,tsx}"],
  },
})

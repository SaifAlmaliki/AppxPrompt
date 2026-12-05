import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  poweredByHeader: false,
  // Without it, a lockfile in a parent folder (AppxPrompt's own) becomes the root.
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
  experimental: {
    // next dev's MCP endpoint exposes routes, errors and code frames, and can trigger compiles.
    mcpServer: false,
  },
};

export default nextConfig;

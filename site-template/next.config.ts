import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

import {
  imageRemotePatterns,
  parseSiteHosts,
  type SiteHosts,
  securityHeaders,
} from "./lib/security-headers";

// Generated from AppxPrompt's settings. Without it the site allows only its own origin.
function readSiteHosts(): SiteHosts {
  try {
    return parseSiteHosts(
      readFileSync(new URL("./lib/site-hosts.json", import.meta.url), "utf8"),
    );
  } catch {
    return { images: [], connect: [], frameAncestors: [] };
  }
}

const hosts = readSiteHosts();

const nextConfig: NextConfig = {
  // AppxPrompt's quality gate builds into .next-build, so it never touches the running next dev's .next.
  distDir: process.env.APPX_DIST_DIR || ".next",
  allowedDevOrigins: ["127.0.0.1"],
  poweredByHeader: false,
  // The preview runs in AppxPrompt's frame; compile and runtime errors still show.
  devIndicators: false,
  images: { remotePatterns: imageRemotePatterns(hosts) },
  // Without it, a lockfile in a parent folder (AppxPrompt's own) becomes the root.
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
  experimental: {
    // next dev's MCP endpoint exposes routes, errors and code frames, and can trigger compiles.
    mcpServer: false,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders(hosts, process.env.NODE_ENV === "development"),
      },
    ];
  },
};

export default nextConfig;

// The site's security headers and remote image hosts, from lib/site-hosts.json. next.config.ts uses them.
// There's no X-Frame-Options: frame-ancestors is the frame protection, and AppxPrompt must be able to frame
// the site.

/** The hosts the site allows besides its own. */
export type SiteHosts = {
  images: string[];
  connect: string[];
  frameAncestors: string[];
};

const NO_HOSTS: SiteHosts = { images: [], connect: [], frameAncestors: [] };

// Anything that could end a source or a directive.
const UNSAFE = /[\s;,'"`]/;

// A plain host with an optional port, since an image host is also a next/image remote pattern.
const IMAGE_HOST = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/i;

function safe(values: readonly string[]): string[] {
  return values.filter(
    (value) => typeof value === "string" && value !== "" && !UNSAFE.test(value),
  );
}

function imageHosts(hosts: SiteHosts): string[] {
  return safe(hosts.images).filter((host) => IMAGE_HOST.test(host));
}

function strings(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : [];
}

/** lib/site-hosts.json's content, or no hosts when it isn't valid. */
export function parseSiteHosts(text: string): SiteHosts {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ...NO_HOSTS };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { ...NO_HOSTS };
  const record = value as Record<string, unknown>;
  return {
    images: strings(record.images),
    connect: strings(record.connect),
    frameAncestors: strings(record.frameAncestors),
  };
}

export function securityHeaders(
  hosts: SiteHosts,
  isDev: boolean,
): { key: string; value: string }[] {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    [
      "img-src 'self' data: blob:",
      ...imageHosts(hosts).map((host) => `https://${host}`),
    ].join(" "),
    "font-src 'self'",
    [
      "connect-src 'self'",
      ...safe(hosts.connect),
      ...(isDev ? ["ws:", "wss:"] : []),
    ].join(" "),
    ["frame-ancestors 'self'", ...safe(hosts.frameAncestors)].join(" "),
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ];
  return [
    { key: "Content-Security-Policy", value: directives.join("; ") },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=()",
    },
  ];
}

/** next/image's remote patterns: each image host over https, its port apart from its hostname. */
export function imageRemotePatterns(
  hosts: SiteHosts,
): { protocol: "https"; hostname: string; port?: string }[] {
  return imageHosts(hosts).map((host) => {
    const [, hostname, port] = IMAGE_HOST.exec(host)!;
    return port
      ? { protocol: "https", hostname, port }
      : { protocol: "https", hostname };
  });
}

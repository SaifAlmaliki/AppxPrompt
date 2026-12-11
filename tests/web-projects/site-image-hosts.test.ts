// The website editor's image host check agrees with what the generated site itself allows: next/image's remote
// patterns (the template's own next) and its Content-Security-Policy img-src.
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

import { isAllowedSiteImage, usableSiteImageHosts } from "@/lib/site-image-hosts"
import { imageRemotePatterns, parseSiteHosts, securityHeaders } from "@/site-template/lib/security-headers"

const { matchRemotePattern } = createRequire(resolve("site-template/package.json"))("next/dist/shared/lib/match-remote-pattern.js")

/** What the site would show: next/image takes it and img-src lets it load. */
function siteShows(src: string, images: string[]) {
  const hosts = parseSiteHosts(JSON.stringify({ images, connect: [], frameAncestors: [] }))
  const url = new URL(src)
  const next = imageRemotePatterns(hosts).some((pattern) => matchRemotePattern(pattern, url))
  const imgSrc = securityHeaders(hosts, false)
    .find((header) => header.key === "Content-Security-Policy")!
    .value.split("; ")
    .find((directive) => directive.startsWith("img-src "))!
    .split(" ")
    .slice(1)
  // A CSP host source without a port means the scheme's default one.
  const csp = imgSrc.some((source) => source.startsWith("https://") && source === `https://${url.host}`)
  return next && csp
}

const HOSTS = ["ik.imagekit.io", "images.example:8443", "bad host", "x;y"]
const URLS = [
  "https://ik.imagekit.io/appx/ik-genimg-prompt-room/appxprompt/p/generated-1.jpg?ik-s=abc",
  "https://ik.imagekit.io/appx/a.jpg?tr=w-800#frag",
  "https://IK.imagekit.io/x.jpg",
  "https://ik.imagekit.io:443/x.jpg",
  "https://ik.imagekit.io:8443/x.jpg",
  "http://ik.imagekit.io/x.jpg",
  "https://sub.ik.imagekit.io/x.jpg",
  "https://ik.imagekit.io.evil.example/x.jpg",
  "https://images.example:8443/x.jpg",
  "https://images.example/x.jpg",
  "https://evil.example/x.jpg",
  "https://user:pass@ik.imagekit.io/x.jpg",
]

describe("isAllowedSiteImage", () => {
  it.each(URLS)("agrees with the site's next/image and img-src on %s", (src) => {
    expect(isAllowedSiteImage(src, HOSTS)).toBe(siteShows(src, HOSTS))
  })

  it("takes the ImageKit addresses the images route gives, and nothing from elsewhere", () => {
    expect(isAllowedSiteImage(URLS[0], ["ik.imagekit.io"])).toBe(true)
    expect(isAllowedSiteImage("https://evil.example/x.jpg", ["ik.imagekit.io"])).toBe(false)
    expect(isAllowedSiteImage("https://ik.imagekit.io/x.jpg", [])).toBe(false)
    expect(isAllowedSiteImage("not a url", ["ik.imagekit.io"])).toBe(false)
  })

  it("drops the hosts the template drops", () => {
    expect(usableSiteImageHosts(HOSTS)).toEqual(["ik.imagekit.io", "images.example:8443"])
  })
})

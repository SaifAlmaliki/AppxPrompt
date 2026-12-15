// Where a website's server code lives: one POST route per folder under app/api, and helpers in server/.

import { SERVER_ROUTE_ID } from "@/lib/agent-protocol"
import { SERVICE_SLUG } from "@/lib/services/definition"
import { findKeys } from "@/lib/services/key-patterns"
import { PAGE_ACCESS, type PageAccess, type SiteServerRoute } from "@/lib/site-protocol"

/** A route file: `app/api/<id>/route.ts`, one folder deep. */
export const SITE_API_ROUTE_FILE = /^app\/api\/[a-z][a-z0-9-]{0,39}\/route\.ts$/
/** A helper the routes import, such as `server/google.ts`, or its test. */
export const SITE_SERVER_HELPER_FILE = /^server\/[a-z][a-z0-9-]*(?:\.test)?\.ts$/
/** The server files AppxPrompt generates, never the agent. */
export const SITE_SYSTEM_SERVER_FILES = ["server/http.ts", "server/data.ts", "server/auth.ts", "server/owner.ts"] as const

/** `appx` and every `appx-*` id belong to the site's own routes. */
export function isReservedSiteRouteId(id: string): boolean {
  return /^appx(?:-|$)/.test(id)
}

export function siteServerRoutePath(id: string): string {
  return `app/api/${id}/route.ts`
}

/** The URL a route file answers on: "app/api/book-slot/route.ts" is "/api/book-slot". */
export function siteApiRouteUrl(path: string): string {
  return "/" + path.replace(/^app\//, "").replace(/\/route\.ts$/, "")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The website's server routes as they'll be saved, or the first reason they can't be. */
export function normalizeSiteServerRoutes(input: unknown[]): SiteServerRoute[] | string {
  const routes: SiteServerRoute[] = []
  const ids = new Set<string>()
  for (const entry of input) {
    if (!isRecord(entry)) return "Each server route needs an id, purpose, services, access and kind."
    const { id, purpose, services, access, kind, webhook } = entry
    if (typeof id !== "string" || !SERVER_ROUTE_ID.test(id)) {
      return `${typeof id === "string" && id ? id : "A server route's id"} isn't a valid server route id. Use short kebab-case that starts with a letter, at most 40 characters.`
    }
    if (isReservedSiteRouteId(id)) return `${id} is kept for the site's own routes. Give the route another id.`
    if (ids.has(id)) return `Two server routes have the id ${id}. Give each its own id.`
    ids.add(id)

    if (kind !== "function") return `${id} must be a function route; websites don't have AI agent routes.`
    if (typeof access !== "string" || !(PAGE_ACCESS as readonly string[]).includes(access)) {
      return `The access of ${id} must be one of ${PAGE_ACCESS.join(", ")}.`
    }
    if (!Array.isArray(services) || services.some((slug) => typeof slug !== "string" || !SERVICE_SLUG.test(slug))) {
      return `The services of ${id} must be a list of service slugs, such as openai or backend.`
    }
    if (typeof purpose !== "string" || purpose.trim() === "") return `${id} needs a purpose.`
    if (findKeys(purpose).length > 0) {
      return `The purpose of ${id} contains what looks like a key. Never put a key in a plan: the owner enters it in the keys dialog.`
    }
    if (webhook !== undefined && typeof webhook !== "boolean") return `The webhook of ${id} must be true or false.`
    if (webhook === true && access !== "public") return `${id} is a webhook, which another service calls, so its access must be public.`

    routes.push({
      id,
      path: siteServerRoutePath(id),
      purpose: purpose.trim(),
      services: [...new Set(services as string[])],
      access: access as PageAccess,
      kind: "function",
      ...(webhook === true ? { webhook: true as const } : {}),
    })
  }
  return routes
}

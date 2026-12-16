import { NextResponse } from "next/server"
import { z } from "zod"

import { errorResponse, type ErrorKey } from "@/lib/i18n/server"
import {
  checkSiteDomain,
  connectSiteDomain,
  productionDomainDeps,
  removeSiteDomain,
  type DomainError,
  type DomainRefusal,
  type SiteDomainDeps,
} from "@/lib/publish/site/domain-service"
import { assertSameOrigin } from "@/lib/same-origin"
import type { SiteDomainState } from "@/lib/site-domain-protocol"
import { requireSiteOwner } from "@/lib/web-projects/guard"

type Context = { params: Promise<{ projectId: string }> }

const NO_STORE = { "cache-control": "no-store" }

const domainSchema = z.strictObject({ domain: z.string() })

const STATUS: Record<DomainError, number> = {
  domainLocked: 403,
  domainPublishFirst: 409,
  domainSuspended: 409,
  domainInvalid: 400,
  domainReserved: 400,
  domainInUse: 400,
  sitePublishRunning: 409,
  domainTooManyChanges: 429,
}

function isRefusal(result: SiteDomainState | DomainRefusal): result is DomainRefusal {
  return "error" in result
}

async function fail(key: ErrorKey, status: number, extra: Record<string, unknown> = {}) {
  const response = await errorResponse(key, status, extra)
  response.headers.set("cache-control", "no-store")
  return response
}

/** A refusal from the domain service, with the status this route answers for it. */
async function refusal(result: DomainRefusal) {
  const response = await fail(result.error, STATUS[result.error], result.error === "domainLocked" ? { code: "custom-domain" } : {})
  if (result.error === "domainTooManyChanges" && typeof result.retryAfterSeconds === "number") {
    response.headers.set("retry-after", String(result.retryAfterSeconds))
  }
  return response
}

/** The service's answer, or the problem that stopped it. Never logs the domain, the body, or a DNS value. */
async function domainResult(projectId: string, run: (deps: SiteDomainDeps) => Promise<SiteDomainState | DomainRefusal>) {
  try {
    const deps = productionDomainDeps()
    if (!deps) return fail("sitePublishUnavailable", 400)
    const result = await run(deps)
    if (isRefusal(result)) return refusal(result)
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown error"
    console.error(`Custom domain of project ${projectId}: domainFailed (${name}).`)
    return fail("domainFailed", 500)
  }
}

/** Where the owner's domain stands, checked again. */
export async function GET(_request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  return domainResult(projectId, (deps) => checkSiteDomain(deps, { projectId, plan: owner.user.plan }))
}

/** Connects the domain the owner typed. A plan without custom domains is refused by the service. */
export async function PUT(request: Request, { params }: Context) {
  const crossOrigin = assertSameOrigin(request)
  if (crossOrigin) return crossOrigin

  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner

  const parsed = domainSchema.safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return fail("invalidRequest", 400)

  return domainResult(projectId, (deps) => connectSiteDomain(deps, { projectId, plan: owner.user.plan, input: parsed.data.domain }))
}

/**
 * Takes the site's domain off, on any plan. The answer is whatever the service returns: removing a pending
 * replacement leaves the connected domain.
 */
export async function DELETE(request: Request, { params }: Context) {
  const crossOrigin = assertSameOrigin(request)
  if (crossOrigin) return crossOrigin

  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner

  return domainResult(projectId, (deps) => removeSiteDomain(deps, { projectId, plan: owner.user.plan }))
}

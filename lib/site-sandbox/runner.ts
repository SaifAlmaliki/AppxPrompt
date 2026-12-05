// Where a website project's live preview runs: `next dev` in a disposable VM started from the template snapshot.
// The Vercel Sandbox implementation lives in vercel-site-runner.ts, and anything else answers "unavailable".

import type { SiteFile } from "@/lib/generated-site/files"
import type { PlanId } from "@/lib/plans"
import type { SitePreviewStatus } from "@/lib/site-preview-protocol"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

export interface SiteRunner {
  /**
   * Starts, extends or reuses the project's VM. Never waits for a start: that runs in the background. After a failed
   * start it answers "unavailable" for a while, and after `maxFailedStarts` in a row until `retry` clears the streak.
   */
  open(input: { projectId: string; userId: number; plan: PlanId; retry?: boolean }): Promise<SitePreviewStatus>
  /** Writes the files into the running VM. False when no VM is running. */
  sync(projectId: string, files: SiteFile[]): Promise<boolean>
  stop(projectId: string): Promise<void>
}

export const SITE_PREVIEW_LIMITS = {
  port: 3000,
  sessionMs: 10 * 60_000,
  extendWhenMs: 5 * 60_000,
  extendByMs: 5 * 60_000,
  maxSessionMs: 4 * 3_600_000,
  startClaimMs: 120_000,
  startWaitMs: 90_000,
  vcpus: 2,
  defaultMaxRunning: 100,
  /** No start for this long after a failed one, doubling with each failure in a row. */
  failureBackoffMs: 30_000,
  /** After this many failed starts in a row, none until the owner retries. */
  maxFailedStarts: 3,
  /** Before a second health probe, when the first of a running VM didn't answer. */
  healthRetryMs: 1_000,
}

const disabledRunner: SiteRunner = {
  open: async () => ({ state: "unavailable" }),
  sync: async () => false,
  stop: async () => {},
}

/** Builds the real runner on first use, so nothing from the SDK or the database loads until it is needed. */
function lazySiteRunner(factory: () => Promise<SiteRunner>): SiteRunner {
  let real: Promise<SiteRunner> | null = null
  const load = async () => {
    const attempt = (real ??= factory())
    try {
      return await attempt
    } catch {
      // Don't keep a failed load for the life of the process: the next call tries again.
      if (real === attempt) real = null
      console.warn("[site-sandbox] the runner could not be loaded")
      return null
    }
  }
  return {
    open: async (input) => (await load())?.open(input) ?? { state: "unavailable" },
    sync: async (projectId, files) => (await load())?.sync(projectId, files) ?? false,
    stop: async (projectId) => {
      await (await load())?.stop(projectId)
    },
  }
}

let memoized: SiteRunner | null = null

export function getSiteRunner(): SiteRunner {
  if (!webProjectsEnabled() || !process.env.SITE_TEMPLATE_SNAPSHOT_ID) return disabledRunner
  return (memoized ??= lazySiteRunner(() =>
    import("@/lib/site-sandbox/vercel-site-runner").then((module) => module.createProductionSiteRunner()),
  ))
}

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: {} }))

import { ERROR_OUTPUT_MAX, PUBLISH_STALE_MS, RELEASED_NAME_HOLD_DAYS, publishDay } from "@/lib/publish/site/store"
import { memorySitePublishStore } from "./fakes"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const OWNER = 7
const OTHER = 8
const T0 = new Date("2026-12-01T09:00:00.000Z")
const DAY_MS = 24 * 60 * 60 * 1000
const at = (ms: number) => new Date(T0.getTime() + ms)

let store: ReturnType<typeof memorySitePublishStore>

beforeEach(() => {
  store = memorySitePublishStore()
})

describe("site publish attempts", () => {
  it("starts a deploying row at the checking step", async () => {
    const row = await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(row).toMatchObject({ projectId: A, status: "deploying", step: "checking", attemptId: "att-1", startedAt: T0, badge: true, name: null })
  })

  it("refuses a second attempt while one is deploying, and any attempt while suspended", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.beginAttempt(A, { attemptId: "att-2", startedAt: at(1000) })).toBeNull()
    expect(store.rows.get(A)?.attemptId).toBe("att-1")

    await store.suspend(B, { by: OWNER, reason: "phishing", at: T0 })
    expect(await store.beginAttempt(B, { attemptId: "att-3", startedAt: at(1000) })).toBeNull()
    expect(store.rows.get(B)?.status).toBe("suspended")
  })

  it("ignores an old attempt's writes once a newer attempt began", async () => {
    await store.beginAttempt(A, { attemptId: "old", startedAt: T0 })
    await store.finishAttempt(A, "old", { status: "failed", error: "e", errorOutput: null })
    const fresh = await store.beginAttempt(A, { attemptId: "new", startedAt: at(1000) })
    const before = { ...store.rows.get(A)! }

    expect(await store.updateAttempt(A, "old", { step: "uploading", deploymentId: "dpl_old" })).toBeNull()
    expect(await store.updateAttempt(A, "old", {})).toBeNull()
    expect(await store.finishAttempt(A, "old", { status: "ready", liveUrl: "https://x.appxprompt.com", publishedAt: at(2000) })).toBeNull()
    expect(store.rows.get(A)).toEqual(before)
    expect(fresh?.attemptId).toBe("new")

    expect(await store.updateAttempt(A, "new", { step: "uploading", gateStep: "build" })).toMatchObject({ step: "uploading", gateStep: "build" })
  })

  it("takes over a publish that has been deploying for more than 30 minutes", async () => {
    expect(PUBLISH_STALE_MS).toBe(30 * 60 * 1000)
    await store.beginAttempt(A, { attemptId: "stuck", startedAt: T0 })
    expect(await store.beginAttempt(A, { attemptId: "early", startedAt: at(PUBLISH_STALE_MS) })).toBeNull()
    const taken = await store.beginAttempt(A, { attemptId: "late", startedAt: at(PUBLISH_STALE_MS + 1) })
    expect(taken).toMatchObject({ status: "deploying", step: "checking", attemptId: "late", startedAt: at(PUBLISH_STALE_MS + 1) })
    expect(await store.updateAttempt(A, "stuck", { step: "uploading" })).toBeNull()
  })

  it("never takes over a suspended row, however old", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.suspend(A, { by: OWNER, reason: null, at: T0 })
    expect(await store.beginAttempt(A, { attemptId: "att-2", startedAt: at(10 * PUBLISH_STALE_MS) })).toBeNull()
  })

  it("can't change the name through an attempt", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    // @ts-expect-error names change only through claimName and renameSite
    const row = await store.updateAttempt(A, "att-1", { name: "sneaky", step: "uploading" })
    expect(row).toMatchObject({ name: null, step: "uploading" })
  })

  it("answers null for an attempt on a row that isn't deploying, so a run stops", async () => {
    expect(await store.updateAttempt(A, "att-1", {})).toBeNull()
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.updateAttempt(A, "att-1", {})).toMatchObject({ attemptId: "att-1" })
    await store.suspend(A, { by: OWNER, reason: null, at: at(1000) })
    expect(await store.updateAttempt(A, "att-1", { step: "uploading" })).toBeNull()
    expect(store.rows.get(A)).toMatchObject({ status: "suspended", attemptId: null, step: null })
  })

  it("keeps live_url through a new attempt and a failed finish", async () => {
    await store.claimName(A, "physio", OWNER, T0)
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.setVercelProject(A, "prj_1")
    await store.updateAttempt(A, "att-1", { deploymentId: "dpl_1", step: "building", gateStep: "build" })
    const live = await store.finishAttempt(A, "att-1", { status: "ready", liveUrl: "https://physio.appxprompt.com", publishedAt: at(1000) })
    expect(live).toMatchObject({ status: "ready", step: null, gateStep: null, liveUrl: "https://physio.appxprompt.com", publishedAt: at(1000) })

    const next = await store.beginAttempt(A, { attemptId: "att-2", startedAt: at(2000) })
    expect(next).toMatchObject({
      status: "deploying",
      step: "checking",
      gateStep: null,
      deploymentId: null,
      error: null,
      errorOutput: null,
      name: "physio",
      vercelProjectId: "prj_1",
      liveUrl: "https://physio.appxprompt.com",
    })

    const failed = await store.finishAttempt(A, "att-2", { status: "failed", error: "{\"key\":\"sitePublishBuildFailed\"}", errorOutput: "Type error" })
    expect(failed).toMatchObject({
      status: "failed",
      step: null,
      error: "{\"key\":\"sitePublishBuildFailed\"}",
      errorOutput: "Type error",
      liveUrl: "https://physio.appxprompt.com",
      publishedAt: at(1000),
    })

    // A new attempt clears the last failure.
    expect(await store.beginAttempt(A, { attemptId: "att-3", startedAt: at(3000) })).toMatchObject({ error: null, errorOutput: null })
  })

  it("keeps at most the last 8000 characters of the build output", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    const output = "a".repeat(100) + "b".repeat(ERROR_OUTPUT_MAX)
    const failed = await store.finishAttempt(A, "att-1", { status: "failed", error: "e", errorOutput: output })
    expect(failed?.errorOutput).toBe("b".repeat(ERROR_OUTPUT_MAX))
  })

  it("marks when the row was last checked, at most every 15 seconds", async () => {
    expect(await store.markChecked(A, at(0))).toBe(false)
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.markChecked(A, at(5000))).toBe(true)
    expect(store.rows.get(A)?.checkedAt).toEqual(at(5000))
    expect(await store.markChecked(A, at(19_999))).toBe(false)
    expect(store.rows.get(A)?.checkedAt).toEqual(at(5000))
    expect(await store.markChecked(A, at(20_000))).toBe(true)
    expect(store.rows.get(A)?.checkedAt).toEqual(at(20_000))
  })

  it("writes a stage only while it's still the expected one", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.updateAttempt(A, "att-1", { gateStep: "open:0:0@1" }, { gateStep: "build:0:0~1" })).toBeNull()
    expect(await store.updateAttempt(A, "att-1", { gateStep: "open:0:0@1" }, { gateStep: null })).toMatchObject({ gateStep: "open:0:0@1" })
    expect(await store.updateAttempt(A, "att-1", { gateStep: "open:0:0@2" }, { gateStep: null })).toBeNull()
    expect(await store.finishAttempt(A, "att-1", { status: "failed", error: "e", errorOutput: null }, { gateStep: "open:0:0@2" })).toBeNull()
    expect(await store.finishAttempt(A, "att-1", { status: "failed", error: "e", errorOutput: null }, { gateStep: "open:0:0@1" })).toMatchObject({ status: "failed" })
  })

  it("stops a running publish, back to ready when the site is live", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.updateAttempt(A, "att-1", { step: "uploading", gateStep: "upload:0:0~1", deploymentId: "dpl_1" })
    await store.stopAttempt(A)
    expect(store.rows.get(A)).toMatchObject({ status: "idle", attemptId: null, step: null, gateStep: null, deploymentId: null })
    expect(await store.updateAttempt(A, "att-1", {})).toBeNull()

    store.rows.set(B, { ...store.rows.get(A)!, projectId: B, status: "deploying", attemptId: "att-2", liveUrl: "https://b.appxprompt.com" })
    await store.stopAttempt(B)
    expect(store.rows.get(B)).toMatchObject({ status: "ready", attemptId: null })

    await store.suspend(B, { by: OWNER, reason: null, at: T0 })
    await store.stopAttempt(B)
    expect(store.rows.get(B)?.status).toBe("suspended")
  })
})

describe("site names", () => {
  it("lets only one project claim a name", async () => {
    expect(await store.claimName(A, "x-site", OWNER, T0)).toBe(true)
    expect(await store.claimName(B, "x-site", OTHER, T0)).toBe(false)
    expect(store.rows.get(A)).toMatchObject({ name: "x-site", status: "idle" })
    expect(store.rows.get(B)).toBeUndefined()
    // Claiming the name it already has changes nothing.
    expect(await store.claimName(A, "x-site", OWNER, T0)).toBe(true)
  })

  it("won't replace a site's name, which only a rename may change", async () => {
    await store.claimName(A, "first", OWNER, T0)
    expect(await store.claimName(A, "second", OWNER, T0)).toBe(false)
    expect(store.rows.get(A)).toMatchObject({ name: "first" })
    expect(await store.claimName(B, "first", OTHER, T0)).toBe(false)
  })

  it("refuses rows that are deploying or suspended", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.claimName(A, "busy", OWNER, T0)).toBe(false)
    await store.suspend(B, { by: OWNER, reason: null, at: T0 })
    expect(await store.claimName(B, "held", OWNER, T0)).toBe(false)
    expect(store.rows.get(A)?.name).toBeNull()
    expect(store.rows.get(B)?.name).toBeNull()
  })

  it("holds a released name from anyone else for 90 days", async () => {
    expect(RELEASED_NAME_HOLD_DAYS).toBe(90)
    await store.releaseName("physio", OWNER, T0)
    const hold = RELEASED_NAME_HOLD_DAYS * DAY_MS

    expect(await store.claimName(B, "physio", OTHER, at(DAY_MS))).toBe(false)
    expect(await store.claimName(B, "physio", OTHER, at(hold - 1))).toBe(false)
    expect(store.rows.get(B)).toBeUndefined()
    expect(await store.claimName(B, "physio", OTHER, at(hold))).toBe(true)
    expect(store.rows.get(B)?.name).toBe("physio")
    expect(store.released.has("physio")).toBe(false)
  })

  it("gives a released name back to its original owner at once, and forgets the release", async () => {
    await store.releaseName("physio", OWNER, T0)
    expect(await store.claimName(B, "physio", OWNER, at(1000))).toBe(true)
    expect(store.released.has("physio")).toBe(false)
  })

  it("holds a name from everyone when its owner's account is gone", async () => {
    await store.releaseName("physio", null, T0)
    expect(await store.claimName(B, "physio", OWNER, at(1000))).toBe(false)
  })

  it("renames a site, holding the old name for its owner", async () => {
    await store.claimName(A, "first", OWNER, T0)
    expect(await store.renameSite(A, "second", OWNER, at(1000))).toBe(true)
    expect(store.rows.get(A)?.name).toBe("second")
    expect(store.released.get("first")).toEqual({ name: "first", userId: OWNER, releasedAt: at(1000) })

    expect(await store.claimName(B, "first", OTHER, at(2000))).toBe(false)
    expect(await store.renameSite(B, "first", OTHER, at(2000))).toBe(false)
    // Its owner can take it back at once, and that ends the hold on it.
    expect(await store.renameSite(A, "first", OWNER, at(3000))).toBe(true)
    expect(store.released.has("first")).toBe(false)
    expect(store.released.get("second")).toMatchObject({ userId: OWNER, releasedAt: at(3000) })
  })

  it("renames with the same checks as a claim", async () => {
    await store.claimName(A, "taken", OWNER, T0)
    await store.claimName(B, "mine", OTHER, T0)
    expect(await store.renameSite(B, "taken", OTHER, T0)).toBe(false)
    expect(store.rows.get(B)?.name).toBe("mine")
    expect(store.released.has("mine")).toBe(false)

    await store.beginAttempt(B, { attemptId: "att-1", startedAt: T0 })
    expect(await store.renameSite(B, "free", OTHER, T0)).toBe(false)
    expect(store.rows.get(B)?.name).toBe("mine")
  })

  it("renames a project with no name yet, or to the name it has, without releasing anything", async () => {
    expect(await store.renameSite(A, "fresh", OWNER, T0)).toBe(true)
    expect(store.rows.get(A)).toMatchObject({ name: "fresh", status: "idle" })
    expect(await store.renameSite(A, "fresh", OWNER, T0)).toBe(true)
    expect(store.released.size).toBe(0)
  })

  it("releases the name and forgets the site before the project goes", async () => {
    await store.claimName(A, "physio", OWNER, T0)
    await store.releaseAndForget(A, OWNER, at(1000))
    expect(store.rows.has(A)).toBe(false)
    expect(store.released.get("physio")).toEqual({ name: "physio", userId: OWNER, releasedAt: at(1000) })
    expect(await store.claimName(B, "physio", OTHER, at(2000))).toBe(false)
    expect(await store.claimName(B, "physio", OWNER, at(2000))).toBe(true)
  })

  it("holds a suspended site's name from everyone, its owner too, when the project goes", async () => {
    await store.claimName(A, "physio", OWNER, T0)
    await store.suspend(A, { by: OTHER, reason: "phishing", at: T0 })
    await store.releaseAndForget(A, OWNER, at(1000))
    expect(store.rows.has(A)).toBe(false)
    expect(store.released.get("physio")).toEqual({ name: "physio", userId: null, releasedAt: at(1000) })
    expect(await store.claimName(B, "physio", OWNER, at(2000))).toBe(false)
    expect(await store.claimName(B, "physio", OWNER, at((RELEASED_NAME_HOLD_DAYS - 1) * DAY_MS))).toBe(false)
    expect(await store.claimName(B, "physio", OTHER, at(2000))).toBe(false)
  })

  it("forgets a site with no name, or none at all, without releasing anything", async () => {
    await store.setBadge(A, false)
    await store.releaseAndForget(A, OWNER, T0)
    await store.releaseAndForget(B, OWNER, T0)
    expect(store.rows.size).toBe(0)
    expect(store.released.size).toBe(0)
  })

  it("restarts the hold when a name is released again", async () => {
    await store.releaseName("physio", OWNER, T0)
    await store.releaseName("physio", OTHER, at(80 * DAY_MS))
    expect(store.released.get("physio")).toMatchObject({ userId: OTHER, releasedAt: at(80 * DAY_MS) })
    expect(await store.claimName(B, "physio", OWNER, at(RELEASED_NAME_HOLD_DAYS * DAY_MS))).toBe(false)
    expect(await store.claimName(B, "physio", OTHER, at(RELEASED_NAME_HOLD_DAYS * DAY_MS))).toBe(true)
  })
})

describe("badge and suspension", () => {
  it("saves the badge preference, making a row when there's none", async () => {
    expect(await store.setBadge(A, false)).toMatchObject({ projectId: A, status: "idle", badge: false })
    expect(await store.setBadge(A, true)).toMatchObject({ badge: true })
  })

  it("suspends a running publish, clearing its attempt and step", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.updateAttempt(A, "att-1", { gateStep: "lint" })
    const row = await store.suspend(A, { by: OWNER, reason: "spam", at: at(1000) })
    expect(row).toMatchObject({
      status: "suspended",
      attemptId: null,
      step: null,
      gateStep: null,
      suspendedBy: OWNER,
      suspendedReason: "spam",
      suspendedAt: at(1000),
    })
  })

  it("unsuspends to ready when it was live, else idle", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.finishAttempt(A, "att-1", { status: "ready", liveUrl: "https://physio.appxprompt.com", publishedAt: T0 })
    await store.suspend(A, { by: OWNER, reason: "spam", at: at(1000) })
    expect(await store.unsuspend(A)).toMatchObject({
      status: "ready",
      liveUrl: "https://physio.appxprompt.com",
      suspendedAt: null,
      suspendedBy: null,
      suspendedReason: null,
    })

    await store.suspend(B, { by: OWNER, reason: null, at: T0 })
    expect(await store.unsuspend(B)).toMatchObject({ status: "idle", suspendedAt: null })
  })

  it("clears the last failure when it unsuspends", async () => {
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    await store.finishAttempt(A, "att-1", { status: "failed", error: "e", errorOutput: "Type error" })
    await store.suspend(A, { by: OWNER, reason: null, at: T0 })
    expect(await store.unsuspend(A)).toMatchObject({ status: "idle", error: null, errorOutput: null })
  })

  it("only unsuspends a suspended row", async () => {
    expect(await store.unsuspend(A)).toBeNull()
    await store.beginAttempt(A, { attemptId: "att-1", startedAt: T0 })
    expect(await store.unsuspend(A)).toBeNull()
    expect(store.rows.get(A)?.status).toBe("deploying")
  })
})

describe("publish counts", () => {
  it("counts by the UTC day", () => {
    expect(publishDay(new Date("2026-12-01T23:59:59.999Z"))).toBe("2026-12-01")
    expect(publishDay(new Date("2026-12-02T00:00:00.000Z"))).toBe("2026-12-02")
    // 01:30 in UTC+3 is still the day before in UTC.
    expect(publishDay(new Date("2026-12-02T01:30:00+03:00"))).toBe("2026-12-01")
  })

  it("counts each person's publishes per day, across projects", async () => {
    expect(await store.countPublish(OWNER, "2026-12-01")).toBe(1)
    expect(await store.countPublish(OWNER, "2026-12-01")).toBe(2)
    expect(await store.countPublish(OTHER, "2026-12-01")).toBe(1)
    expect(await store.countPublish(OWNER, "2026-12-02")).toBe(1)
  })

  it("takes a refused start back off, never below zero", async () => {
    await store.countPublish(OWNER, "2026-12-01")
    await store.uncountPublish(OWNER, "2026-12-01")
    await store.uncountPublish(OWNER, "2026-12-01")
    await store.uncountPublish(OTHER, "2026-12-01")
    expect(await store.countPublish(OWNER, "2026-12-01")).toBe(1)
    expect(await store.countPublish(OTHER, "2026-12-01")).toBe(1)
  })
})

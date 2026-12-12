import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  event: null as unknown,
  subscription: null as unknown,
  user: null as Record<string, unknown> | null,
  updates: [] as unknown[],
  endProPlan: vi.fn(async () => {}),
  republish: vi.fn(async () => [] as string[]),
}))

vi.mock("stripe", () => ({
  default: class {
    webhooks = { constructEvent: () => mocks.event }
    subscriptions = { retrieve: async () => mocks.subscription }
  },
}))
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  db: {
    select: () => ({ from: () => ({ where: async () => (mocks.user ? [mocks.user] : []) }) }),
    update: () => ({ set: (values: unknown) => ({ where: async () => void mocks.updates.push(values) }) }),
  },
}))
vi.mock("@/lib/billing/credits", () => ({
  endProPlan: mocks.endProPlan,
  grantMonthlyCredits: vi.fn(async () => {}),
  grantTopupCredits: vi.fn(async () => true),
}))
vi.mock("@/lib/publish/site/republish", () => ({ republishForPlanChange: mocks.republish }))

import { handleStripeWebhook } from "@/lib/billing/stripe"
import { planLosesSiteFeatures } from "@/lib/plans"

const SUB = "sub_123"
const subscription = (status: string) => ({
  id: SUB,
  customer: "cus_1",
  status,
  cancel_at_period_end: false,
  items: { data: [{ current_period_end: 1_800_000_000 }] },
})
const event = (type: string) => ({ type, data: { object: { id: SUB } } })
const user = (plan: "free" | "pro", stripeSubscriptionId: string | null = SUB) => ({ id: 7, plan, stripeCustomerId: "cus_1", stripeSubscriptionId })

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test")
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_pro")
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec")
  mocks.updates = []
  mocks.endProPlan.mockClear()
  mocks.republish.mockReset()
  mocks.republish.mockResolvedValue([])
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  errorLog.mockRestore()
})

describe("planLosesSiteFeatures", () => {
  it("is a move to a plan without the badge removal or custom domains", () => {
    expect(planLosesSiteFeatures("pro", "free")).toBe(true)
    expect(planLosesSiteFeatures("free", "pro")).toBe(false)
    expect(planLosesSiteFeatures("free", "free")).toBe(false)
    expect(planLosesSiteFeatures("pro", "pro")).toBe(false)
  })
})

describe("the Stripe webhook and published websites", () => {
  it("republishes the person's websites when their Pro subscription ends", async () => {
    for (const type of ["customer.subscription.deleted", "customer.subscription.updated"]) {
      mocks.republish.mockClear()
      mocks.event = event(type)
      mocks.subscription = subscription("canceled")
      mocks.user = user("pro")
      await handleStripeWebhook("{}", "sig")
      expect(mocks.endProPlan).toHaveBeenCalledWith(7, `ended:${SUB}`)
      expect(mocks.republish).toHaveBeenCalledExactlyOnceWith(7)
    }
  })

  it("doesn't republish on an upgrade or a renewal", async () => {
    for (const plan of ["free", "pro"] as const) {
      mocks.event = event("customer.subscription.updated")
      mocks.subscription = subscription("active")
      mocks.user = user(plan)
      await handleStripeWebhook("{}", "sig")
    }
    expect(mocks.updates).toHaveLength(2)
    expect(mocks.republish).not.toHaveBeenCalled()
  })

  it("doesn't republish when nothing changes: an ended subscription of someone already on Free, or an old one", async () => {
    mocks.event = event("customer.subscription.deleted")
    mocks.subscription = subscription("canceled")
    mocks.user = user("free")
    await handleStripeWebhook("{}", "sig")
    mocks.user = user("pro", "sub_newer")
    await handleStripeWebhook("{}", "sig")
    mocks.subscription = subscription("incomplete")
    mocks.user = user("pro")
    await handleStripeWebhook("{}", "sig")
    expect(mocks.republish).not.toHaveBeenCalled()
  })

  it("never fails the webhook when republishing fails, and logs only the error's name", async () => {
    mocks.republish.mockRejectedValue(new TypeError("secret detail"))
    mocks.event = event("customer.subscription.deleted")
    mocks.subscription = subscription("canceled")
    mocks.user = user("pro")
    await expect(handleStripeWebhook("{}", "sig")).resolves.toBeUndefined()
    expect(mocks.endProPlan).toHaveBeenCalled()
    const logged = errorLog.mock.calls.flat().map(String).join("\n")
    expect(logged).toContain("TypeError")
    expect(logged).not.toContain("secret detail")
  })
})

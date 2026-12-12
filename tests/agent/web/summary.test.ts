import { describe, expect, it } from "vitest"

import { siteBuildSummary, type SiteBuildOutcome, siteChangesSummary, type SiteChangesOutcome } from "@/lib/agent/web/summary"
import { isolate } from "@/lib/i18n/activity"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

const outcome = (extra: Partial<SiteBuildOutcome> = {}): SiteBuildOutcome => ({
  siteName: "Harbour Physio",
  done: ["Home", "Treatments", "Admin"],
  failed: [],
  gateFailed: false,
  unavailable: false,
  refunded: 0,
  ...extra,
})

describe("siteBuildSummary in English", () => {
  it("says the site is ready, naming every page", () => {
    expect(siteBuildSummary(outcome(), "en")).toBe(
      "Harbour Physio is ready! I built all 3 pages: Home, Treatments and Admin. Open each one in the preview and try it at phone, tablet and desktop widths.",
    )
  })

  it("words a one-page site naturally", () => {
    expect(siteBuildSummary(outcome({ done: ["Home"] }), "en")).toBe(
      "Harbour Physio is ready! I built Home. Open it in the preview and try it at phone, tablet and desktop widths.",
    )
  })

  it("names the pages that failed, with the refund", () => {
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments", "Admin"], refunded: 20 }), "en")).toBe(
      'I built 1 of 3 pages. Treatments and Admin didn\'t come out right. I returned the 20 credits for what didn\'t finish. Say "try again" and I\'ll retry them, keeping the finished pages.',
    )
    expect(siteBuildSummary(outcome({ done: ["Home", "Admin"], failed: ["Treatments"] }), "en")).toBe(
      'I built 2 of 3 pages. Treatments didn\'t come out right. Say "try again" and I\'ll retry it, keeping the finished pages.',
    )
  })

  it("says when no page was built", () => {
    expect(siteBuildSummary(outcome({ done: [], failed: ["Home"], refunded: 10 }), "en")).toBe(
      'I couldn\'t build the pages this time. I returned the 10 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
  })

  it("says when the code check still fails", () => {
    expect(siteBuildSummary(outcome({ gateFailed: true, refunded: 30 }), "en")).toBe(
      'The pages are written, but the site\'s code check still fails. I returned the 30 credits for what didn\'t finish. Say "try again" and I\'ll fix it.',
    )
  })

  it("names the failed pages when the code check also failed", () => {
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments"], gateFailed: true, refunded: 20 }), "en")).toBe(
      'I built 1 of 2 pages. Treatments didn\'t come out right. I returned the 20 credits for what didn\'t finish. Say "try again" and I\'ll retry it, keeping the finished pages.',
    )
  })

  it("says when the site couldn't be started", () => {
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments"], unavailable: true }), "en")).toBe(
      "I couldn't start your site to check its pages today. Try again later.",
    )
  })

  it("says a website's local data is in this browser, and leaves mobile's sentence as it was", () => {
    const ready = siteBuildSummary(outcome(), "en")
    expect(siteBuildSummary(outcome({ backend: "local" }), "en")).toBe(
      `${ready} Everything visitors add is saved in this browser for now. Click Connect Backend at the top when you'd like it saved for real.`,
    )
    expect(en.agentMessages.backendLocal).toBe(
      "Everything you add is saved on the device for now. Click Connect Backend at the top when you'd like it in the cloud.",
    )
  })

  it("adds the backend sentence only to a site that's ready", () => {
    expect(siteBuildSummary(outcome({ backend: { ok: true } }), "en")).toMatch(/ Everything people add is saved to your CloudHike backend and syncs live\.$/)
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments"], backend: "local" }), "en")).not.toContain("browser")
  })

  it("says which unique checks are off, as existing records repeat their values", () => {
    const synced = siteBuildSummary(outcome({ backend: { ok: true } }), "en")
    expect(siteBuildSummary(outcome({ backend: { ok: true, skippedUnique: [] } }), "en")).toBe(synced)
    expect(siteBuildSummary(outcome({ backend: { ok: true, skippedUnique: ["bookings.slot", "orders.code"] } }), "en")).toBe(
      `${synced} Some existing records repeat a value that should be unique (bookings.slot and orders.code), so that check is off until they're fixed.`,
    )
    const round: SiteChangesOutcome = { added: [], updated: ["About"], removed: [], kept: [], notAdded: [], gateFailed: false, unavailable: false, refunded: 0 }
    const changes = siteChangesSummary({ ...round, backend: { ok: true, skippedUnique: ["bookings.slot"] } }, "en")
    expect(changes).toMatch(/ \(bookings\.slot\), so that check is off until they're fixed\.$/)
    const arabic = siteBuildSummary(outcome({ backend: { ok: true, skippedUnique: ["bookings.slot"] } }), "ar")
    expect(arabic).toBe(
      `${siteBuildSummary(outcome({ backend: { ok: true } }), "ar")} ${ar.agentMessages.siteBackendUniqueSkipped.replace("{fields}", isolate("bookings.slot"))}`,
    )
  })

  it("adds no direction marks", () => {
    expect(siteBuildSummary(outcome(), "en")).not.toMatch(/[\u2068\u2069]/)
  })
})

describe("siteChangesSummary", () => {
  const changes = (extra: Partial<SiteChangesOutcome> = {}): SiteChangesOutcome => ({
    added: [],
    updated: [],
    removed: [],
    kept: [],
    notAdded: [],
    gateFailed: false,
    unavailable: false,
    refunded: 0,
    ...extra,
  })

  it("names what was added, changed and removed", () => {
    expect(siteChangesSummary(changes({ added: ["FAQ"], updated: ["About", "Treatments"], removed: ["Blog"] }), "en")).toBe(
      "All done! I added FAQ, updated About and Treatments and removed Blog. Have a look in the preview, and tell me if you'd like anything else changed.",
    )
    expect(siteChangesSummary(changes({ added: ["FAQ"], notAdded: ["Price Tag"] }), "en")).toBe(
      "All done! I added FAQ. I couldn't add Price Tag. Have a look in the preview, and tell me if you'd like anything else changed.",
    )
  })

  it("names what kept its old version and what couldn't be added, with the refund", () => {
    expect(siteChangesSummary(changes({ added: ["FAQ"], updated: ["Treatments"], kept: ["About"], refunded: 5 }), "en")).toBe(
      'I added FAQ and updated Treatments. I couldn\'t change About, so it\'s still as before. I returned the 5 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
    expect(siteChangesSummary(changes({ kept: ["About", "Card"], notAdded: ["FAQ"], refunded: 15 }), "en")).toBe(
      'I couldn\'t change About and Card, so they\'re still as before. I couldn\'t add FAQ. I returned the 15 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
    expect(siteChangesSummary(changes({ updated: ["About"], gateFailed: true, refunded: 5 }), "en")).toBe(
      'I updated About. The site\'s code check still fails, though. I returned the 5 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
    expect(siteChangesSummary(changes({ kept: ["About"], unavailable: true }), "en")).toBe("I couldn't start your site to check its pages today. Try again later.")
  })

  it("isolates the names in Arabic", () => {
    expect(siteChangesSummary(changes({ added: ["FAQ"], kept: ["About"], refunded: 5 }), "ar")).toBe(
      `أضفتُ ${isolate("FAQ")}. تعذّر عليّ تغيير ${isolate("About")}، لذا تبقى على حالها. أعدتُ إليك 5 نقاط مقابل ما لم يكتمل. قل «حاول مجددًا» وسأحاول مرة أخرى.`,
    )
    expect(siteChangesSummary(changes({ updated: ["About"] }), "ar")).toContain(`حدّثتُ ${isolate("About")}`)
  })
})

describe("siteBuildSummary in Arabic", () => {
  it("isolates the site and page names", () => {
    const text = siteBuildSummary(outcome(), "ar")
    expect(text).toBe(
      `${isolate("Harbour Physio")} جاهز! بنيتُ جميع الصفحات (3): ${isolate("Home")}، ${isolate("Treatments")} و${isolate("Admin")}. افتح كل صفحة في المعاينة وجرّبها بعرض الهاتف والجهاز اللوحي والحاسوب.`,
    )
  })

  it("words one page and two pages with their own forms", () => {
    expect(siteBuildSummary(outcome({ done: ["Home"] }), "ar")).toBe(
      `${isolate("Harbour Physio")} جاهز! بنيتُ صفحة ${isolate("Home")}. افتحها في المعاينة وجرّبها بعرض الهاتف والجهاز اللوحي والحاسوب.`,
    )
    expect(siteBuildSummary(outcome({ done: ["Home", "Admin"] }), "ar")).toContain("بنيتُ الصفحتين:")
  })

  it("names the failed pages, with Western digits and the refund", () => {
    const text = siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments"], refunded: 10 }), "ar")
    expect(text).toBe(
      `بنيتُ 1 من صفحتين. لم تنجح ${isolate("Treatments")}. أعدتُ إليك 10 نقاط مقابل ما لم يكتمل. قل «حاول مجددًا» وسأعيد بناءها مع الإبقاء على الصفحات المكتملة.`,
    )
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments", "Admin"] }), "ar")).toContain("بنيتُ 1 من 3 صفحات.")
    expect(siteBuildSummary(outcome({ done: ["Home"], failed: ["Treatments", "Admin"] }), "ar")).toContain("وسأعيد بناءهما")
  })

  it("says a website's local data is in this browser, with no bare #", () => {
    expect(ar.agentMessages.siteBackendLocal).not.toMatch(/#/)
    expect(ar.agentMessages.siteBackendLocal).toContain("المتصفح")
    expect(ar.agentMessages.siteBackendLocal).toContain(`«${ar.workspace.header.backend.connect}»`)
    expect(siteBuildSummary(outcome({ backend: "local" }), "ar")).toBe(`${siteBuildSummary(outcome(), "ar")} ${ar.agentMessages.siteBackendLocal}`)
    // Mobile's sentence stays as it was.
    expect(ar.agentMessages.backendLocal).toBe("يُحفظ كل ما تضيفه على الجهاز حاليًا. انقر على «ربط الواجهة الخلفية» في الأعلى عندما تريد نقله إلى السحابة.")
  })

  it("words none, the gate and an unavailable site", () => {
    expect(siteBuildSummary(outcome({ done: [], failed: ["Home"] }), "ar")).toBe("لم أتمكن من بناء الصفحات هذه المرة. قل «حاول مجددًا» وسأحاول مرة أخرى.")
    expect(siteBuildSummary(outcome({ gateFailed: true }), "ar")).toBe("كُتبت الصفحات، لكن فحص شيفرة الموقع ما زال يفشل. قل «حاول مجددًا» وسأصلحه.")
    expect(siteBuildSummary(outcome({ unavailable: true, failed: ["Home"] }), "ar")).toBe("لم أتمكن اليوم من تشغيل موقعك لفحص صفحاته. حاول لاحقًا.")
  })
})

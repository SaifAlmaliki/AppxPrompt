import { describe, expect, it } from "vitest"

import { siteBuildSummary, type SiteBuildOutcome } from "@/lib/agent/web/summary"
import { isolate } from "@/lib/i18n/activity"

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

  it("adds no direction marks", () => {
    expect(siteBuildSummary(outcome(), "en")).not.toMatch(/[\u2068\u2069]/)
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

  it("words none, the gate and an unavailable site", () => {
    expect(siteBuildSummary(outcome({ done: [], failed: ["Home"] }), "ar")).toBe("لم أتمكن من بناء الصفحات هذه المرة. قل «حاول مجددًا» وسأحاول مرة أخرى.")
    expect(siteBuildSummary(outcome({ gateFailed: true }), "ar")).toBe("كُتبت الصفحات، لكن فحص شيفرة الموقع ما زال يفشل. قل «حاول مجددًا» وسأصلحه.")
    expect(siteBuildSummary(outcome({ unavailable: true, failed: ["Home"] }), "ar")).toBe("لم أتمكن اليوم من تشغيل موقعك لفحص صفحاته. حاول لاحقًا.")
  })
})

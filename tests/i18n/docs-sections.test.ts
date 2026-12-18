import { describe, expect, it } from "vitest";
import { docSectionIds } from "@/lib/docs-sections";

const TODAY = [
  "getting-started",
  "writing-prompts",
  "planning",
  "building",
  "editing",
  "themes",
  "phone",
  "backend",
  "export",
  "publish",
  "sharing",
  "credits",
] as const;

describe("docSectionIds", () => {
  it("returns today's 12 sections when websites are off", () => {
    expect(docSectionIds(false)).toEqual([...TODAY]);
  });

  it("puts websites after getting-started and domains after publish", () => {
    const ids = docSectionIds(true);
    expect(ids[1]).toBe("websites");
    expect(ids[ids.indexOf("publish") + 1]).toBe("domains");
  });
});

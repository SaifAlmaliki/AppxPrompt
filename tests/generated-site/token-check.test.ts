import { describe, expect, it } from "vitest"

import { bannedLookProblems, literalColorProblems, physicalClassProblems } from "@/lib/generated-site/token-check"

describe("literalColorProblems", () => {
  it("accepts token colours and their opacity modifiers", () => {
    expect(literalColorProblems('<div className="bg-primary text-foreground hover:bg-surface-muted/80" />')).toEqual([])
    expect(literalColorProblems('<a href="#main" className="text-primary-foreground border-border ring-ring" />')).toEqual([])
    expect(literalColorProblems('className="text-title text-sm font-display font-medium shadow-card"')).toEqual([])
  })

  it.each([
    'className="bg-blue-600"',
    'className="text-white"',
    'style={{ color: "#fff" }}',
    'className="bg-[#123456]"',
    'className="font-[Inter]"',
    "color: rgb(0 0 0)",
    'className="hover:border-slate-200"',
    'className="shadow-black/20"',
    "background: hsl(0 0% 0%)",
    "color: oklch(0.5 0.1 200)",
    'fill="#a1b2c3d4"',
    'className="text-[rgb(0,0,0)]"',
  ])("flags %s", (code) => {
    expect(literalColorProblems(code)).not.toEqual([])
  })

  it("reports the line and the match", () => {
    expect(literalColorProblems('const a = 1\nconst b = "#abcdef"\n<div className="text-white" />')).toEqual([
      "2: #abcdef",
      "3: text-white",
    ])
  })

  it("leaves four-digit and non-hex anchors alone", () => {
    expect(literalColorProblems('href="#about" id="#2024"')).toEqual([])
  })
})

describe("physicalClassProblems", () => {
  it("flags physical sides and accepts logical ones", () => {
    expect(physicalClassProblems('className="ml-2 text-left"')).toHaveLength(2)
    expect(physicalClassProblems('className="ms-2 text-start"')).toEqual([])
    expect(physicalClassProblems('className="left-0 right-4 rounded-l-md border-r pl-3"')).toHaveLength(5)
    expect(physicalClassProblems('className="start-0 end-4 rounded-s-md border-e ps-3 px-5 mx-auto"')).toEqual([])
  })
})

describe("bannedLookProblems", () => {
  it("flags glassy blur, gradient text and wide fixed widths", () => {
    expect(bannedLookProblems('className="backdrop-blur-md"')).not.toEqual([])
    expect(bannedLookProblems('className="w-[480px]"')).not.toEqual([])
    expect(bannedLookProblems('className="min-w-[400px]"')).not.toEqual([])
    expect(bannedLookProblems('className="md:w-[361px]"')).not.toEqual([])
    expect(bannedLookProblems('className="bg-clip-text bg-gradient-to-r"')).toHaveLength(2)
    expect(bannedLookProblems('className="bg-linear-to-b"')).not.toEqual([])
  })

  it("accepts max widths and narrow fixed widths", () => {
    expect(bannedLookProblems('className="max-w-[480px] w-full"')).toEqual([])
    expect(bannedLookProblems('className="w-[360px] min-w-[200px]"')).toEqual([])
  })
})

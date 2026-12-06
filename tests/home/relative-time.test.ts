import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { relativeDistance, useRelativeDistance } from "@/hooks/use-relative-time";

const editedAt = "2026-12-06T14:09:07.000Z";

describe("relativeDistance", () => {
  it("uses the clock it is given", () => {
    expect(relativeDistance(editedAt, Date.parse("2026-12-06T14:09:16.000Z"))).toBe("9 seconds ago");
    expect(relativeDistance(editedAt, Date.parse(editedAt))).toBe("0 seconds ago");
  });
});

describe("useRelativeDistance", () => {
  it("does not read the clock on the server", () => {
    function Probe() {
      return createElement("span", null, useRelativeDistance(editedAt) ?? "pending");
    }
    const html = renderToString(createElement(Probe));
    expect(html).toContain("pending");
    expect(html).not.toContain("ago");
  });
});

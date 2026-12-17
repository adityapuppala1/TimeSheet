import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { countUpTarget, revealProps, tabIndicatorVars } from "../../src/lib/hr-ui-kit";
import { HrStatTile } from "../../src/components/people/ui/HrStatTile";

describe("countUpTarget", () => {
  it("animates only whole, finite, non-negative numbers", () => {
    expect(countUpTarget(42, false)).toBe(42);
    expect(countUpTarget(0, false)).toBe(0);
    expect(countUpTarget(2.5, false)).toBeNull();
    expect(countUpTarget(Number.NaN, false)).toBeNull();
    expect(countUpTarget(-3, false)).toBeNull();
  });
  it("never animates text, missing or masked values", () => {
    expect(countUpTarget("••••", false)).toBeNull();
    expect(countUpTarget("120", false)).toBeNull();
    expect(countUpTarget(null, false)).toBeNull();
    expect(countUpTarget(120, true)).toBeNull();
  });
});

describe("revealProps", () => {
  it("staggers with a capped delay", () => {
    expect(revealProps(0)).toEqual({ className: "stagger-in", style: { "--stagger-delay": "0ms" } });
    expect(revealProps(500).style).toEqual(revealProps(12).style);
  });
  it("keeps the caller's classes", () => {
    expect(revealProps(1, "min-w-0").className).toBe("min-w-0 stagger-in");
  });
});

describe("tabIndicatorVars", () => {
  it("returns the active tab's box", () => {
    expect(tabIndicatorVars({ offsetLeft: 4, offsetTop: 48, offsetWidth: 120, offsetHeight: 44 })).toEqual({
      "--hr-tab-x": "4px", "--hr-tab-y": "48px", "--hr-tab-w": "120px", "--hr-tab-h": "44px"
    });
  });
  it("returns null with no tab or an unmeasured one", () => {
    expect(tabIndicatorVars(null)).toBeNull();
    expect(tabIndicatorVars({ offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0 })).toBeNull();
  });
});

describe("HrStatTile", () => {
  const html = (props: Parameters<typeof HrStatTile>[0]) => renderToStaticMarkup(createElement(HrStatTile, props));
  it("gives screen readers the final value and hides the rolling digits", () => {
    const out = html({ label: "Waiting", value: 1234 });
    expect(out).toContain('<span class="sr-only">1,234</span>');
    expect(out).toMatch(/<span aria-hidden="true"[^>]*>/);
  });
  it("renders a masked value verbatim, once, with no counter", () => {
    const out = html({ label: "Salary", value: 98765, masked: true });
    expect(out).not.toContain("sr-only");
    expect(out).not.toContain("98765");
    expect(out).not.toContain("98,765");
  });
  it("renders text values as they are", () => {
    const out = html({ label: "Status", value: "Locked" });
    expect(out).toContain("Locked");
    expect(out).not.toContain("aria-hidden=\"true\"");
  });
});

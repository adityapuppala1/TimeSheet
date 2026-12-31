/** The parts of the phone design: the day bar's hours, and rows that are one control or none. */
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { DayBar, dayWindow, Figures, PhoneItem } from "../../src/components/phone/kit";

const html = (node: ReactNode) => renderToStaticMarkup(h(MemoryRouter, null, node));

describe("dayWindow", () => {
  it("holds the shift, whole hours, and room at both ends", () => {
    expect(dayWindow({ from: 570, to: 1110 }, [], 600)).toEqual({ from: 540, to: 1140 });
  });
  it("grows with what happened outside of the shift, and with now", () => {
    expect(dayWindow({ from: 570, to: 1110 }, [{ from: 370, to: 700, kind: "work" }], 1300)).toEqual({ from: 300, to: 1380 });
  });
  it("never starts before midnight, and holds without a shift", () => {
    expect(dayWindow(null, [], 5).from).toBe(0);
  });
});

describe("the parts", () => {
  it("say the day in words, and hide the drawing", () => {
    expect(html(h(DayBar, { shift: { from: 540, to: 1080 }, parts: [{ from: 540, to: 600, kind: "work" }], now: 600, label: "1 hour worked of 8" }))).toContain('role="img" aria-label="1 hour worked of 8"');
  });
  it("make a row a link, a button, or plain text", () => {
    expect(html(h(PhoneItem, { title: "A", to: "/x" }))).toContain('<a class="phone-item focus-ring" href="/x"');
    expect(html(h(PhoneItem, { title: "A", onClick: () => undefined }))).toContain('<button type="button"');
    expect(html(h(PhoneItem, { title: "A" }))).toMatch(/^<li class="phone-item">/);
  });
  it("name every figure", () => {
    expect(html(h(Figures, { of: [{ value: 9, label: "working" }] }))).toContain("<dt>working</dt><dd>9</dd>");
  });
});

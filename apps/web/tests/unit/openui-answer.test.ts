import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OpenUiAnswer from "../../src/components/ai/openui/OpenUiRich";

const render = (content: string) => renderToStaticMarkup(createElement(OpenUiAnswer, { content }));

describe("OpenUiAnswer", () => {
  it("draws a valid program as components", () => {
    const html = render('```openui\nroot = Stack([k, b])\nk = KpiRow([Kpi("Hours", "31.5")])\nb = ActionBar([Button("Open", "open_timesheet")])\n```');
    expect(html).toContain("31.5");
    expect(html).toContain("<button");
  });
  it("renders markdown for an invalid program", () => {
    expect(render("```openui\nroot = Nope(1)\n```")).not.toContain("<button");
  });
});

// @vitest-environment jsdom
/** Buddy Chat message HTML: only the small allow-list comes through, and links open safely. */
import { describe, expect, it } from "vitest";
import { safeBuddyHtml } from "../../src/lib/safe-html";

const clean = (html: string) => safeBuddyHtml(html).__html;

describe("sanitising a message", () => {
  it("drops scripts, handlers, pictures, frames, styles and headings", () => {
    const out = clean('<h1 style="color:red" class="x">Hi</h1><script>alert(1)</script><img src=x onerror=alert(1)><iframe src="//x"></iframe><p onclick="a()">ok</p>');
    expect(out).not.toMatch(/script|onerror|onclick|<img|<iframe|<h1|style=|class=/);
    expect(out).toContain("<p>ok</p>");
  });

  it("keeps formatting and mentions", () => {
    const html = '<p><strong>a</strong> <em>b</em> <span data-mention-id="u2">@Meera</span></p><ul><li><p>c</p></li></ul>';
    expect(clean(html)).toBe(html);
  });

  it("keeps only web and mail links, in a new tab with no way back", () => {
    const box = document.createElement("div");
    box.innerHTML = clean('<a href="javascript:alert(1)">a</a><a href="/app/x">b</a><a href="https://example.com">c</a>');
    const [a, b, c] = box.querySelectorAll("a");
    expect(a.hasAttribute("href")).toBe(false);
    expect(b.hasAttribute("href")).toBe(false);
    expect(c.getAttribute("href")).toBe("https://example.com");
    expect(c.getAttribute("target")).toBe("_blank");
    expect(c.getAttribute("rel")).toContain("noopener");
  });

  it("answers nothing for nothing", () => {
    expect(clean("")).toBe("");
  });
});

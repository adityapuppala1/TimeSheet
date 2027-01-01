import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The browser security header lives only in the nginx template, which the Vite dev server never
 * uses. A preview that works in development can therefore be blocked on every real installation.
 */
const template = readFileSync(resolve(__dirname, "../../nginx.conf.template"), "utf8");
const header = /add_header Content-Security-Policy "([^"]+)"/.exec(template)?.[1] ?? "";
const rules = new Map(header.split(";").map((part) => {
  const [name, ...sources] = part.trim().split(/\s+/);
  return [name, sources] as const;
}));

describe("the content security rule nginx sends", () => {
  it("lets PDF previews show a blob: address in a frame, and the YouTube player, and no other site", () => {
    expect(rules.get("frame-src")).toEqual(["'self'", "blob:", "https://www.youtube-nocookie.com", "${LEARNING_SCORM_ORIGIN}"]);
  });

  it("allows YouTube in a frame only: no script, picture, video or request of it", () => {
    expect([...rules].filter(([, sources]) => sources.some((s) => s.includes("youtu"))).map(([name]) => name)).toEqual(["frame-src"]);
  });

  it("stays a valid rule when no address for course packages is set", () => {
    // envsubst leaves nothing where an unset variable stood; the image declares it empty so it IS replaced.
    const rendered = header.replace(/\$\{[A-Z_]+\}/g, "");
    expect(/frame-src ([^;]*);/.exec(rendered)?.[1]?.trim()).toBe("'self' blob: https://www.youtube-nocookie.com");
    expect(rendered).not.toContain("$");
    expect(readFileSync(resolve(__dirname, "../../Dockerfile"), "utf8")).toContain('ENV LEARNING_SCORM_ORIGIN=""');
  });

  it("still refuses plug-ins, being framed, and inline scripts", () => {
    expect(rules.get("object-src")).toEqual(["'none'"]);
    expect(rules.get("frame-ancestors")).toEqual(["'none'"]);
    expect(rules.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });
});

describe("the access log", () => {
  /** The first rule that fits, as nginx does it. */
  const logged = (source: string, value: string): string => {
    const block = template.split(`map $${source} `)[1]!.split("\n}")[0]!;
    for (const [, pattern, name] of block.matchAll(/"~([^"]+)" \$(\w+)\/:private;/g)) {
      const found = new RegExp(pattern!).exec(value);
      if (found) return `${found.groups![name!]}/:private`;
    }
    return value;
  };
  it.each([
    ["/api/hr/surveys/mine/abc/answers", "/api/hr/surveys/:private"],
    ["/api/hr/surveys/mine/media/abc", "/api/hr/surveys/:private"],
    ["/app/surveys?survey=abc", "/app/surveys/:private"],
    ["/app/people/surveys/abc", "/app/people/surveys/:private"],
    ["/api/buddy/chats/5", "/api/buddy/:private"],
    ["/api/hr/announcements/mine", "/api/hr/announcements/mine"]
  ])("writes %s as %s", (address, line) => expect(logged("request_uri", address)).toBe(line));
  it("and the same of the page that asked", () => {
    expect(logged("http_referer", "https://x.test/app/surveys?survey=abc")).toBe("https://x.test/app/surveys/:private");
    expect(logged("http_referer", "https://x.test/app/people/surveys/abc")).toBe("https://x.test/app/people/surveys/:private");
    expect(logged("http_referer", "https://x.test/app/chat/5")).toBe("https://x.test/app/chat/:private");
    expect(logged("http_referer", "https://x.test/app/tickets/5")).toBe("https://x.test/app/tickets/5");
  });
});

describe("what the browser may ask a person for", () => {
  it("allows the camera and the location, which the app itself uses, on its own pages only", () => {
    const policy = /add_header Permissions-Policy "([^"]+)"/.exec(template)?.[1].split(", ") ?? [];
    expect(policy).toEqual(expect.arrayContaining(["camera=(self)", "geolocation=(self)", "microphone=()"]));
    expect(policy.filter((p) => !p.endsWith("=()"))).toHaveLength(2);
  });
});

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
  it("lets PDF previews show a blob: address in a frame, and no other site", () => {
    expect(rules.get("frame-src")).toEqual(["'self'", "blob:", "${LEARNING_SCORM_ORIGIN}"]);
  });

  it("stays a valid rule when no address for course packages is set", () => {
    // envsubst leaves nothing where an unset variable stood; the image declares it empty so it IS replaced.
    const rendered = header.replace(/\$\{[A-Z_]+\}/g, "");
    expect(/frame-src ([^;]*);/.exec(rendered)?.[1]?.trim()).toBe("'self' blob:");
    expect(rendered).not.toContain("$");
    expect(readFileSync(resolve(__dirname, "../../Dockerfile"), "utf8")).toContain('ENV LEARNING_SCORM_ORIGIN=""');
  });

  it("still refuses plug-ins, being framed, and inline scripts", () => {
    expect(rules.get("object-src")).toEqual(["'none'"]);
    expect(rules.get("frame-ancestors")).toEqual(["'none'"]);
    expect(rules.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });
});

describe("what the browser may ask a person for", () => {
  it("allows the camera and the location, which the app itself uses, on its own pages only", () => {
    const policy = /add_header Permissions-Policy "([^"]+)"/.exec(template)?.[1].split(", ") ?? [];
    expect(policy).toEqual(expect.arrayContaining(["camera=(self)", "geolocation=(self)", "microphone=()"]));
    expect(policy.filter((p) => !p.endsWith("=()"))).toHaveLength(2);
  });
});

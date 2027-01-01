#!/usr/bin/env node
/**
 * WHAT: a WCAG 2.1 contrast check over the colour pairs this app actually draws, read from the
 * source files that define them — `apps/web/src/index.css` (the `:root` and `.dark` token
 * blocks) and `apps/web/src/lib/identity-colors.ts` (the eight project-mark fills).
 *
 * WHY A SCRIPT AND NOT A NOTE: Phase 2 of the V12 work measured the seven accent palettes with a
 * throwaway validator and deleted it; the next time a tone was added the arithmetic had to be
 * re-derived. This is that validator, kept. It has no dependencies and no browser: contrast is
 * arithmetic over the tokens, and the tokens are text.
 *
 * WHAT COUNTS AS A PASS (WCAG 2.1):
 *  - normal text against its background: 4.5:1 (1.4.3 AA)
 *  - large text (>= 18.66px bold or 24px) and NON-TEXT user-interface components — a status dot,
 *    a column's coloured border, a bar — against the adjacent surface: 3:1 (1.4.11)
 *
 * Usage: `node scripts/contrast-check.mjs` (or `npm run check:contrast`). Prints every pair and
 * exits 1 when any pair is below its threshold.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const indexCss = readFileSync(resolve(here, "../apps/web/src/index.css"), "utf8");
const looksCss = readFileSync(resolve(here, "../apps/web/src/looks.css"), "utf8");
const kitCss = readFileSync(resolve(here, "../apps/web/src/phone-kit.css"), "utf8");
const identitySource = readFileSync(resolve(here, "../apps/web/src/lib/identity-colors.ts"), "utf8");
const accentSource = readFileSync(resolve(here, "../packages/shared/src/appearance.ts"), "utf8");

/* ---------------------------------------------------------------- colour maths */

/** "204 80% 40%" → [r, g, b] in 0..1 */
export function hslTripletToRgb(triplet) {
  const m = /^\s*(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%/.exec(triplet);
  if (!m) throw new Error(`not an HSL triplet: "${triplet}"`);
  const h = ((Number(m[1]) % 360) + 360) % 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m0 = l - c / 2;
  let [r, g, b] = [0, 0, 0];
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m0, g + m0, b + m0];
}

function channel(v) {
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function luminance(rgb) {
  const [r, g, b] = rgb.map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const la = luminance(hslTripletToRgb(a));
  const lb = luminance(hslTripletToRgb(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Alpha-blend `over` onto `under` (both HSL triplets) and return the result as an rgb array. */
function blend(overTriplet, alpha, underTriplet) {
  const o = hslTripletToRgb(overTriplet);
  const u = hslTripletToRgb(underTriplet);
  return o.map((v, i) => v * alpha + u[i] * (1 - alpha));
}
function contrastRgbVsTriplet(rgb, triplet) {
  const la = luminance(rgb);
  const lb = luminance(hslTripletToRgb(triplet));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
/** Must match IDENTITY_WASH_ALPHA in apps/web/src/lib/identity-colors.ts. */
const WASH_ALPHA = Number((identitySource.match(/IDENTITY_WASH_ALPHA = ([\d.]+)/) ?? [])[1] ?? 0.12);

/* ---------------------------------------------------------------- token parsing */

/** The `--name: h s% l%;` declarations inside the first block whose selector matches. */
function tokens(selector, css = indexCss) {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = css.slice(open + 1, end);
  const out = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([\d.]+\s+[\d.]+%\s+[\d.]+%)/g)) out[m[1]] = m[2];
  return out;
}

const light = tokens(":root {");
const dark = tokens(".dark {");
/** The looks of the phone design: what looks.css sets, over the values of the theme. Its main colour stands in a rule of its own. */
function look(name, theme) {
  const root = `html[data-look="${name}"]`;
  const accent = name === "professional" ? '[data-accent="teal"]' : "";
  const rules = theme === "light" ? [`${root} {`, name === "classic" ? `${root}[data-accent] {` : `${root}${accent} {`] : [`${root}.dark {`, name === "classic" ? `${root}.dark[data-accent] {` : `${root}${accent}.dark {`];
  return Object.assign({}, theme === "light" ? light : dark, ...rules.map((rule) => tokens(rule, looksCss)));
}

/** Classic's colour for each subject (classic-colours.css), and the navy written on them, as rgb arrays. */
const areasCss = readFileSync(resolve(here, "../apps/web/src/classic-colours.css"), "utf8");
const hexRgb = (hex) => hex.slice(1).match(/../g).map((d) => parseInt(d, 16) / 255);
const areas = [...areasCss.matchAll(/--area-([a-z]+): (#[0-9a-f]{6});/g)].map((m) => ({ id: m[1], rgb: hexRgb(m[2]) }));
const areaInk = areas.find((a) => a.id === "ink")?.rgb;
if (areas.length !== 9 || !areaInk) throw new Error("the colours of the Classic look were not parsed");
const mix = (a, b, share) => a.map((v, i) => v * share + b[i] * (1 - share));
/** What classic-colours.css writes on a page's head in each theme. */
const AREA_HEAD = { light: { ground: null, share: 1, ink: "#14203a", soft: "#2b3856", work: "#14203a", now: "#a3123a", wash: 0.36 }, dark: { ground: "#0c1322", share: 0.3, ink: "#ffffff", soft: "#dfe7f5", work: null, now: "#ffc233", wash: 0.24 } };

/** The dark head of a page (phone-kit.css), as rgb arrays: its ground, which may run from one colour to another, and what is written on it. */
function hero(name, theme) {
  const root = `html[data-look="${name}"]`;
  const body = (rule) => new RegExp(`${rule.replace(/[[\].]/g, "\\$&")} \\{([^}]*)\\}`).exec(kitCss)?.[1] ?? "";
  const vars = {};
  for (const rule of theme === "light" ? [root] : [root, `${root}.dark`]) for (const m of body(rule).matchAll(/--(hero[a-z-]*):\s*([^;]+);/g)) vars[m[1]] = m[2];
  const rgb = (hex) => (hex.length === 4 ? [...hex.slice(1)].map((d) => d + d) : hex.slice(1).match(/../g)).map((d) => parseInt(d, 16) / 255);
  const colours = (value) => [...(value ?? "").matchAll(/#[0-9a-f]{3,6}/gi)].map((m) => rgb(m[0]));
  const grounds = colours(vars.hero);
  if (grounds.length === 0) throw new Error(`no head colours parsed for ${name}`);
  return { grounds, ink: colours(vars["hero-ink"])[0], soft: colours(vars["hero-soft"])[0], work: colours(vars["hero-work"])[0], now: colours(vars["hero-now"])[0] };
}
function contrastRgb(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const identity = [...identitySource.matchAll(/\{\s*id:\s*"(\w+)",\s*light:\s*"([^"]+)",\s*dark:\s*"([^"]+)"\s*\}/g)].map((m) => ({
  id: m[1],
  light: m[2],
  dark: m[3]
}));
if (identity.length === 0) throw new Error("no identity colours parsed");

/** The seven accent palettes a person can choose (packages/shared): `id: { light: {primary, foreground}, dark: {…} }`. */
const accents = [...accentSource.matchAll(/(\w+):\s*\{\s*label:[^{]*?light:\s*\{\s*primary:\s*"([^"]+)",\s*foreground:\s*"([^"]+)"\s*\},[^{]*?dark:\s*\{\s*primary:\s*"([^"]+)",\s*foreground:\s*"([^"]+)"\s*\}/gs)].map((m) => ({
  id: m[1],
  light: { primary: m[2], foreground: m[3] },
  dark: { primary: m[4], foreground: m[5] }
}));
if (accents.length === 0) throw new Error("no accent palettes parsed");

/* ---------------------------------------------------------------- the pairs */

const TEXT = 4.5;
const UI = 3;
const WHITE = "0 0% 100%";
/** ProjectMark's initial in the dark theme (components/ProjectMark.tsx). */
const MARK_DARK_INK = "224 38% 8%";

const checks = [];
function check(theme, label, ratio, threshold, { gating = true } = {}) {
  checks.push({ theme, label, ratio, threshold, gating, pass: ratio >= threshold });
}
/** Reported, not gating: an indicator that repeats information given by adjacent text (a status
 *  dot beside its label, a column border under its heading, the today line among dated bars) is
 *  not a component a person must perceive to use the page (1.4.11's "required to identify"). */
const REPORT_ONLY = { gating: false };

for (const [theme, t, ink, name] of [
  ["light", light, WHITE],
  ["dark", dark, MARK_DARK_INK],
  ...["professional", "classic"].flatMap((name) => [["light", look(name, "light"), WHITE, name], ["dark", look(name, "dark"), MARK_DARK_INK, name]])
]) {
  const before = checks.length;
  // Identity marks: the initial on its fill. Marks are 11–14px bold on a 20–32px tile: TEXT.
  for (const c of identity) check(theme, `identity ${c.id}: initial on fill`, contrast(c[theme], ink), TEXT);
  // Identity marks against the surfaces they sit on (a non-text component, 1.4.11).
  for (const c of identity) check(theme, `identity ${c.id}: fill vs background`, contrast(c[theme], t.background), UI);
  // The ticket sheet's header wash (7.5): body and muted text over the card tinted by each identity colour.
  for (const c of identity) {
    const washed = blend(c[theme], WASH_ALPHA, t.card);
    check(theme, `wash ${c.id}: foreground over tinted card`, contrastRgbVsTriplet(washed, t.foreground), TEXT);
    check(theme, `wash ${c.id}: muted-foreground over tinted card`, contrastRgbVsTriplet(washed, t["muted-foreground"]), TEXT);
  }

  // Status / priority tone dots on group headings and Board column top borders (non-text UI).
  for (const tone of ["success", "warning", "destructive", "info", "primary"]) {
    check(theme, `tone ${tone}: dot/border vs card`, contrast(t[tone], t.card), UI, REPORT_ONLY);
  }

  /*
   * A BADGE'S TEXT ON ITS OWN TINT, and this one GATES.
   *
   * The dot check above is a 3:1 non-text rule and report-only, and for two years it was the only
   * thing looking at these tones. It cannot see the case that actually matters: `Badge` fills with
   * `bg-<tone>/15` and writes on it at 10.5px, where 4.5:1 applies. Measured on the running app on
   * 2026-09-24, before `--<tone>-ink` existed: "HIGH" 2.09:1, "MEDIUM" 3.63. Both shipped, because
   * nothing here asked.
   *
   * Checked at 15%, the tint `Badge` actually paints, because that is the HARDER case — and the
   * first version of this check got that backwards and used 10%. A stronger tint is a DARKER
   * background on a light theme, so dark text has LESS contrast against it, not more. The gate
   * said 4.75 while the browser measured 4.44 on the same badge. Measure the tint that ships.
   */
  for (const tone of ["success", "warning", "destructive", "info"]) {
    const chip = blend(t[tone], 0.15, t.card);
    check(theme, `tone ${tone}: badge text on its own tint`, contrastRgbVsTriplet(chip, t[`${tone}-ink`]), TEXT);
  }
  check(theme, "tone muted: dot vs card", contrast(t["muted-foreground"], t.card), UI, REPORT_ONLY);

  // Plan marks on the chart surface.
  check(theme, "plan-today line vs card", contrast(t["plan-today"], t.card), UI, REPORT_ONLY);
  check(theme, "plan-critical bar vs card", contrast(t["plan-critical"], t.card), UI, REPORT_ONLY);

  // Capacity ramp: the 11px cell figure on each step, coloured by `--capacity-N-foreground`.
  for (const step of [0, 1, 2, 3, 4]) {
    check(theme, `capacity-${step}: cell text`, contrast(t[`capacity-${step}-foreground`], t[`capacity-${step}`]), TEXT);
  }

  // Body and muted text on the two surfaces the V12 components use.
  check(theme, "foreground on background", contrast(t.foreground, t.background), TEXT);
  check(theme, "muted-foreground on card", contrast(t["muted-foreground"], t.card), TEXT);
  check(theme, "primary-foreground on primary (buttons)", contrast(t["primary-foreground"], t.primary), TEXT);

  // Every chosen accent replaces --primary/--primary-foreground at runtime: button text on each.
  for (const a of accents) check(theme, `accent ${a.id}: button text on primary`, contrast(a[theme].foreground, a[theme].primary), TEXT);

  if (name) {
    // Links and chosen items write in the main colour, on a card, on the page and on a tint of itself.
    check(theme, "primary as text on card", contrast(t.primary, t.card), TEXT);
    check(theme, "primary as text on background", contrast(t.primary, t.background), TEXT);
    check(theme, "primary as text on its own tint", contrastRgbVsTriplet(blend(t.primary, 0.1, t.card), t.primary), TEXT);
    check(theme, "muted-foreground on background", contrast(t["muted-foreground"], t.background), TEXT);
    check(theme, "muted-foreground on muted", contrast(t["muted-foreground"], t.muted), TEXT);
    for (const tone of ["success", "warning", "destructive", "info"]) check(theme, `tone ${tone}: text on its fill`, contrast(t[`${tone}-foreground`], t[tone]), TEXT);
    // Professional keeps a chosen accent, as text too. looks.css has a colour of its own for the ones that would be too dark.
    if (name === "professional") {
      for (const a of accents.filter((a) => a.id !== "teal")) {
        const rule = `html[data-look="professional"][data-accent="${a.id}"]${theme === "dark" ? ".dark" : ""} {`;
        const own = looksCss.includes(rule) ? tokens(rule, looksCss) : { primary: a[theme].primary, "primary-foreground": a[theme].foreground };
        check(theme, `accent ${a.id}: button text`, contrast(own["primary-foreground"], own.primary), TEXT);
        check(theme, `accent ${a.id}: text on card`, contrast(own.primary, t.card), TEXT);
        check(theme, `accent ${a.id}: text on background`, contrast(own.primary, t.background), TEXT);
        check(theme, `accent ${a.id}: text on its own tint`, contrastRgbVsTriplet(blend(own.primary, 0.1, t.card), own.primary), TEXT);
      }
    }
    // The dark head: its gradient is measured at both ends, and what lies between them is between these.
    const head = hero(name, theme);
    for (const ground of head.grounds) {
      check(theme, "head: title", contrastRgb(head.ink, ground), TEXT);
      check(theme, "head: text", contrastRgb(head.soft, ground), TEXT);
      check(theme, "head: hours worked", contrastRgb(head.work, ground), UI);
      check(theme, "head: now", contrastRgb(head.now, ground), UI);
    }
    // Classic: every subject's tile, its page head, and the wash of a page without a head.
    if (name === "classic") {
      const h = AREA_HEAD[theme];
      for (const a of areas.filter((a) => a.id !== "ink")) {
        check(theme, `area ${a.id}: icon and letters on the tile`, contrastRgb(areaInk, a.rgb), TEXT);
        const ground = h.ground ? mix(a.rgb, hexRgb(h.ground), h.share) : a.rgb;
        check(theme, `area ${a.id}: head title`, contrastRgb(hexRgb(h.ink), ground), TEXT);
        check(theme, `area ${a.id}: head text`, contrastRgb(hexRgb(h.soft), ground), TEXT);
        check(theme, `area ${a.id}: hours worked`, contrastRgb(h.work ? hexRgb(h.work) : a.rgb, ground), UI);
        check(theme, `area ${a.id}: now`, contrastRgb(hexRgb(h.now), ground), UI);
        const wash = mix(a.rgb, hslTripletToRgb(t.background), h.wash);
        check(theme, `area ${a.id}: text on the wash`, contrastRgbVsTriplet(wash, t.foreground), TEXT);
        check(theme, `area ${a.id}: quiet text on the wash`, contrastRgbVsTriplet(wash, t["muted-foreground"]), TEXT);
        check(theme, `area ${a.id}: link on the wash`, contrastRgbVsTriplet(wash, t.primary), TEXT);
      }
    }
    // Pills and notes of the phone's kit: a tint of 10%, on a card or straight on the page.
    for (const surface of ["card", "background"]) {
      for (const tone of ["success-ink", "warning-ink", "destructive-ink", "info-ink", "muted-foreground", "primary"]) {
        const tint = blend(t[tone], 0.1, t[surface]);
        check(theme, `pill ${tone} on ${surface}`, contrastRgbVsTriplet(tint, t[tone]), TEXT);
        check(theme, `note ${tone} on ${surface}: text`, contrastRgbVsTriplet(tint, t.foreground), TEXT);
        check(theme, `note ${tone} on ${surface}: action`, contrastRgbVsTriplet(tint, t.primary), TEXT);
      }
    }
    check(theme, "accent-foreground on accent", contrast(t["accent-foreground"], t.accent), TEXT);
    for (const c of checks.slice(before)) c.label = `${name}: ${c.label}`;
  }
}

/* ---------------------------------------------------------------- report */

let failures = 0;
let notes = 0;
for (const c of checks) {
  let mark = "ok  ";
  if (!c.pass) {
    if (c.gating) {
      failures++;
      mark = "FAIL";
    } else {
      notes++;
      mark = "note";
    }
  }
  const suffix = c.gating ? "" : "  (redundant indicator; reported only)";
  console.log(`${mark} ${c.theme.padEnd(5)} ${c.ratio.toFixed(2).padStart(5)} >= ${c.threshold}  ${c.label}${suffix}`);
}
console.log(`
${checks.length - failures - notes}/${checks.length} pairs meet WCAG 2.1 AA; ${failures} gating failure(s), ${notes} note(s)`);
// Not process.exit(): on a busy machine that ends the script before its last lines are read.
process.exitCode = failures ? 1 : 0;

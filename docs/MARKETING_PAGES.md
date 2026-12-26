# Public marketing pages

> **Audience:** engineers editing `/`, `/pitch` or `/login` · **Type:** explanation + rules ·
> [Documentation index](README.md)

The three pages an unauthenticated visitor can reach, plus the rule that governs all of them.

| Route | File | Purpose |
|---|---|---|
| `/` | `apps/web/src/pages/Landing.tsx` | Sells the product. A dark hero, the argument, a day in the product, modules, tour, connectors, SaaS model, AI trust, security, feature grid, pricing, FAQ, closing call to action. Each section is a component in `components/marketing/landing/`; `Landing.tsx` holds the data arrays and wraps each one in `<Section id>`. See [The landing page, section by section](#the-landing-page-section-by-section). |
| `/pitch` | `apps/web/src/pages/PitchDeck.tsx` | Sells the thesis. Numbered slides: problem, audience, product, moat, AI position, revenue model, what's next. |
| `/login` | `apps/web/src/pages/Login.tsx` | Two-panel sign-in — form plus `AuthBrandPanel`. |

Supporting components live in `apps/web/src/components/marketing/`; the landing page's own sections live
in `apps/web/src/components/marketing/landing/`.

---

## The landing page, section by section

In page order. Each id is an anchor the nav, the footer and old deep links use; "fed from" says where
the section's words and numbers come from, so you edit the source and not a copy.

| Section id | Component (`landing/`) | Fed from |
|---|---|---|
| (hero, dark) | `HeroSection` + `HeroGlobe`/`HeroRotator` | Own copy; trust items are architectural facts (database per organization, bring-your-own key, audit log of who did what). Signup-closed rule below. |
| (hero screenshot) | `HeroShot` | Browser-frame screenshot with an address bar, tilted back and settling flat once on first view (a transform on the wrapper; flat on phones and under reduced motion). |
| (proof strip, marquee) | `ProofStrip`, `FeatureMarquee` | Counts derived from `FEATURES`, `connectors.ts`, `PLAN_TIER_LIMITS`, the trial constants. The numbers count up once on first view; the real value is always in the DOM (an sr-only span), and nothing counts under reduced motion. |
| `why` | `WhySection` | Own copy. |
| `core` | `OneRecord` | `ONE_RECORD`, `RECORD_SOURCES`, `RECORD_READERS` in `Landing.tsx`. |
| `day` | `DayInTimeSphere` + `DayScenes` | Plan badges from `DAY_STEP_GATES` via `lowestTierFor`. |
| `automation` | `AutomationSection` | `TIMED_JOBS`, `FLEX_JOBS` in `automation-data.ts`: each time is the worker's own cron string (named per entry); configurable schedules print the knob, not a time. Pills via `pillFor`. |
| `modules` | `ModulesSection` | `MODULE_COPY`, derived from `FEATURES` titles. |
| `diff` | `DifferentiatorsSection` | `MOATS` in `moats.ts`, the same list the pitch deck uses. |
| `tour` | `TourSection` | `TOUR` (real screenshots). Auto-advances every 6 s under a progress line; pauses on hover, focus, off screen and reduced motion; stops for good once a tab is picked. |
| `connect` | `ConnectSection` | `connectors.ts`: family cards plus an orbit of every connector's mark; the active family cycles and follows hover or focus. |
| `intake` | `IntakeSection` | Sources that really create tickets (email, Slack, Teams, Google Chat, Telegram) into AI triage into assignee and SLA clock; every stage is cited in the component header. Chat pills from `allowedChatPlatforms`. Duplicate detection is deliberately not shown (it runs from the new-ticket form, not intake). |
| `saas` | `SaasSection` | `PLATFORM`, `DEPLOYMENT_MODELS` (the deployment dialog's list), trial constants. |
| `ai-modules` | `AiModulesSection` | `AI_MODULES` in `ai-modules-data.ts`: one line per `ai-capability.registry.ts` capability, a registry comment on each; pills derived from `PLAN_TIER_LIMITS` via `tier-gates.ts`; lines that reach no model say "No AI". |
| `ai` (dark) | `AiSection` | Ask AI demo, example budget meter (ceiling from `PLAN_TIER_LIMITS.TEAM`), four small cards, then `AI_GUARDRAILS` and `AuthorityLadder`. |
| `security` | `SecuritySection` | `PLAN_TIER_LIMITS`, `WORKFLOW`. |
| `features` | `FeatureExplorer` (not in `landing/`) | `FEATURES` and `FEATURE_GROUP_SHOTS`; the count is `FEATURES.length`. One group at a time, so the grid stays short. |
| `pricing` | `PricingSection` | See below. Cards ripple a dotted field on hover (CSS only, `landing-px`). |
| `faq` | `FaqSection` | `FAQ` in `faq.ts`, the same list `/contact` draws three answers from. |
| (closing, dark) | `ClosingSection` | Trust line derived from `PLAN_TIER_LIMITS` and the trial constants; strands from `components/ui/strands-gl.tsx`. |
| (footer) | `LandingFooter` | Fixed links, the build version. |

**Pricing.** The cards' prices are `PRICING` in `Landing.tsx` (from `planTierPriceLabel`); the seat slider
multiplies `PLAN_TIER_LIST_PRICES.TEAM.perSeatMinor` and disappears if a tier has no list price. The lines
on each card are not typed anywhere: `landing/plan-lists.ts` selects and formats the rows of
`PLAN_COMPARISON_GROUPS`, exported from `PricingDialog.tsx`. The short list picks rows by label (a unit
test, `apps/web/tests/unit/plan-lists.test.ts`, fails if a label stops matching), the expanded list is every
row a plan includes in the dialog's groups, and Enterprise lists only what it adds over Team. "Compare all
features" opens `PricingDialog` itself; there is one comparison table. Tier-varying rows, including the
attendance and people rows, read `PLAN_TIER_LIMITS`.

**Signup closed.** An operator can close self-serve signup (a single-organization install always has it
closed). The hero, the pricing cards and the closing section then say "Talk to us" and go to `/contact`,
and the closing section and billing steps drop the trial. `useSignupStatus` reports `undefined` while
loading or on error, and `undefined` keeps the trial buttons (the signup page states the truth).

### The `landing/` folder conventions

- **A section component renders its contents; `Landing.tsx` wraps it in `<Section id>`.** Components that
  use landing CSS import `./landing.css`.
- **`landing-dark` makes a navy surface in both app themes** (the hero, `ai`, the closing section). It
  re-declares the theme's custom properties, so ordinary utilities (`bg-card`, `text-muted-foreground`,
  `<Button>`) just work inside it. `landing-dark-glow` adds the static radial wash. **The trap:** Tailwind v4
  derives `--color-card: hsl(var(--card))` on `:root`, where `var()` is substituted at declaration, so
  re-declaring `--card` alone changes nothing for `bg-card`. Every token re-declared in `.landing-dark` must
  also be mirrored as its `--color-*` property; the header of `landing.css` has the full explanation.
- **Accent tokens.** `landing-acc-1` to `landing-acc-6` set `--acc`; read it with `hsl(var(--acc))` and use
  it for icons and tints instead of a hex.
- **Pausing.** A component with motion puts `data-paused={!useOnScreen(ref)}` on its root; the shared pause
  rule in `landing.css` lists the animations that stop under it, and timers are gated on the same flag.
  Reduced motion goes through `usePrefersReducedMotion` (`lib/use-motion.ts`). Canvas goes through
  `createRenderLoop` only.
- **Only `transform` and `opacity` animate in CSS.** Theme tokens only (the page must work in both app
  themes). `h-* w-*` rather than `size-*`; lucide icons or in-tree marks; no new dependencies.
  **A deliberate exception:** `landing-wire` and `landing-flow` animate `stroke-dashoffset` while their section is on screen. This is allowed because `stroke-dashoffset` was measured as not the expensive part (see the canvas and SVG notes above), both animations pause off screen and under reduced motion, and no SVG transform is animated.

### Marketing components the landing page no longer mounts

`ProductLoop`, `ProductStack` and `AuroraBackdrop` are used only by `/pitch` (`PitchDeck.tsx`).
`MarketingBackdrop` is mounted nowhere (only comments mention it); `AuthScene` and `AuthBrandPanel` are the
sign-in page's. The old landing hero, "Why us", platform-guarantee and stand-alone stat-band blocks were
replaced by the sections above. `FeatureExplorer` and `StatBand` ARE still mounted on `/` (the former for
`#features`, the latter inside `ProofStrip`).

---

## Tier-gated claims are generated, not written

Anything in `PricingDialog.tsx` that differs by plan — seats, the AI spend ceiling, SSO providers,
chat platforms, face verification, the attendance and people modules — is rendered from
`PLAN_TIER_LIMITS` in `@timesheet/shared`. The landing pricing cards print lines computed from those same
rows (see "Pricing" above), so a plan's contents are written in exactly one place. The
control-plane seed (`apps/api/prisma/control/seed.ts`) writes the same constant into
`PlanTierLimit`, so a table cell and the limit the platform enforces cannot disagree.

This exists because they did disagree. The table advertised **face verification on Team** while the
seed grants it to Enterprise only — and that feature *fails closed*, so a Team customer's admin
would have been refused when they tried to enable it. A second row claimed a **dedicated database
was Enterprise-only** when every organization gets one regardless of plan, contradicting two other
statements on the same page.

`apps/api/tests/unit/plan-tier-claims.test.ts` pins the values and asserts entitlements only ever
widen as the tier goes up. A failure there is not a bug — it means someone changed what a plan
includes, and the pricing page, the docs and any signed contracts need to agree.

## The second rule: nothing animates that nobody is looking at

Added 2026-09-21, after the landing page was measured burning a third of a CPU while idle. The
numbers, from CDP on a production build at 1440x900:

| | before | after |
|---|---|---|
| WebGL draw calls, idle | 598/s | **0/s** |
| Layouts, idle | 120/s | **0/s** |
| Style recalcs, idle | 120/s | 120/s (one per frame, no layout) |

Three things caused it, and each is a trap worth naming:

1. **A `position: fixed` WebGL scene.** Every scene in `components/marketing/` pauses when it
   scrolls out of view - but a fixed one never scrolls out of view, so that safeguard could never
   fire. It rendered at the display's refresh rate for the entire visit, at ten per cent opacity,
   behind the text. It was removed; `MarketingBackdrop.tsx` remains, unused, carrying the note.
2. **Transforms animated on SVG nodes.** `ProductLoop`'s five nodes used to breathe by scaling.
   Blink cannot composite a transform on an SVG node - it lays the subtree out again every frame -
   so one small drawing cost 119 layouts a second, forever. They animate `opacity` now, which was
   measured at zero layouts. `stroke-dashoffset` was measured and is *not* the expensive part.
3. **No rest state.** A scene that has stopped changing must stop drawing. Both remaining scenes
   return early once their easing has converged, and wake on pointer movement.

The policy now lives in `apps/web/src/lib/render-loop.ts` and every canvas in the app goes through
it: paused off screen, paused in a background tab, a frame budget (24-30fps, not the display's
120), and a rest state. Before adding a scene, read that file. Verify with a draw-call counter -
patch `WebGLRenderingContext.prototype.drawArrays` in an init script and count; an idle page must
report zero.

The no-GPU path matters as much: `lib/webgl.ts` detects a software rasteriser and every scene
declines to start, so the page falls back to plain images. Verified with
`chromium --disable-gpu --use-gl=swiftshader`: zero canvases, 2.5% CPU, 6.9MB heap.

## The one rule: every claim maps to shipped code

This is not a style preference. These pages have overpromised before — the Enterprise tier once
advertised "SCIM provisioning" and "per-department AI limits" that were never built. A landing page
that overpromises loses a trial; a pitch deck that overpromises loses a deal at diligence.

When editing any of these files, or `PricingDialog.tsx`:

- **Check the claim against the code**, not against what sounds right for a SaaS page.
- **Label intent as intent.** `PitchDeck.tsx`'s "What's next" slide carries an explicit status badge
  on every item precisely so nobody reads a roadmap entry as a feature.
- **Claim no traction.** There are no customer counts, revenue figures or logos on these pages,
  because there are none to cite. Inventing social proof is the fastest way to lose a deal you were
  otherwise winning.

`PricingDialog.tsx` is the highest-risk file here: a comparison table makes ~25 discrete promises at
once, and a single wrong row is a support ticket at best and a refund at worst.

### The V8 claims, and what each one is careful about

The agentic features are the easiest thing in this product to overpromise, because the industry's
vocabulary for them ("autonomous", "self-driving", "AI employee") describes something nobody has
shipped. Four entries were added to `Landing.tsx`, and the wording of each is load-bearing:

- **Goals** — "progress reports itself" is true of the six wired sources and nothing else, so the
  entry names them. It also states the failure mode out loud ("not measurable yet" rather than 0%),
  because that honesty is the differentiator against a tool that shows a confident zero.
- **AI teammates** — the three fences (no seat, no login, no mailbox) are in the copy because they are
  what makes "teammate" a safe word. A reader who assumes an AI teammate consumes a licence, or can be
  phished, has been misled by the noun.
- **Workflows** — "can never do more than its most restricted step" and the taint clamp are stated as
  limits, not as features. They are the reason to trust the thing, and a page that led with capability
  and hid the constraint would sell the wrong product.
- **The ledger** — "measured … and where they do not, it says so" rather than a savings claim. Every
  competitor in this space quotes hours saved; this one can only quote them where its own approved
  timesheets support the comparison, and says which.

None of the four claims a benchmark, a percentage saved, or an outcome. Where a number would be
persuasive is exactly where this product cannot produce one honestly.

### The V10 claims

Three entries were added for the weekly practice update, the home page's date filter and the shared
document house style, plus tour tabs for the practice update, Requirements Studio and change
management. What each is careful about:

- **The weekly practice update** — the copy says the status colour "is arithmetic, never a model's
  opinion", because that is the only reason a red survives the meeting where somebody asks why. It
  also states that with AI off every section still renders from the counted figures, so nobody
  reads the feature as depending on a model being configured. It carries a tier badge derived from
  `PLAN_TIER_LIMITS.practiceUpdateEnabled` like every other gated entry — the gate is about what
  one document *aggregates* (every project, everyone's hours, every open finding, mailed to people
  with no account), not about what it costs to run.
- **The date filter** — "filtered server-side rather than in the browser" is in the copy because it
  is the part that makes the feature correct: the entry list truncates, so a client-side range
  under-reports anything older than the newest page. It also names the comparison window, since
  "vs yesterday" over a fortnight reads as a collapse every time.
- **Documents** — the claim is about one *house style* across four exports, and it lists what that
  concretely means (repeating table headers, measured row heights, markdown rendering as headings
  and tables rather than printing its own syntax). No claim is made about a document type that does
  not go through `pdf-kit.ts`.

---

## Screenshots are generated, never pasted

`apps/web/public/product/*.png` are produced by `tests/e2e/screenshots.spec.ts` from the running
application. To refresh them:

```bash
CAPTURE_SCREENSHOTS=1 npx playwright test screenshots --project=desktop
```

The spec is skipped in normal runs — it writes files into `public/` and adds ~30s, neither of which
belongs in CI. Two properties make it worth having:

1. **Images can't silently rot.** A hand-taken PNG of a screen that has since been redesigned keeps
   selling a product that no longer exists, and nobody notices until a prospect does.
2. **It doubles as a smoke test.** The capture fails on any uncaught page error or unexpected failed
   request across every major screen it walks. It excludes exactly one path, `/platform-admin/auth/`: the
   platform-admin session probe that `App.tsx` fires on every page and which always `401`s for a
   tenant user. (`marketing.spec.ts` excludes two — that page is unauthenticated, so the *tenant*
   session probe legitimately `401`s there as well.)

Each capture also emits **WebP variants at 480/800/1280px**, which `ScreenshotFrame` serves through
a `<picture>` with the PNG as fallback. Before that, a 390px phone downloaded and decoded the full
1920px capture to paint it ~350px wide: 896KB of PNG versus 56KB at the 480px tier. Screenshots are
exactly the content class where WebP wins big.

Two capture options exist for screens a plain `goto` cannot photograph usefully. `tab` clicks into
a settings tab first. `press` clicks a button and waits for it to leave its busy state — needed for
the weekly practice update, which holds no saved draft, so an unpressed capture was an empty form
with two date inputs. `press` only works on a button that relabels while it works (the app's
convention for every long-running action), and it waits for the label to change *and then change
back*: asserting "enabled" straight after the click passes on the frame before React re-renders,
which is how the first capture came out mid-generation with the spinner still in shot.

**The anonymise map covers form values as well as text nodes.** `tests/e2e/.screenshot-anonymise.json`
is gitignored — committing a list of real names to anonymise would publish the thing it exists to
hide — and maps text that must never appear in a public image to fictional replacements. It applies
to a `TreeWalker` over text nodes *and* to every `input`/`textarea` `value` and `placeholder`. The
second half is not theoretical: a `TreeWalker` sees only a textarea's **default** text, because
React sets the live one as a property, so the first capture of the practice update anonymised a
real company name in a table and published it verbatim in the AI-drafted paragraph directly below
it.

If you rename or add an image, update `PRODUCT_IMAGES` in `tests/e2e/marketing.spec.ts`, which
fetches each path — PNG *and* every variant — and asserts a 200. A broken `src` renders an empty
box with no console error, and a missing `.webp` is completely invisible because `<picture>`
silently falls back to the PNG, so the responsive path could rot with every page still looking
correct and only the bytes getting worse.

---

## Layout constraints worth knowing

**`Login.tsx` panel order is deliberate.** The form is *first* in the DOM and moved into the second
column with `lg:order-2`; the brand panel renders visually on the left. A keyboard or screen-reader
user therefore reaches the email field before any decoration, with no skip-link needed.

**`AuthBrandPanel.tsx` uses a 2D canvas, not three.js.** three.js is ~600KB for what is
decoratively a drifting constellation, on a page whose entire job is to accept two fields quickly.
The effect honours `prefers-reduced-motion`, tears down its `requestAnimationFrame` on unmount, and
is `aria-hidden`.

**`AuroraBackdrop.tsx` uses `ogl`, for the same reason and the same budget.** (It now backs the pitch
deck only; the landing hero is the dark `HeroSection` with the globe.) three.js was asked
for by name for the landing hero and was not used: the whole fragment shader is under 2KB, `ogl` is
already a dependency (`strands.tsx`), and the visual — domain-warped noise that folds rather than
slides, leaning toward the pointer — is what the request actually described. It reads `--primary`
and `--info` at mount and again on a theme flip, so it follows dark mode and any future re-brand
without a hex in the file; it stops rendering when scrolled out of view; it calls
`WEBGL_lose_context` on unmount, because browsers cap live contexts and `/` is a route a visitor
re-enters; and under reduced motion it does not mount at all. Every failure path — no WebGL, a
blocked context, a headless browser — leaves the hero exactly as readable as it was.

**A backdrop layer's section needs `isolate`, and this cost two invisible orbs.** The hero's two
`blur-3xl` orbs sit in a `-z-10` layer and had never once been visible on a rendered page. A
negative `z-index` paints inside its nearest ancestor **stacking context**; the section was not
one, so the browser resolved it against `<html>` — and CSS paints negative-z descendants of the
root *before* the backgrounds of in-flow blocks, so `<div class="min-h-screen bg-background">`
covered the entire layer. `isolate` on the section scopes it. The first render after the fix also
retired the amber orb: `bg-accent/20` over a near-white page is khaki, which put a visible smudge
on the right of the hero. Both orbs now sit on the two stops below.

**It gates on `matchMedia`, not on the `hidden lg:block` class** — and that distinction is a bug
that shipped once. Tailwind's `hidden` is CSS; React mounts the component regardless, so the first
version ran the full loop at 60fps against a 0×0 canvas on every phone, painting nothing, while
three separate comments claimed it "costs a phone nothing". Both media queries are *watched* rather
than sampled at mount, because a laptop meeting an external monitor crosses the breakpoint without
remounting. Layout is cached from the resize handler instead of measured per frame, nodes are
rescaled rather than reseeded on resize, and `devicePixelRatio` is read inside `resize` so browser
zoom doesn't leave the canvas blurry.

**Gradient text uses a two-stop ramp.** `from-primary to-info`, never through `accent`. A three-stop
ramp that includes the amber accent means a wrapped headline ends its second line in gold, which
reads as a warning state rather than emphasis.

**Anchor targets carry `scroll-mt-20`** so a `#features` link doesn't land with the heading hidden
under the sticky nav.

**The trust strip and the stat band carry product facts, not traction.** Both devices normally hold
the thing the rule above forbids — customer logos on one, seat and uptime figures on the other.
`FeatureMarquee.tsx` carries this page's own capability titles instead, and `StatBand.tsx` (inside
`ProofStrip`) carries figures that are *derived*
from the arrays the page already renders (`FEATURES.length`, `CONNECTOR_COUNT`) plus two
architecture facts. A capability added to `FEATURES` moves the number on its own, which is the same
reasoning the Features heading already uses for its own count.

**`spotlight.ts` has exactly one copy on purpose.** The pointer-following highlight is a handler on
the *grid* — one listener per section rather than one per card, and it survives the landing page's
filter re-keying its children. It writes `--spot-x` / `--spot-y`, which `.spotlight-card::before`
in `index.css` reads; a second copy that drifted one variable name would fail silently, with the
highlight simply ceasing to move.

---

## Tests

`tests/e2e/marketing.spec.ts` runs unauthenticated — no `storageState` — because that's the visitor
these pages are for, and it also proves they don't quietly depend on a session. It covers:

- the landing hero renders and its image actually decoded (`naturalWidth > 0`, which catches a 404
  that visibility checks would miss),
- every product image is served,
- the tour swaps screenshots,
- the pricing modal opens from "Compare all features", renders the full table, and closes by both the footer button and `Escape`,
- the pitch deck renders through to its closing slide,
- cross-links between `/`, `/pitch` and `/login` (the landing page reaches `/pitch` through the footer's "Why we built it"),
- the brand panel appears at desktop width and disappears at phone width,
- no element overflows the viewport at 390px.

That last one is measured **per element**, and the obvious alternative is a trap worth naming:
`documentElement.scrollWidth - clientWidth` **cannot fail in this app**. `index.css` sets
`overflow-x: clip` on `html` and `body`, so the document has no horizontal scroll area and the
delta is always zero however far a child overflows — a section that blew past 390px would be
silently clipped and unreachable while the check stayed green. The per-element version walks
ancestors and skips anything already clipped by an `overflow` container, so the hero's decorative
blur orbs (deliberately at `-left-32` inside an `overflow-hidden` section) don't register as false
positives.

See also: [ARCHITECTURE.md](ARCHITECTURE.md) for the router, [ROADMAP.md](ROADMAP.md) for what is
built versus intended.

## Landing additions (AI ladder, admin Ask AI, delivery scene, HR jobs)

- `#ai`: `LadderStrip` (Observe, Propose, a named person approves, Apply; rungs light in turn with `landing-ladder-lit`, opacity only) with three code-backed facts, then `AdminAskCard` (tools and gates from `ai-chat-admin-tools.ts`; the rotating question is labelled Example). Each claim's code reference is in the comment above its data.
- `#day`, step `ci`: extended with CI failure triage, scanner-finding triage, ticket and PR summary (GitHub only). No CI vendor is named (the webhook `provider` is free text). No plan pill: there is no `PLAN_TIER_LIMITS` gate for it.
- `#modules`, People tile: `HR_JOBS` in `ModulesSection.tsx`; pills come from `pillFor`.

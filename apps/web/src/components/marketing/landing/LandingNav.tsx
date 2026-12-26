/**
 * WHAT: the landing page's sticky header - brand, the section links, the two route links, Sign in,
 * the phone menu, and the thin reading-progress line along its bottom edge.
 *
 * SECTION LINKS vs ROUTES. `NAV_SECTIONS` holds only hash anchors; `useSectionSpy` looks for a DOM
 * element with each id and highlights the link whose section is under the reader. Standalone routes
 * (`/pitch`, `/contact`) are kept OUT of that list on purpose - an entry with no section on the page
 * would never light up, and the desktop bar would grow a link that goes nowhere. The phone menu
 * (`MOBILE_NAV`) lists both, and `to` is what tells them apart.
 *
 * EVERY LINK HAS A SECTION. The page is complete: each id below exists in Landing.tsx (`why`, `core`,
 * `modules`, `tour`, `connect`, `ai`, `security`, `features`, `pricing`, `faq`). `#features` keeps its
 * old id so every old deep link still resolves. `day`, `diff` and `saas` have no item of their own; `saas`
 * lights Security (see NAV_ALIAS), the others light nothing, as before.
 *
 * The progress line is `transform: scaleX()` driven from `useScrollProgress` - compositor only.
 */
import { ArrowRight, Menu, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Button } from "../../ui/button";
import { useScrollProgress, useSectionSpy } from "../Reveal";

export const NAV_SECTIONS = [
  { id: "why", label: "Why" },
  { id: "core", label: "How it works" },
  { id: "modules", label: "Product" },
  { id: "tour", label: "Tour" },
  { id: "connect", label: "Connectors" },
  { id: "ai", label: "AI" },
  { id: "security", label: "Security" },
  { id: "features", label: "Features" },
  { id: "pricing", label: "Pricing" },
  { id: "faq", label: "FAQ" }
];

/** Sections with no nav item of their own, and the item that lights up while the reader is in them.
 *  `saas` (own address, own database) belongs with Security; the rest of the page maps one to one. */
const NAV_ALIAS: Record<string, string> = { saas: "security" };

/** Every id the spy watches, in DOCUMENT order (the spy's "topmost wins" rule depends on it). */
const SPY_IDS = ["why", "core", "modules", "tour", "connect", "saas", "ai", "security", "features", "pricing", "faq"];

const MOBILE_NAV: Array<{ id: string; label: string; to?: string }> = [
  ...NAV_SECTIONS,
  { id: "pitch", label: "Why we built it", to: "/pitch" },
  { id: "contact", label: "Talk to us", to: "/contact" }
];

export function LandingNav() {
  const [menuOpen, setMenuOpen] = useState(false);
  const spied = useSectionSpy(SPY_IDS);
  const activeSection = spied === undefined ? undefined : (NAV_ALIAS[spied] ?? spied);
  const progress = useScrollProgress();

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/80 backdrop-blur-xl">
      <nav aria-label="Primary" className="mx-auto max-w-7xl px-4 sm:px-5">
        <div className="flex items-center justify-between gap-3 py-3 sm:py-4">
          <Link to="/" className="focus-ring flex min-w-0 items-center gap-3 rounded-md font-bold">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground shadow-glow">T</span>
            <span className="truncate">TimeSphere</span>
          </Link>

          <div className="hidden items-center gap-0.5 xl:flex">
            {NAV_SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                aria-current={activeSection === section.id ? "true" : undefined}
                className={`focus-ring relative rounded-md px-2.5 py-2 text-sm font-semibold transition-colors ${
                  activeSection === section.id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {section.label}
              </a>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              to="/pitch"
              className="focus-ring hidden rounded-md px-3 py-2 text-sm font-semibold text-muted-foreground hover:text-foreground 2xl:inline"
            >
              Why we built it
            </Link>
            <Link
              to="/contact"
              className="focus-ring hidden rounded-md px-3 py-2 text-sm font-semibold text-muted-foreground hover:text-foreground 2xl:inline"
            >
              Talk to us
            </Link>
            <Button asChild size="sm" className="sm:h-10 sm:px-4 sm:text-sm">
              <Link to="/login">
                Sign in <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              aria-label={menuOpen ? "Close the menu" : "Open the menu"}
              className="focus-ring grid h-9 w-9 place-items-center rounded-md border border-border text-muted-foreground hover:text-foreground xl:hidden"
            >
              {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Collapsed with a 0fr to 1fr grid row rather than max-height: the panel animates to its
            real height, so adding a link later can't leave the last one clipped. */}
        <div
          id="mobile-nav"
          inert={!menuOpen}
          aria-hidden={!menuOpen}
          className={`grid overflow-hidden transition-[grid-template-rows] duration-300 ease-out xl:hidden ${
            menuOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          }`}
        >
          <ul className="min-h-0 pb-2">
            {MOBILE_NAV.map((section) => (
              <li key={section.id}>
                {section.to ? (
                  <Link
                    to={section.to}
                    onClick={() => setMenuOpen(false)}
                    className="focus-ring block rounded-md px-3 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {section.label}
                  </Link>
                ) : (
                  <a
                    href={`#${section.id}`}
                    onClick={() => setMenuOpen(false)}
                    className="focus-ring block rounded-md px-3 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {section.label}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      </nav>
      {/* Reading progress, driven off scrollTop (`animation-timeline` is not safe to rely on yet). */}
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-transparent">
        <div className="h-full origin-left bg-primary" style={{ transform: `scaleX(${progress})` }} />
      </div>
    </header>
  );
}

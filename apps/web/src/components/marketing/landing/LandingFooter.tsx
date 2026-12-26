/**
 * WHAT: the landing page's footer - brand, the page links, the route links, the version, and the
 * illustration credit. Restyle only: every link the previous footer had is still here (Tour, Features,
 * Pricing, FAQ, Why we built it, Talk to us, Sign in, and the Storyset credit).
 *
 * The version is the build's `__APP_VERSION__` ("8.1.0"); a dev build (`0.0.0-dev`) shows nothing rather
 * than a made-up number.
 */
import { Link } from "react-router";

function versionLabel(): string | null {
  const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
  return /^\d+\.\d+\.\d+$/.test(version) && !version.startsWith("0.0.") ? `v${version}` : null;
}

const link = "focus-ring rounded hover:text-foreground";

export function LandingFooter() {
  const version = versionLabel();
  return (
    <footer className="relative z-10 border-t border-border bg-background">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-8 text-sm text-muted-foreground sm:px-5 lg:flex-row">
        <div className="flex items-center gap-2 font-bold text-foreground">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-primary text-xs text-primary-foreground">T</span>
          TimeSphere
        </div>
        <nav aria-label="Footer" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <a href="#tour" className={link}>Tour</a>
          <a href="#features" className={link}>Features</a>
          <a href="#pricing" className={link}>Pricing</a>
          <a href="#faq" className={link}>FAQ</a>
          <Link to="/pitch" className={link}>Why we built it</Link>
          <Link to="/contact" className={link}>Talk to us</Link>
          <Link to="/login" className={link}>Sign in</Link>
        </nav>
        <p className="text-center text-xs">
          Timesheets · Attendance · People · Tickets · AI
          {version && <span className="ml-2 font-mono">{version}</span>}
          <br className="sm:hidden" />
          <span className="sm:ml-2">
            Illustrations by{" "}
            <a href="https://storyset.com" target="_blank" rel="noreferrer" className="focus-ring rounded underline hover:text-foreground">
              Storyset
            </a>
            .
          </span>
        </p>
      </div>
    </footer>
  );
}

/**
 * A person, as a card: photo (initials when there is none), name, job title, department, and
 * their GitHub handle when they have one (a public handle, shown to the whole workspace). Used by the Celebrations page and strip, and at the side of the
 * User Management edit dialog, so a person looks the same wherever they are opened.
 *
 * THE LOOK (after React Bits' profile and spotlight cards, written for this repo rather than
 * copied): a neutral frame around an inner tile, depth from layered shadow, and ONE accent colour
 * per card that everything coloured follows — the avatar ring, the badge icon, a faint wash at the
 * top of the tile, the spotlight under the pointer and the glow it drags along the border. `accent`
 * picks it: rose for birthdays, the brand colour for anniversaries, gold for milestone
 * anniversaries, a quiet grey otherwise.
 *
 * HOVER REVEAL: anything inside with the class `profile-card-reveal` (a "Send wishes" button, say)
 * fades in on hover — only for a hovering pointer; touch, keyboard focus inside the card and reduced
 * motion always see it, so it is never hidden from anyone who cannot hover.
 *
 * THE MOTION is pointer-driven CSS variables, set in the pointermove handler — no animation loop
 * (so nothing for lib/render-loop.ts to own, and an idle card costs nothing). A mouse or pen tilts
 * the frame a few degrees toward it and moves a soft sheen; touch never tilts (it scrolls), and
 * under prefers-reduced-motion nothing moves at all. Hover and keyboard focus inside the card get
 * the same lift (CSS :hover / :focus-within).
 *
 * BORDER GLOW: on hover and keyboard focus the border lights up in the accent colour, brightest
 * under the pointer (the same --pc-px/--pc-py variables; tracked even when `tilt` is off). Pure
 * CSS on `.profile-card-glow`; under reduced motion it is a still accent border instead. Styles: `.profile-card*` in index.css.
 */
import { useRef, type PointerEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { usePrefersReducedMotion } from "../lib/use-motion";
import { cn } from "../lib/utils";
import { fileUrl } from "../services/api";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { GitHubMark } from "./ui/connector-marks";

export type ProfileCardAccent = "birthday" | "anniversary" | "milestone" | "neutral";

/** Initials from the words that hold a letter: "Priya Sharma (Demo)" → "PS", "Mira — K" → "MK". */
export function profileInitials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const letter = (w: string) => (w.match(/\p{L}/u)?.[0] ?? "").toUpperCase();
  if (words.length === 0) return "?";
  return (letter(words[0]) + (words.length > 1 ? letter(words[1]) : "")).slice(0, 2);
}

/** A login GitHub would accept (letters, digits, single hyphens, 39 at most), or null. */
export function githubHandle(login?: string | null): string | null {
  const value = String(login ?? "").trim().replace(/^@/, "");
  return /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(value) ? value : null;
}

/** Degrees at the edge of the card. Small on purpose: a card you read, not a toy. */
const MAX_TILT = { default: 7, compact: 3 } as const;

export interface ProfileCardProps {
  name: string;
  /** In-app path the person opens at. The name becomes the link, stretched over the whole tile
   *  (the footer keeps its own controls). Needs a router. */
  to?: string;
  avatarUrl?: string | null;
  designation?: string | null;
  department?: string | null;
  githubUsername?: string | null;
  accent?: ProfileCardAccent;
  /** "default": centred, for grids and dialogs. "compact": one row, for lists and the strip. */
  variant?: "default" | "compact";
  /** Small chips over the tile's top corners (default variant), e.g. a milestone and the date. */
  topLeft?: ReactNode;
  topRight?: ReactNode;
  /** Under the name: event badge, role, status… */
  badges?: ReactNode;
  /** Inside the tile, under the badges (a short note, details). */
  children?: ReactNode;
  /** The bar under the tile, inside the frame (actions, counts). */
  footer?: ReactNode;
  /** Tilt and sheen toward the pointer. Off: a still card. */
  tilt?: boolean;
  /** Rise on hover and keyboard focus. Off for a card that is not one of many (a dialog's). */
  lift?: boolean;
  className?: string;
  /** Rendered as an <article> labelled by the name unless the caller wraps it in one already. */
  as?: "article" | "div";
}

export function ProfileCard({
  name,
  to,
  avatarUrl,
  designation,
  department,
  githubUsername,
  accent = "neutral",
  variant = "default",
  topLeft,
  topRight,
  badges,
  children,
  footer,
  tilt = true,
  lift = true,
  className,
  as: Tag = "article"
}: Readonly<ProfileCardProps>) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const src = fileUrl(avatarUrl);
  const handle = githubHandle(githubUsername);
  const compact = variant === "compact";
  // Room above the avatar for the corner chips, when there are any.
  const chipsRoom = topLeft || topRight ? "pt-11" : "pt-6";
  const tileLayout = compact ? "flex items-center gap-3 p-3" : `flex flex-col items-center gap-1 px-4 pb-4 text-center ${chipsRoom}`;

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || reduced || e.pointerType === "touch") return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    // The border glow and sheen follow the pointer on every card; the tilt only where asked for.
    el.style.setProperty("--pc-px", `${(x * 100).toFixed(1)}%`);
    el.style.setProperty("--pc-py", `${(y * 100).toFixed(1)}%`);
    el.style.setProperty("--pc-on", "1");
    if (!tilt) return;
    const max = MAX_TILT[variant];
    el.style.setProperty("--pc-rx", `${((0.5 - y) * 2 * max).toFixed(2)}deg`);
    el.style.setProperty("--pc-ry", `${((x - 0.5) * 2 * max).toFixed(2)}deg`);
    el.dataset.tilting = "";
  };
  const onPointerLeave = () => {
    const el = ref.current;
    if (!el) return;
    for (const prop of ["--pc-rx", "--pc-ry", "--pc-px", "--pc-py", "--pc-on"]) el.style.removeProperty(prop);
    delete el.dataset.tilting;
  };

  const avatar = (
    <Avatar className={cn("profile-card-avatar shrink-0", compact ? "h-11 w-11" : "h-20 w-20")}>
      {src && <AvatarImage src={src} alt="" className="object-cover" />}
      <AvatarFallback className={cn("bg-muted font-semibold text-foreground", compact ? "text-sm" : "text-xl")}>{profileInitials(name)}</AvatarFallback>
    </Avatar>
  );
  const github = handle && (
    <a
      href={`https://github.com/${encodeURIComponent(handle)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="focus-ring inline-flex max-w-full items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline"
      aria-label={`${name} on GitHub: @${handle} (opens in a new tab)`}
    >
      <GitHubMark className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">@{handle}</span>
    </a>
  );

  return (
    <Tag className={cn("profile-card h-full min-w-0", className)} data-accent={accent} data-lift={lift ? "" : undefined} aria-label={Tag === "article" ? name : undefined}>
      <div ref={ref} className="profile-card-frame" onPointerMove={onPointerMove} onPointerLeave={onPointerLeave}>
        <span className="profile-card-glow" aria-hidden="true" />
        <div className={cn("profile-card-tile", tileLayout)}>
          <span className="profile-card-sheen" aria-hidden="true" />
          {!compact && topLeft && <div className="absolute left-2.5 top-2.5">{topLeft}</div>}
          {!compact && topRight && <div className="absolute right-2.5 top-2.5">{topRight}</div>}
          {avatar}
          <div className={cn("grid min-w-0 gap-0.5", compact ? "flex-1" : "mt-2 w-full justify-items-center")}>
            <h3 className={cn("w-full truncate font-semibold tracking-tight", compact ? "text-sm" : "text-base")} title={name}>
              {to ? (
                <Link to={to} className="focus-ring rounded-sm after:absolute after:inset-0 hover:underline">
                  {name}
                </Link>
              ) : (
                name
              )}
            </h3>
            {designation && (
              <p className={cn("w-full truncate text-muted-foreground", compact ? "text-xs" : "text-sm")} title={designation}>
                {designation}
              </p>
            )}
            {department && (
              <p className="w-full truncate text-xs text-muted-foreground/90" title={department}>
                {department}
              </p>
            )}
            {github}
            {badges && <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", compact ? "mt-1" : "mt-2 justify-center")}>{badges}</div>}
          </div>
          {compact && topRight && <div className="shrink-0 self-start">{topRight}</div>}
          {children && <div className={cn("relative min-w-0", compact ? "" : "mt-2 w-full")}>{children}</div>}
        </div>
        {footer && <div className="profile-card-footer flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-1">{footer}</div>}
      </div>
    </Tag>
  );
}

/** A neutral pill for the badges row; `icon` takes the card's accent colour. */
export function ProfileCardBadge({ icon, children, className }: Readonly<{ icon?: ReactNode; children: ReactNode; className?: string }>) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/60 px-2.5 py-0.5 text-xs font-medium text-foreground", className)}>
      {icon && <span className="profile-card-accent inline-flex shrink-0">{icon}</span>}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A chip over the tile's corner (date, milestone): card-coloured, readable in either theme. */
export function ProfileCardChip({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full border bg-background/80 px-2 py-0.5 text-[11px] font-medium text-muted-foreground backdrop-blur-sm", className)}>{children}</span>;
}

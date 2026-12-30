/** WHAT: small pieces used by every Buddy Chat screen: the picture of a person or a group, and a 44px icon button. */
import { Minus, Moon, type LucideIcon } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import type { BuddyChatSummary } from "@timesheet/shared";
import { initials } from "../../lib/buddy/format";
import { useGroupPicture } from "../../lib/buddy/group-pictures";
import { usePresence, usePresenceWords, type Presence } from "../../lib/buddy/status";
import { cn } from "../../lib/utils";
import { fileUrl } from "../../services/api";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";

/** Each state has a shape of its own, so that nothing hangs on the colour. */
const MARK: Record<Presence, { className: string; icon?: LucideIcon }> = {
  ONLINE: { className: "bg-success" },
  AWAY: { className: "bg-card shadow-[inset_0_0_0_3px_hsl(var(--warning))]" },
  LEAVE: { className: "bg-muted-foreground text-card", icon: Minus },
  SHIFT_ENDED: { className: "bg-muted-foreground text-card", icon: Moon }
};
function PresenceMark({ presence }: Readonly<{ presence: Presence }>) {
  const { className, icon: Icon } = MARK[presence];
  return (
    <span data-presence={presence} className={cn("absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full border-2 border-card", className)}>
      {Icon && <Icon className="h-2.5 w-2.5" strokeWidth={4} />}
    </span>
  );
}

/** Beside a name. Online and away are seen on the picture, so here they are only read aloud. */
export function PresenceWords({ id, brief = false, className }: Readonly<{ id: string | null | undefined; brief?: boolean; className?: string }>) {
  const presence = usePresence(id);
  const words = usePresenceWords(id);
  if (!presence) return null;
  if (presence === "ONLINE" || presence === "AWAY") return <span className="sr-only">{words}</span>;
  return <span className={className}>{brief && presence === "LEAVE" ? "On leave" : words}</span>;
}

/** `personId`: shows with a mark whether they are online, away, on leave or after their shift. */
type AvatarProps = Readonly<{ name: string; url?: string | null; group?: boolean; personId?: string | null; className?: string }>;
export function PersonAvatar({ name, url, group = false, personId, className }: AvatarProps) {
  const presence = usePresence(personId);
  // The picture of a group is an address of this page only (lib/buddy/group-pictures.ts).
  const src = url?.startsWith("blob:") ? url : fileUrl(url);
  return (
    <span className="relative inline-block shrink-0 leading-none" aria-hidden="true">
      <Avatar className={cn("h-[38px] w-[38px]", group && "rounded-xl", className)}>
        {src ? <AvatarImage src={src} alt="" /> : null}
        <AvatarFallback className={cn("bg-primary/10 text-(--buddy-ink)", group && "rounded-xl bg-info/15 text-foreground")}>{initials(name)}</AvatarFallback>
      </Avatar>
      {presence && <PresenceMark presence={presence} />}
    </span>
  );
}

/** Of a chat: the picture of the group, or of the other person. */
export function ChatAvatar({ chat, url, large = false, ...rest }: Readonly<{ chat: Pick<BuddyChatSummary, "id" | "kind" | "name" | "pictureId">; large?: boolean }> & Pick<AvatarProps, "url" | "personId" | "className">) {
  const picture = useGroupPicture(chat.id, chat.pictureId, large);
  return <PersonAvatar name={chat.name} url={chat.kind === "GROUP" ? picture : url} group={chat.kind === "GROUP"} {...rest} />;
}

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; solid?: boolean; badge?: number }>(
  ({ icon: Icon, label, solid, badge, className, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      aria-label={badge ? `${label}, ${badge} new` : label}
      title={label}
      className={cn(
        "focus-ring relative grid h-[44px] w-[44px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground disabled:opacity-50",
        solid && "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground hover:brightness-110",
        className
      )}
      {...props}
    >
      <Icon className="h-5 w-5" aria-hidden="true" />
      {badge ? (
        <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">
          {badge}
        </span>
      ) : null}
    </button>
  )
);
IconButton.displayName = "IconButton";

export const Dots = () => (
  <span aria-hidden="true" className="inline-flex gap-0.5">
    {[0, 150, 300].map((delay) => (
      <i key={delay} className="h-1.5 w-1.5 rounded-full bg-muted-foreground motion-safe:animate-bounce" style={{ animationDelay: `${delay}ms` }} />
    ))}
  </span>
);

/** One thing that waits: a box to choose it (when several can be decided at once), and the row that opens it. */
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "../../attendance/attendance-ui";
import { useSwipeApprove } from "../move/SwipeApprove";
import "./team.css";

export function PickRow({ name, avatarUrl, title, lines, end, onOpen, openLabel, pick, approve, busy = false }: Readonly<{
  name: string;
  avatarUrl?: string | null;
  title: ReactNode;
  lines: ReactNode[];
  end?: ReactNode;
  onOpen: () => void;
  openLabel: string;
  /** Absent when this kind can only be decided one at a time. */
  pick?: { label: string; on: boolean; disabled: boolean; toggle: () => void; describedBy?: string };
  /** Swiping the row right approves it; only where the Approve button is one tap. */
  approve?: () => void;
  busy?: boolean;
}>) {
  const { swipe, tag } = useSwipeApprove(approve, busy);
  return (
    <li className="tm-row" {...swipe}>
      {tag}
      {pick && (
        <label className="tm-pick">
          <input type="checkbox" className="sr-only" aria-label={pick.label} aria-describedby={pick.describedBy} checked={pick.on} disabled={pick.disabled} onChange={pick.toggle} />
          <span aria-hidden="true">{pick.on && <Check />}</span>
        </label>
      )}
      <button type="button" className="tm-open focus-ring" data-bare={pick ? undefined : ""} aria-label={openLabel} onClick={onOpen}>
        <PersonAvatar name={name} avatarUrl={avatarUrl} className="h-10 w-10" />
        <span className="min-w-0 flex-1">
          <span className="phone-item-title">{title}</span>
          {lines.filter(Boolean).map((line, i) => (
            <span key={i} className="phone-item-text">{line}</span>
          ))}
        </span>
        {end && <span className="tm-end">{end}</span>}
      </button>
    </li>
  );
}

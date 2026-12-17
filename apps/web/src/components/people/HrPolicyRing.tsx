import { cn } from "../../lib/utils";

/** A static progress ring for "done of total". Decorative: the caller prints the same counts as text. */
export function HrPolicyRing({ done, total, label, className }: Readonly<{ done: number; total: number; label: string; className?: string }>) {
  const share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  return (
    <span aria-hidden="true" className={cn("relative grid h-[4.5rem] w-[4.5rem] shrink-0 place-items-center", className)}>
      <svg viewBox="0 0 36 36" className="absolute inset-0 h-full w-full -rotate-90">
        <circle cx="18" cy="18" r="16" fill="none" strokeWidth="3" className="stroke-muted" />
        {share > 0 && <circle cx="18" cy="18" r="16" fill="none" strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={`${share * 100} 100`} className="stroke-primary" />}
      </svg>
      <span className="relative text-sm font-black tabular-nums">{label}</span>
    </span>
  );
}

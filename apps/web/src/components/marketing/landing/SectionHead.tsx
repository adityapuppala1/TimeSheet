/**
 * WHAT: the ONE heading block (eyebrow + h2 + lead) every landing section uses, so the scale cannot drift
 * between sections. `size="sub"` is the proportionally smaller form for in-section sub-headings
 * ("Three ways to run it"). Centre or left aligned.
 */
import type { ReactNode } from "react";

interface SectionHeadProps {
  eyebrow?: string;
  title: ReactNode;
  lead?: ReactNode;
  align?: "center" | "left";
  size?: "section" | "sub";
  as?: "h2" | "h3";
  id?: string;
  className?: string;
}

export function SectionHead({ eyebrow, title, lead, align = "center", size = "section", as: Tag = "h2", id, className = "" }: SectionHeadProps) {
  const sub = size === "sub";
  const wrap = align === "center" ? "mx-auto max-w-2xl text-center" : "max-w-xl";
  const h2 = sub
    ? "text-xl font-semibold leading-tight tracking-tight sm:text-2xl lg:text-3xl"
    : "text-[1.75rem] font-semibold leading-[1.1] tracking-tight sm:text-4xl lg:text-[2.625rem]";
  return (
    <div className={`${wrap} ${className}`}>
      {eyebrow && <p className="text-xs font-bold uppercase tracking-wider text-primary">{eyebrow}</p>}
      <Tag id={id} className={`${eyebrow ? "mt-3" : ""} ${h2}`}>
        {title}
      </Tag>
      {lead && <p className={`mt-4 text-base leading-7 text-muted-foreground ${sub ? "" : "sm:text-lg sm:leading-8"}`}>{lead}</p>}
    </div>
  );
}

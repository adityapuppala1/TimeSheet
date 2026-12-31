/** The head of a page in the phone design (PageHeader draws it there): no crumbs and no mark, and a long description opens on demand. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";

function Lead({ children }: Readonly<{ children: ReactNode }>) {
  const line = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const p = line.current;
    if (!p || open) return;
    const measure = () => setLong(p.scrollHeight > p.clientHeight + 1);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(p);
    return () => sizes.disconnect();
  }, [open, children]);
  return (
    <>
      <p ref={line} className="phone-page-lead" data-short={open ? undefined : ""}>{children}</p>
      {(long || open) && (
        <button type="button" className="focus-ring" aria-expanded={open} aria-label={open ? "Show less of the description" : "Show more of the description"} onClick={() => setOpen(!open)}>
          {open ? "Less" : "More"}
        </button>
      )}
    </>
  );
}

export function PageHead({ title, description, actions, className }: Readonly<{ title: string; description?: ReactNode; actions?: ReactNode; className?: string }>) {
  return (
    <div className={cn("phone-page-head", className)}>
      <h1>{title}</h1>
      {description && <Lead>{description}</Lead>}
      {actions && <div className="phone-page-acts">{actions}</div>}
    </div>
  );
}

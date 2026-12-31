/** A section that waits folded. What it holds is made when it is first opened and stays, so that nothing typed is lost. */
import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import "./ticket.css";

export function Fold({ title, count, open: atFirst = false, children }: Readonly<{ title: string; count?: number; open?: boolean; children: ReactNode }>) {
  const [open, setOpen] = useState(atFirst);
  const [made, setMade] = useState(atFirst);
  const id = useId();
  return (
    <section className="ptk-fold">
      <h3>
        <button
          type="button"
          className="focus-ring"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
            setMade(true);
          }}
        >
          <span className="min-w-0 flex-1">{title}</span>
          {count ? <span className="tabular-nums text-muted-foreground">{count}</span> : null}
          <ChevronDown aria-hidden="true" data-turn={open ? "" : undefined} />
        </button>
      </h3>
      <div id={id} className="ptk-fold-body" hidden={!open}>
        {made && children}
      </div>
    </section>
  );
}

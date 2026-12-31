/** Departments as a tree that opens one level at a time: where you are on top, the parts of it below. */
import type { HrDepartmentView } from "@timesheet/shared";
import { Building2, ChevronRight, Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { peopleCount } from "../../../lib/hr-organisation";
import { HrSheet } from "../../people/ui";
import { Button } from "../../ui/button";
import { PhoneItem, PhoneList } from "../kit";
import { levelOf, pathTo } from "./departments";
import "./people.css";

export function PhoneDeptTree({ departments, detail }: Readonly<{ departments: HrDepartmentView[]; detail: (d: HrDepartmentView) => ReactNode }>) {
  const [at, setAt] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const path = pathTo(departments, at);
  const bar = useRef<HTMLElement>(null);
  const was = useRef(at);
  // The row that was pressed is gone after a move: the focus goes to where you now are.
  useEffect(() => {
    if (was.current === at) return;
    was.current = at;
    bar.current?.querySelector<HTMLElement>('[aria-current="location"]')?.focus();
  }, [at]);
  const here = path.at(-1);
  const level = levelOf(departments, here?.id ?? null);
  const open = departments.find((d) => d.id === shown);
  const parts = (d: HrDepartmentView) => levelOf(departments, d.id).length;
  const press = (d: HrDepartmentView) => (parts(d) ? setAt(d.id) : setShown(d.id));
  return (
    <div className="grid min-w-0 gap-3">
      <nav ref={bar} aria-label="Where you are" className="ph-bar">
        <button type="button" className="focus-ring" aria-current={here ? undefined : "location"} onClick={() => setAt(null)}>All departments</button>
        {path.map((d) => (
          <button key={d.id} type="button" className="focus-ring" aria-current={d === here ? "location" : undefined} onClick={() => setAt(d.id)}>
            <ChevronRight className="size-4" aria-hidden="true" />
            {d.name}
          </button>
        ))}
      </nav>
      {here && (
        <Button variant="outline" className="min-h-[48px]" onClick={() => setShown(here.id)}>
          <Info className="mr-1.5 size-4" aria-hidden="true" />
          {`About ${here.name}, ${peopleCount(here.people)}`}
        </Button>
      )}
      <PhoneList label={here ? `Parts of ${here.name}` : "Departments"}>
        {level.map((d) => (
          <PhoneItem
            key={d.id}
            icon={Building2}
            title={d.archived ? `${d.name} (archived)` : d.name}
            text={[d.head ? `Led by ${d.head.name}` : "No head set", parts(d) ? `${parts(d)} within` : ""].filter(Boolean).join(", ")}
            end={<span className="tabular-nums">{d.people}<span className="sr-only">{d.people === 1 ? " person" : " people"}</span></span>}
            onClick={() => press(d)}
          />
        ))}
      </PhoneList>
      {open && (
        <HrSheet open onOpenChange={(o) => !o && setShown(null)} title={open.name}>
          <div className="grid min-w-0 gap-3">{detail(open)}</div>
        </HrSheet>
      )}
    </div>
  );
}

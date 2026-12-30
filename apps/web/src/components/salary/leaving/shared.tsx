/** Pieces the salary pages about leaving and the year share: who may open them, and where the focus goes. */
import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import type { HrSalaryMyAccess } from "@timesheet/shared";
import { readsRuns } from "../../../lib/hr-salary";
import { useSalaryAccess } from "../../../lib/use-hr-salary";
import { NoteBox } from "../../exit-work/exit-ui";
import { errorStatus } from "../../joining/use-hr-write";
import { PayNotFound } from "../../pay/pay-ui";
import { HrLoadError } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { SalaryGate } from "../SalaryGate";

/** Nothing to tell apart: not there, and not for this reader. */
export const isHidden = (error: unknown): boolean => [403, 404].includes(errorStatus(error) ?? 0);

function Reader({ children }: Readonly<{ children: (access: HrSalaryMyAccess) => ReactNode }>) {
  const access = useSalaryAccess();
  if (access.data && !readsRuns(access.data)) return <PayNotFound />;
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  if (!access.data) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading" />;
  return children(access.data);
}
/** For a page only who prepares, approves or views may open. */
export const SalaryReader = ({ children }: Readonly<{ children: (access: HrSalaryMyAccess) => ReactNode }>) => <SalaryGate><Reader>{children}</Reader></SalaryGate>;

export const BackLink = ({ to, label }: Readonly<{ to: string; label: string }>) => (
  <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
    <Link to={to}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{label}</Link>
  </Button>
);

/** A refused action: the server's words, announced, and the focus goes to them because the button that was pressed may be gone or off. */
export function Refusal({ text }: Readonly<{ text: string | null }>) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!text) return;
    // After a dialog that was open has given the focus back.
    const later = window.setTimeout(() => box.current?.focus(), 60);
    return () => window.clearTimeout(later);
  }, [text]);
  if (!text) return null;
  return (
    <div ref={box} tabIndex={-1} className="focus-ring min-w-0 rounded-lg">
      <NoteBox tone="warn" role="alert">{text}</NoteBox>
    </div>
  );
}

/** Where the focus goes after an action that went through. */
export function useFocusTarget<T extends HTMLElement = HTMLElement>() {
  const ref = useRef<T>(null);
  return { ref, focus: () => { window.setTimeout(() => ref.current?.focus(), 60); } };
}

/** What people decided: the answer under its name, and what was written under that. Long words never squeeze each other. */
export function Decided({ label, rows }: Readonly<{ label: string; rows: ReadonlyArray<{ name: string; value: string; note?: string }> }>) {
  return (
    <dl aria-label={label} className="grid min-w-0 divide-y divide-border text-sm">
      {rows.map((r, i) => (
        <div key={`${r.name}-${i}`} className="min-w-0 break-words py-2">
          <dt className="text-xs text-muted-foreground">{r.name}</dt>
          <dd className="font-medium">{r.value}</dd>
          {r.note && <dd className="text-xs text-muted-foreground">{r.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

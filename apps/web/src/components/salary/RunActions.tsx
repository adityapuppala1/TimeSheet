/** What a line of a run offers to do about it: begin the settlement of somebody who leaves, or go to the set-up that a refusal names. */
import { Link, useNavigate } from "react-router";
import { permissions } from "@timesheet/shared";
import { hrSalaryLeavingApi } from "../../services/hr-salary-leaving-api";
import { useAuthStore } from "../../store/auth";
import { useHrWrite } from "../joining/use-hr-write";
import { Button } from "../ui/button";
import { Refusal } from "./leaving/shared";
import { settlementPath } from "./leaving/words";

/** The refusals that are put right with an entry of the set-up. */
const BY_SET_UP: ReadonlySet<string> = new Set(["EARLIER_MONTHS_DIFFER", "EARLIER_BY_HAND", "EARLIER_TWICE"]);

export function SetUpLink({ code, name }: Readonly<{ code: string; name: string }>) {
  if (!BY_SET_UP.has(code)) return null;
  return (
    <Link className="focus-ring flex min-h-[44px] w-fit items-center rounded text-sm font-medium underline" to="/app/people/salary/setup" aria-label={`Open Salary set-up for ${name}`}>
      Open Salary set-up
    </Link>
  );
}

/** Of an earlier employment no settlement can begin any more. Its exit is where the day of payment is entered. */
export function ExitLink({ name, exitId }: Readonly<{ name: string; exitId: string | null | undefined }>) {
  const sees = useAuthStore((s) => s.user?.permissions?.includes(permissions.HR_VIEW) === true);
  if (!exitId || !sees) return null;
  return (
    <Button asChild variant="outline" className="min-h-[44px]">
      <Link to={`/app/people/exits/${encodeURIComponent(exitId)}`} aria-label={`Open the exit of ${name}`}>Open the exit</Link>
    </Button>
  );
}

/** The settlement of that exit, begun now if there is none. */
async function settlementOf(exitId: string): Promise<string> {
  const { items } = await hrSalaryLeavingApi.settlements();
  const there = items.find((row) => row.exitId === exitId && row.state !== "DISCARDED");
  return there ? there.id : (await hrSalaryLeavingApi.startSettlement(exitId)).run.id;
}

function Begin({ name, exitId }: Readonly<{ name: string; exitId: string }>) {
  const navigate = useNavigate();
  const write = useHrWrite<string>("The settlement could not be started.");
  return (
    <>
      <Button variant="outline" className="min-h-[44px]" aria-label={`Begin the settlement for ${name}`} aria-disabled={write.pending || undefined} onClick={() => write.run(() => settlementOf(exitId), (id) => navigate(settlementPath(id)))}>Begin the settlement</Button>
      {write.problem && <div className="order-last min-w-0 basis-full"><Refusal text={write.problem} /></div>}
    </>
  );
}

/** `exitId` null: there is no accepted exit, so there is nothing to begin from yet. Undefined: the run doesn't say. */
export function BeginSettlement({ name, exitId }: Readonly<{ name: string; exitId: string | null | undefined }>) {
  const records = useAuthStore((s) => s.user?.permissions?.includes(permissions.HR_MANAGE) === true);
  if (exitId) return <Begin name={name} exitId={exitId} />;
  if (exitId === undefined) {
    return (
      <Button asChild variant="outline" className="min-h-[44px]">
        <Link to="/app/people/salary?tab=settlements" aria-label={`Begin the settlement for ${name}`}>Begin the settlement</Link>
      </Button>
    );
  }
  if (!records) return <p className="order-last min-w-0 basis-full break-words text-sm">There is no accepted exit. Ask somebody in HR to record it first.</p>;
  return (
    <Button asChild variant="outline" className="min-h-[44px]">
      <Link to="/app/people/exits" aria-label={`Record the exit of ${name}`}>Record the exit</Link>
    </Button>
  );
}

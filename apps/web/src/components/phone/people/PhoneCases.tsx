/** HR's requests on a phone: search on the dark head, the queues as chips, each case a row with its face and its time. */
import { HR_CASE_PRIORITY_LABELS, HR_CASE_STATUS_LABELS_DESK, hrCaseListStates, type HrCaseListState, type HrCaseNumbers, type HrCaseRow } from "@timesheet/shared";
import { Search } from "lucide-react";
import { replyByLine } from "../../../lib/hr-support";
import { PersonAvatar } from "../../attendance/attendance-ui";
import { HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { Input } from "../../ui/input";
import { Chips, Figures, PhoneHero, PhoneItem, PhoneList, Pill } from "../kit";
import "./people.css";

export function PhoneCasesTop({ numbers, search, onSearch, state, onState, labels, categoryId, onCategory, categories }: Readonly<{
  numbers: HrCaseNumbers | undefined;
  search: string;
  onSearch: (v: string) => void;
  state: HrCaseListState;
  onState: (v: HrCaseListState) => void;
  labels: Record<HrCaseListState, string>;
  categoryId: string;
  onCategory: (v: string) => void;
  categories: ReadonlyArray<{ id: string; name: string }>;
}>) {
  return (
    <>
      <PhoneHero title="HR requests" text={numbers ? `${numbers.open} open, ${numbers.overdue} overdue` : undefined}>
        <div className="ph-search">
          <Search aria-hidden="true" />
          <Input type="search" aria-label="Search cases" placeholder="Search by code or subject" value={search} onChange={(e) => onSearch(e.target.value)} />
        </div>
      </PhoneHero>
      <Chips label="Show" value={state} onChange={onState} options={hrCaseListStates.map((s) => ({ value: s, label: labels[s] }))} />
      <select aria-label="Category" className={HR_SELECT_CLASS} value={categoryId} onChange={(e) => onCategory(e.target.value)}>
        <option value="">All categories</option>
        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </>
  );
}

function marks(row: HrCaseRow) {
  return (
    <span className="ph-marks">
      {row.unread && <Pill tone="info">New</Pill>}
      {row.priority === "HIGH" && <Pill tone="warn">{HR_CASE_PRIORITY_LABELS.HIGH}</Pill>}
      {row.overdue && <Pill tone="bad">Overdue</Pill>}
      <Pill>{HR_CASE_STATUS_LABELS_DESK[row.status]}</Pill>
    </span>
  );
}

function line(row: HrCaseRow): string {
  const who = [row.person?.name ?? "Unknown person", row.category.name, row.code].join(", ");
  const owner = row.assignee ? `With ${row.assignee.name}` : "Unassigned";
  const due = row.dueAt && !row.overdue ? `. Reply by ${replyByLine(row)}` : "";
  return `${who}. ${owner}${due}`;
}

export function PhoneCaseRows({ rows }: Readonly<{ rows: HrCaseRow[] }>) {
  return (
    <PhoneList label="Cases">
      {rows.map((row) => (
        <PhoneItem
          key={row.id}
          to={`/app/people/cases/${encodeURIComponent(row.id)}`}
          mark={<PersonAvatar name={row.person?.name ?? "?"} avatarUrl={row.person?.avatarUrl} className="ph-face" />}
          title={row.subject}
          text={<>{line(row)}{marks(row)}</>}
        />
      ))}
    </PhoneList>
  );
}

export function PhoneCaseFigures({ numbers: n }: Readonly<{ numbers: HrCaseNumbers }>) {
  return (
    <Figures
      of={[
        { value: n.unassigned, label: "Unassigned" },
        { value: n.waiting, label: "Waiting for the employee" },
        { value: n.targetMetPercent === null ? "-" : `${n.targetMetPercent}%`, label: `In target, ${n.resolved} resolved in 30 days` },
        { value: n.satisfaction.average === null ? "-" : `${n.satisfaction.average} of 5`, label: `Satisfaction, ${n.satisfaction.answers} answers` }
      ]}
    />
  );
}

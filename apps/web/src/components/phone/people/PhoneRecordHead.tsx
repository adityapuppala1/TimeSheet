/** The head of a person's record on a phone: face, name (the page's heading), job and where they belong. */
import type { HrProfileView } from "@timesheet/shared";
import type { ReactNode } from "react";
import { PersonAvatar } from "../../attendance/attendance-ui";
import { HrIdentityStrip } from "../../people/HrIdentityStrip";
import "./people.css";

export function PhoneRecordHead({ view, actions }: Readonly<{ view: HrProfileView; actions: ReactNode }>) {
  return (
    <>
      <header className="ph-head">
        <PersonAvatar name={view.name} className="ph-big-face" />
        <div>
          <h1>{view.name}</h1>
          <p>{[view.workEmail, view.employeeCode].filter(Boolean).join(", ")}</p>
        </div>
      </header>
      <HrIdentityStrip designation={view.designation} department={view.department} joinDate={view.joinDate} accountType={view.accountType} />
      <div className="flex min-w-0 flex-wrap gap-2">{actions}</div>
    </>
  );
}

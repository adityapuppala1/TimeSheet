/** The privacy notice first, then the policies. A file is opened before it can be accepted. */
import { useState } from "react";
import type { HrPublicJoiningPolicy } from "@timesheet/shared";
import { saveBlob } from "../../../lib/download";
import { dayAndMonth } from "../../../lib/hr-joining";
import { runInBackground } from "../../../lib/run-in-background";
import { joiningLinkApi } from "../../../services/joining-link-api";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Label } from "../../ui/label";
import { errorCode, useHrWrite } from "../use-hr-write";
import type { PortalProps } from "./portal-props";

export function PoliciesStep(props: Readonly<PortalProps>) {
  return (
    <ul className="grid min-w-0 gap-3">
      {props.data.policies.map((policy) => (
        <li key={policy.versionId} className="min-w-0 rounded-lg border border-border p-3">
          <Policy {...props} policy={policy} />
        </li>
      ))}
    </ul>
  );
}

function Policy({ token, set, reload, policy }: Readonly<PortalProps & { policy: HrPublicJoiningPolicy }>) {
  const [read, setRead] = useState(false);
  const open = useHrWrite("The file could not be opened. Try again.");
  const accept = useHrWrite();
  const unopened = policy.file !== null && !policy.opened;
  const boxId = `read-${policy.versionId}`;
  const openFile = () =>
    open.run(async () => {
      saveBlob(await joiningLinkApi.policyFile(token, policy.versionId), policy.file?.mime === "application/pdf" ? `${policy.title}.pdf` : policy.title);
      await reload();
    });
  const confirm = () =>
    accept.run(async () => {
      try {
        set(await joiningLinkApi.accept(token, policy.versionId));
      } catch (error) {
        // A newer version was published: show it.
        if (errorCode(error) === "HR_JOINING_POLICY_CHANGED") runInBackground(reload());
        throw error;
      }
    });
  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="break-words text-sm font-semibold">{policy.title}</h3>
      {policy.body && <p className="max-h-64 overflow-y-auto whitespace-pre-line break-words text-sm">{policy.body}</p>}
      {policy.file && (
        <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={open.pending} aria-label={`Open ${policy.title}`} onClick={openFile}>
          {open.pending ? "Opening..." : "Open the file"}
        </Button>
      )}
      {open.problem && <p role="alert" className="text-sm text-destructive">{open.problem}</p>}
      {policy.acceptedAt ? (
        <p className="text-sm text-success">{`Accepted on ${dayAndMonth(policy.acceptedAt)}`}</p>
      ) : (
        <>
          <div className="flex min-h-[44px] items-center gap-3">
            <Checkbox id={boxId} checked={read} disabled={unopened} onCheckedChange={(v) => setRead(v === true)} />
            <Label htmlFor={boxId}>I have read this</Label>
          </div>
          {unopened && <p className="text-xs text-muted-foreground">Open the file first.</p>}
          {accept.problem && <p role="alert" className="text-sm text-destructive">{accept.problem}</p>}
          <Button className="min-h-[44px] justify-self-start" disabled={!read || accept.pending} aria-label={`Accept ${policy.title}`} onClick={confirm}>
            {accept.pending ? "Saving..." : "Accept"}
          </Button>
        </>
      )}
    </div>
  );
}

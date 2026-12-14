/**
 * The Policies tab of the HR profile. Mode "self" (My HR profile): the privacy notice card first, then the company
 * policies, each with "Read" or "Read and accept" (HrPolicyAcceptDialog). Mode "hr" (a person's page): the same rows,
 * read-only, from the person's policy statuses. Rows stack as cards on a phone and become a grid row from md.
 */
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { HR_PRIVACY_NOTICE_TITLE, type HrMyPolicyItem } from "@timesheet/shared";
import { HR_POLICY_EMPTY, policyErrorMessage, policyStatusLabel } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrMyPoliciesKey, hrPersonPoliciesKey, hrPoliciesApi } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { HrPolicyAcceptDialog } from "./HrPolicyAcceptDialog";

export interface HrPoliciesTabProps {
  userId: "me" | string;
  mode: "self" | "hr";
}

export function HrPoliciesTab({ userId, mode }: Readonly<HrPoliciesTabProps>) {
  const self = mode === "self";
  const mine = useQuery({ queryKey: hrMyPoliciesKey, queryFn: hrPoliciesApi.mine, retry: false, enabled: self });
  const person = useQuery({ queryKey: hrPersonPoliciesKey(userId), queryFn: () => hrPoliciesApi.person(userId), retry: false, enabled: !self });
  const list = self ? mine : person;
  const notice = self ? (mine.data?.privacyNotice ?? null) : null;
  const policies = self ? (mine.data?.policies ?? []) : (person.data ?? []);
  const [openId, setOpenId] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  const read = (id: string) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenId(id);
  };

  return (
    <div className="grid min-w-0 gap-4">
      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading policies">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{policyErrorMessage(list.error, "Could not load policies.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {notice && (
        <section aria-label="Privacy notice" className="grid min-w-0 gap-2">
          <h3 className="text-sm font-semibold">Privacy notice</h3>
          <ul className="grid min-w-0 gap-3">
            <PolicyRow item={notice} title={HR_PRIVACY_NOTICE_TITLE} onRead={self ? read : null} />
          </ul>
        </section>
      )}
      {list.data && (
        <section aria-label="Company policies" className="grid min-w-0 gap-2">
          {notice && <h3 className="text-sm font-semibold">Company policies</h3>}
          {policies.length === 0 && !notice && <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{HR_POLICY_EMPTY}</p>}
          {policies.length === 0 && notice && <p className="text-sm text-muted-foreground">{HR_POLICY_EMPTY}</p>}
          {policies.length > 0 && (
            <ul className="grid min-w-0 gap-3">
              {policies.map((item) => (
                <PolicyRow key={item.policyId} item={item} title={item.title} onRead={self ? read : null} />
              ))}
            </ul>
          )}
        </section>
      )}
      {self && <HrPolicyAcceptDialog policyId={openId} onClose={() => setOpenId(null)} onCloseFocus={restoreFocus} />}
    </div>
  );
}

function PolicyRow({ item, title, onRead }: Readonly<{ item: HrMyPolicyItem; title: string; onRead: ((id: string) => void) | null }>) {
  const pending = item.status === "PENDING";
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-words text-sm font-medium">{title}</span>
          <Badge variant="muted">{`Version ${item.version.number}`}</Badge>
          <Badge variant={pending ? "warning" : "success"}>{pending ? "To accept" : "Accepted"}</Badge>
        </div>
        {item.description && <p className="min-w-0 break-words text-xs text-muted-foreground">{item.description}</p>}
        <p className="min-w-0 break-words text-xs text-muted-foreground">{policyStatusLabel(item)}</p>
      </div>
      {onRead && (
        <div>
          <Button type="button" variant={pending ? "default" : "outline"} className="min-h-[44px] w-full md:w-auto" aria-label={`${pending ? "Read and accept" : "Read"} ${title}`} onClick={() => onRead(item.policyId)}>
            {pending ? "Read and accept" : "Read"}
          </Button>
        </div>
      )}
    </li>
  );
}

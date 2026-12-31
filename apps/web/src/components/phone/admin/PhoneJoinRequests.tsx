/** Who asked to join, above the people: let in or decline, and the past answers one tap away. */
import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { PENDING_JOIN_REQUESTS_KEY, decidedByLabel, formatDate } from "../../../pages/JoinRequestsPanel";
import { joinRequestApi, type JoinRequestRow } from "../../../services/api";
import { expiresInLabel } from "../../../utils/join-requests";
import { QueryError } from "../../QueryState";
import { Button } from "../../ui/button";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import { AdminSheet } from "./AdminSheet";
import { roleWord } from "./user-words";

function Waiting({ row, onApprove, onDecline }: Readonly<{ row: JoinRequestRow; onApprove: () => void; onDecline: () => void }>) {
  return (
    <li className="pa-req">
      <p className="phone-item-title">{row.name}</p>
      <p className="phone-item-text">{row.email}</p>
      {row.message && <p className="mt-1 whitespace-pre-wrap text-sm">{row.message}</p>}
      <p className="phone-item-text">{`Asked ${formatDate(row.createdAt)}, expires ${expiresInLabel(row.expiresAt)}`}</p>
      <div className="pa-acts mt-2">
        <Button variant="outline" aria-label={`Decline ${row.name}`} onClick={onDecline}>Decline</Button>
        <Button aria-label={`Approve ${row.name}`} onClick={onApprove}>Approve</Button>
      </div>
    </li>
  );
}

function outcome(row: JoinRequestRow) {
  const as = row.roleGranted ? ` as ${roleWord(row.roleGranted)}` : "";
  return roleWord(row.status) + as;
}

/** `asked`: the address bar says the person came for the requests. */
export function PhoneJoinRequests({ asked, onApprove, onDecline }: Readonly<{ asked: boolean; onApprove: (row: JoinRequestRow) => void; onDecline: (row: JoinRequestRow) => void }>) {
  const [history, setHistory] = useState(false);
  const pending = useQuery({ queryKey: PENDING_JOIN_REQUESTS_KEY, queryFn: () => joinRequestApi.list("pending"), refetchInterval: 60_000 });
  const decided = useQuery({ queryKey: ["join-requests", "decided"], queryFn: () => joinRequestApi.list("decided") });
  const waiting = pending.data ?? [];
  const past = decided.data ?? [];
  return (
    <div className="pa-page">
      {pending.isError && !pending.data && <QueryError what="the requests to join" onRetry={() => pending.refetch()} compact />}
      {waiting.length > 0 && (
        <PhoneSection title={`Asked to join, ${waiting.length}`}>
          <PhoneList>
            {waiting.map((row) => <Waiting key={row.id} row={row} onApprove={() => onApprove(row)} onDecline={() => onDecline(row)} />)}
          </PhoneList>
        </PhoneSection>
      )}
      {asked && pending.data && waiting.length === 0 && <p className="phone-card text-sm text-muted-foreground">Nobody is waiting to join.</p>}
      {decided.isError && !decided.data && <QueryError what="the answered requests" onRetry={() => decided.refetch()} compact />}
      {past.length > 0 && (
        <PhoneList>
          <PhoneItem icon={History} title="Answered requests" text={`${past.length} approved, declined or expired`} onClick={() => setHistory(true)} />
        </PhoneList>
      )}
      <AdminSheet open={history} onClose={() => setHistory(false)} title="Answered requests">
        <PhoneList>
          {past.map((row) => (
            <PhoneItem
              key={row.id}
              title={row.name}
              text={
                <>
                  {row.email}
                  <br />
                  {`${outcome(row)}. ${decidedByLabel(row)}, ${formatDate(row.decidedAt ?? row.expiresAt)}`}
                  {row.decisionNote && <><br />{row.decisionNote}</>}
                </>
              }
            />
          ))}
        </PhoneList>
      </AdminSheet>
    </div>
  );
}

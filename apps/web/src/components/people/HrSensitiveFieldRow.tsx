/**
 * One sensitive HR field: masked value, "Show" and "Request change". "Show" calls reveal directly (NOT
 * useQuery or useMutation, whose caches would retain the value) and keeps the result in THIS component's
 * useState only. A request counter drops a response that lands after Hide, a data change or unmount; the
 * value is also cleared after 60 seconds. Nothing reaches storage, the URL or any cache.
 */
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HR_PROFILE_FIELD_LABELS, type HrProfileSensitiveField } from "@timesheet/shared";
import { HR_REVEAL_TTL_MS } from "../../lib/hr-profile";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrProfileApi } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";

export interface HrSensitiveFieldRowProps {
  userId: "me" | string;
  field: HrProfileSensitiveField;
  masked: string | null;
  pending: boolean;
  canReveal: boolean;
  canRequest: boolean;
  /** Called with the opening button so the dialog can give focus back to it. */
  onRequest: (field: HrProfileSensitiveField) => void;
}

export function HrSensitiveFieldRow({ userId, field, masked, pending, canReveal, canRequest, onRequest }: Readonly<HrSensitiveFieldRowProps>) {
  const label = HR_PROFILE_FIELD_LABELS[field];
  // The revealed value travels with the identity it belongs to; it renders only while that identity is current.
  const [revealed, setRevealed] = useState<{ userId: string; field: HrProfileSensitiveField; masked: string | null; value: string | null } | null>(null);
  const [shownFlag, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const hide = () => {
    seq.current += 1;
    clearTimeout(timer.current);
    setShown(false);
    setRevealed(null);
    setBusy(false);
  };
  // The record changed underneath (masked value or pending flag) or the person changed: forget it.
  useEffect(() => {
    hide();
  }, [masked, pending, userId, field]);
  useEffect(
    () => () => {
      seq.current += 1;
      clearTimeout(timer.current);
    },
    []
  );

  const show = async () => {
    const mine = ++seq.current;
    setBusy(true);
    try {
      const result = await hrProfileApi.reveal(userId, field);
      if (seq.current !== mine) return;
      setRevealed({ userId, field, masked, value: result.value });
      setShown(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(hide, HR_REVEAL_TTL_MS);
    } catch (err) {
      if (seq.current !== mine) return;
      toast.error("Could not show the value", { description: serverMessage(err, "Try again.") });
    } finally {
      if (seq.current === mine) setBusy(false);
    }
  };

  const live = revealed !== null && revealed.userId === userId && revealed.field === field && revealed.masked === masked;
  const shown = shownFlag && live;
  const value = live ? revealed.value : null;
  const display = shown ? (value ?? "Not added") : (masked ?? "Not added");
  const empty = !shown && masked === null;
  return (
    <div className="grid min-w-0 gap-2 rounded-xl border border-border bg-muted/20 p-3 transition-colors hover:border-primary/30 focus-within:border-primary/30 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center 2xl:p-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
          {pending && <Badge variant="warning">Waiting for approval</Badge>}
        </div>
        <p data-testid={`hr-field-${field}`} className={empty ? "mt-0.5 text-sm text-muted-foreground" : "mt-0.5 break-all font-mono text-sm"}>
          {display}
        </p>
        {shown && (
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Viewing is recorded in the audit log.
          </p>
        )}
        {canReveal && !shown && masked !== null && <p className="mt-1 text-xs text-muted-foreground">Viewing is recorded in the audit log.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {canReveal && masked !== null &&
          (shown ? (
            <Button type="button" variant="outline" className="min-h-[44px] flex-1 sm:flex-none" onClick={hide}>
              <EyeOff className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Hide
            </Button>
          ) : (
            <Button type="button" variant="outline" className="min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => runInBackground(show())} aria-label={`Show ${label}`}>
              <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {busy ? "Showing..." : "Show"}
            </Button>
          ))}
        {canRequest && !pending && (
          <Button type="button" variant="outline" className="min-h-[44px] flex-1 sm:flex-none" aria-label={`${masked === null ? "Add" : "Request change to"} ${label}`} onClick={() => onRequest(field)}>
            {masked === null ? "Add" : "Request change"}
          </Button>
        )}
      </div>
    </div>
  );
}

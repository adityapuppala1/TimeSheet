/**
 * WHAT: the rules of Buddy Chat (packages/shared/src/buddy-rules.ts), shown in front of the chats until this person accepts them. Once for each version.
 * Nobody has to accept to read, report, block or leave: "Just read for now" opens the chats, with RulesNotice where the message box would be.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Flag, HeartHandshake, LockKeyhole, ShieldCheck, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { BUDDY_RULES, BUDDY_RULES_VERSION, type BuddyStatus } from "@timesheet/shared";
import { sayError } from "../../lib/buddy/errors";
import { runInBackground } from "../../lib/run-in-background";
import { useBuddyShell } from "../../lib/buddy-shell";
import { BUDDY_STATUS_KEY } from "../../services/buddy-api";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";

const ICONS: readonly LucideIcon[] = [HeartHandshake, ShieldCheck, LockKeyhole, Flag];

export function ChatRules() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const accept = async () => {
    setBusy(true);
    setProblem("");
    try {
      await buddyChatApi.acceptRules({ version: BUDDY_RULES_VERSION });
      queryClient.setQueryData<BuddyStatus>(BUDDY_STATUS_KEY, (status) => status && { ...status, askRules: undefined });
    } catch (error) {
      setProblem(sayError(error));
      setBusy(false);
    }
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6" aria-labelledby="buddy-rules-title" data-testid="buddy-rules">
      <div className="mx-auto grid max-w-lg gap-5">
        <div className="grid gap-1">
          <h2 id="buddy-rules-title" className="text-xl font-bold text-balance">Before you start chatting</h2>
          <p className="text-sm text-muted-foreground">These rules keep Buddy Chat safe for everybody.</p>
        </div>
        <ul className="grid gap-4">
          {BUDDY_RULES.map((rule, n) => {
            const Icon = ICONS[n] ?? ShieldCheck;
            return (
              <li key={rule.title} className="flex gap-3">
                <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
                <div className="min-w-0">
                  <h3 className="font-semibold">{rule.title}</h3>
                  <p className="text-sm text-muted-foreground">{rule.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <Button className="min-h-12 w-full" disabled={busy} onClick={() => runInBackground(accept())}>{busy ? "Saving…" : "Accept and start chatting"}</Button>
        <Button variant="ghost" className="-mt-2 min-h-12 w-full" disabled={busy} onClick={() => useBuddyShell.setState({ rulesLater: true })}>Just read for now</Button>
      </div>
    </section>
  );
}

/** In place of a message box. */
export function RulesNotice() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 border-t border-border bg-muted/50 p-3 text-center text-sm" role="status" data-testid="buddy-rules-notice">
      <span>Accept the chat rules to write.</span>
      <Button variant="outline" onClick={() => useBuddyShell.setState({ rulesLater: false })}>Read the rules</Button>
    </div>
  );
}

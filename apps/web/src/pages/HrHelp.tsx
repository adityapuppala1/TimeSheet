/** WHAT: /app/hr-help (mock S.help). Policy answers, my requests, the private report card and the committee. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, BookOpen, EyeOff, LifeBuoy, Lock, MessageCircle, Plus, Shield, Sparkles, ThumbsUp } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { PhoneFoot, PhoneHead } from "../components/phone/kit";
import { HelpTopics } from "../components/phone/self/HelpTopics";
import { usePhoneFrame } from "../lib/phone-look";
import { HR_CASE_PAGE_SIZE, HR_COMMITTEE_ROLE_LABELS, type HrCaseRow, type HrPolicyAnswer, type HrPrivateHome } from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { HrRaiseSheet } from "../components/support/HrRaiseSheet";
import { PersonLine, SupportAiCard, SupportCard } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { CASE_TONES, caseStatusLabel, replyByLine } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { useHelpAccess } from "../lib/use-support";
import { HR_HELP_KEY, hrHelpApi } from "../services/hr-help-api";
import { HR_PRIVATE_KEY, PRIVATE_QUERY, hrPrivateApi } from "../services/hr-private-api";

export function HrHelpPage() {
  const access = useHelpAccess();
  const [raising, setRaising] = useState(false);
  const [topic, setTopic] = useState("");
  const phone = usePhoneFrame();
  if (access.isLoading) return <Skeleton className="h-64 w-full" />;
  const a = access.data;
  const actions = (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Button asChild variant="outline" className="min-h-[44px]">
        <Link to="/app/hr-help/private/new">
          <Shield className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Report a concern privately
        </Link>
      </Button>
      {a?.helpdesk && (
        <Button className="min-h-[44px]" onClick={() => setRaising(true)}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Raise a request
        </Button>
      )}
    </div>
  );
  return (
    <div className="grid min-w-0 gap-5">
      {phone ? <PhoneHead title="Ask HR" text="Ask a question or raise a request." /> : <HrPageHeader title="HR help" icon={LifeBuoy} description="Ask a question or raise a request." actions={actions} />}
      {access.isError && <HrLoadError error={access.error} fallback="HR help could not be loaded." onRetry={() => access.refetch()} />}
      {a && !a.helpdesk && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">New requests are switched off. You can still read and answer the ones you have.</p>}
      {a?.ai.policyAnswers && <Ask onRaise={a.helpdesk ? () => setRaising(true) : undefined} />}
      {phone && a?.helpdesk && <HelpTopics onPick={(id) => { setTopic(id); setRaising(true); }} />}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <MyRequests />
        <Side open={a?.privateKinds.length ?? 0} />
      </div>
      {phone && a?.helpdesk && (
        <PhoneFoot>
          <Button className="min-h-[48px] w-full" onClick={() => setRaising(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Raise a request
          </Button>
        </PhoneFoot>
      )}
      {raising && <HrRaiseSheet suggest={Boolean(a?.ai.category)} category={topic} onClose={() => { setRaising(false); setTopic(""); }} />}
    </div>
  );
}

function Ask({ onRaise }: Readonly<{ onRaise?: () => void }>) {
  const id = useId();
  const [question, setQuestion] = useState("");
  const [helped, setHelped] = useState(false);
  const ask = useMutation({ mutationFn: () => hrHelpApi.ask(question.trim()), onMutate: () => setHelped(false), gcTime: 0 });
  const answer = ask.data;
  return (
    <SupportAiCard
      title="Ask a policy question"
      tag="AI answer"
      source="Answers use only policies that apply to you. If there is no policy, it says so and sends you to HR."
      actions={
        answer && (
          <>
            {answer.result === "ANSWERED" && (
              <Button variant="outline" className="min-h-[44px]" aria-pressed={helped} onClick={() => setHelped(true)}>
                <ThumbsUp className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {helped ? "Glad it helped" : "That helped"}
              </Button>
            )}
            {onRaise && answer.result !== "PRIVATE" && (
              <Button variant="outline" className="min-h-[44px]" onClick={onRaise}>
                <MessageCircle className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Ask HR instead
              </Button>
            )}
          </>
        )
      }
    >
      <form
        className="flex min-w-0 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (question.trim()) ask.mutate();
        }}
      >
        <label htmlFor={id} className="sr-only">Your question</label>
        <Input id={id} className="min-h-[44px] min-w-0 flex-1" maxLength={500} autoComplete="off" placeholder="Can I carry forward casual leave?" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <Button type="submit" className="min-h-[44px] min-w-[44px]" aria-label="Ask" disabled={ask.isPending || !question.trim()}>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </form>
      <div aria-live="polite" className="grid min-w-0 gap-2">
        {ask.isPending && <p className="text-sm text-muted-foreground">Reading the policies...</p>}
        {ask.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(ask.error, "Could not answer. Try again.")}</p>}
        {answer && !ask.isPending && <Answer answer={answer} />}
      </div>
    </SupportAiCard>
  );
}

function Answer({ answer }: Readonly<{ answer: HrPolicyAnswer }>) {
  if (answer.result === "NOT_FOUND") return <p className="text-sm">No policy of yours answers this. Ask HR instead.</p>;
  if (answer.result === "PRIVATE") {
    return (
      <div className="grid gap-2 text-sm">
        <p>This sounds like a private concern, so AI was not asked. You can report it privately to the committee.</p>
        <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
          <Link to="/app/hr-help/private/new">Start a private report</Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      <p className="whitespace-pre-wrap break-words text-sm font-medium">{answer.answer}</p>
      <ul className="flex min-w-0 flex-wrap gap-2">
        {answer.citations.map((c) => (
          <li key={`${c.versionId}-${c.section}`} className="min-w-0 max-w-full">
            <details className="min-w-0 rounded-lg border border-border bg-background">
              <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center gap-2 break-words rounded-lg px-3 py-2 text-sm">
                <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
                {`${c.policyTitle} v${c.version}, section ${c.section}`}
              </summary>
              <p className="break-words border-t border-border px-3 py-2 text-sm text-muted-foreground">{`“${c.quote}”`}{c.page === null ? "" : ` Page ${c.page}.`}</p>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MyRequests() {
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: [...HR_HELP_KEY, "mine", page], queryFn: () => hrHelpApi.myCases(page), retry: false });
  return (
    <SupportCard title="My requests" order={1}>
      {list.isLoading && <Skeleton className="h-32 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="Your requests could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={LifeBuoy} title="No requests yet" description="Raise one when you need something from HR." />}
      {list.data && list.data.items.length > 0 && (
        <div className="grid min-w-0 gap-1">
          <div aria-hidden="true" className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 px-2 text-xs font-medium text-muted-foreground md:grid">
            <span>Request</span>
            <span>Category</span>
            <span>Status</span>
            <span>Reply by</span>
          </div>
          <ul className="grid min-w-0 gap-1">
            {list.data.items.map((row, i) => <RequestRow key={row.id} row={row} index={i} />)}
          </ul>
        </div>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_CASE_PAGE_SIZE} onPage={setPage} />
    </SupportCard>
  );
}

function RequestRow({ row, index }: Readonly<{ row: HrCaseRow; index: number }>) {
  return (
    <li {...revealProps(index, "min-w-0")}>
      <Link to={`/app/hr-help/cases/${encodeURIComponent(row.id)}`} className="focus-ring grid min-h-[44px] min-w-0 gap-1 rounded-lg border border-border p-2 transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-2">
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold">
            {row.subject}
            {row.unread && <Badge variant="default" className="ml-2">New</Badge>}
          </span>
          <span className="block text-xs tabular-nums text-muted-foreground">{row.code}</span>
        </span>
        <span className="min-w-0 break-words text-sm">{row.category.name}</span>
        <span>
          <Badge variant={CASE_TONES[row.status]}>{caseStatusLabel(row.status)}</Badge>
        </span>
        <span className="min-w-0 break-words text-sm text-muted-foreground">{replyByLine(row)}</span>
      </Link>
    </li>
  );
}

/** The private report card and the committee. Read with nothing kept once the page is left. */
function Side({ open }: Readonly<{ open: number }>) {
  const home = useQuery<HrPrivateHome>({ queryKey: [...HR_PRIVATE_KEY, "home"], queryFn: hrPrivateApi.home, ...PRIVATE_QUERY });
  const h = home.data;
  const mine = h?.mine ?? [];
  const members = h?.members ?? [];
  return (
    <div className="grid min-w-0 content-start gap-4">
      <SupportCard title="Report a concern privately" order={2}>
        <p className="text-sm">For harassment, discrimination or other serious concerns.</p>
        <ul className="grid gap-2 text-sm">
          <Point icon={Lock}>Goes to the committee. You see who can read it before you write</Point>
          <Point icon={EyeOff}>Hidden from managers, HR and admins who are not on it</Point>
          <Point icon={Sparkles}>AI never reads it</Point>
        </ul>
        {open > 0 && (
          <Button asChild className="min-h-[44px] justify-self-start">
            <Link to="/app/hr-help/private/new">Start a private report</Link>
          </Button>
        )}
        {open === 0 && h && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{h.outsideHelp ? `Private reports are not open here yet. You can turn to: ${h.outsideHelp}` : "Private reports are not open here yet. Speak to someone you trust, or ask your HR team who to turn to."}</p>}
        {(mine.length > 0 || h?.locked) && (
          <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
            <Link to="/app/hr-help/private">
              Open your private reports
              {mine.some((r) => r.unread) && <Badge className="ml-2">New update</Badge>}
            </Link>
          </Button>
        )}
      </SupportCard>
      {home.isError && <HrLoadError error={home.error} fallback="The committee could not be loaded." onRetry={() => home.refetch()} />}
      {members.length > 0 && (
        <SupportCard title="Your committee" order={3}>
          <ul className="grid gap-3">
            {members.map((m) => (
              <li key={m.id}>
                <PersonLine person={m.person} name={m.name} sub={HR_COMMITTEE_ROLE_LABELS[m.role]} />
              </li>
            ))}
          </ul>
        </SupportCard>
      )}
    </div>
  );
}

function Point({ icon: Icon, children }: Readonly<{ icon: typeof Lock; children: string }>) {
  return (
    <li className="flex min-w-0 items-center gap-2">
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** The phone drawings of "forgot password", "choose a new password", the forced password change, and "find your workspace". What they do stands in the pages that render them. */
import { Building2, CheckCircle2, KeyRound, Mail, MailCheck, ShieldAlert, type LucideIcon } from "lucide-react";
import type { ComponentProps, FormEvent, ReactNode } from "react";
import { Link } from "react-router";
import { WorkspaceLinkList } from "../../WorkspaceLinkList";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import type { SignupWorkspaceLink } from "../../../utils/signup-flow";
import { Note } from "../kit";
import { PhoneGlobe } from "../globe/PhoneGlobe";
import { CodeInput, IconInput, PasswordInput, Problem, SignInPage } from "./parts";

type Changes = (value: string) => void;
/** On submit only what the page does, never the browser's own reload. */
const only = (act: () => void) => (event: FormEvent) => {
  event.preventDefault();
  act();
};

function Labelled({ id, label, problem, hint, children }: Readonly<{ id: string; label: string; problem?: ReactNode; hint?: string; children: ReactNode }>) {
  return (
    <div className="signin-label">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p id={`${id}-hint`} className="signin-hint">{hint}</p>}
      <p id={`${id}-wrong`} aria-live="polite" className="signin-wrong empty:absolute">{problem}</p>
    </div>
  );
}

function NewPassword({ id, label, value, onChange, hint, problem, autoComplete = "new-password" }: Readonly<{ id: string; label: string; value: string; onChange: Changes; hint?: string; problem?: string | null; autoComplete?: string }>) {
  return (
    <Labelled id={id} label={label} hint={hint} problem={problem}>
      <PasswordInput id={id} autoComplete={autoComplete} value={value} onChange={(event) => onChange(event.target.value)} required aria-invalid={Boolean(problem)} aria-describedby={`${id}-hint ${id}-wrong`} />
    </Labelled>
  );
}

const Go = ({ className, ...props }: ComponentProps<typeof Button>) => <Button {...props} className={`signin-go ${className ?? ""}`} />;
const ToSignIn = ({ quiet = false }: Readonly<{ quiet?: boolean }>) => (
  <Go asChild variant={quiet ? "outline" : "default"}>
    <Link to="/login">Back to sign in</Link>
  </Go>
);

export function PhoneForgot({ off, email, sentTo, setEmail, send, again, pending, sent, problem }: Readonly<{ off: boolean; email: string; sentTo: string; setEmail: Changes; send: () => void; again: () => void; pending: boolean; sent: boolean; problem?: string }>) {
  if (off) {
    return (
      <SignInPage back="/login" title="Reset password">
        <div className="signin-stack">
          <Note icon={KeyRound}>
            <strong>This workspace uses single sign-on.</strong> There is no password to reset here. Sign in with your organization's button on the
            sign-in page, and ask your administrator if that sign-in is not working.
          </Note>
          <ToSignIn />
        </div>
      </SignInPage>
    );
  }
  // The same answer whether there is such an account or not.
  if (sent) {
    return (
      <SignInPage key="sent" answer back="/login" bar="Reset password" icon={MailCheck} title="Check your email" text={<>If <strong>{sentTo}</strong> has an account, a link is on its way. It works for 30 minutes.</>}>
        <div className="signin-stack">
          <ToSignIn />
          <Go type="button" variant="outline" onClick={again}>Use another address</Go>
        </div>
      </SignInPage>
    );
  }
  return (
    <SignInPage key="ask" back="/login" title="Reset password" text="Enter your account email. We'll send reset instructions if it matches.">
      <form className="signin-stack" onSubmit={only(send)}>
        {problem && <Problem>{problem}</Problem>}
        <Labelled id="forgot-email" label="Email">
          <IconInput icon={Mail} id="forgot-email" type="email" autoComplete="username" autoCapitalize="none" placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
        </Labelled>
        <Go type="submit" disabled={pending || !email} aria-busy={pending}>{pending ? "Sending…" : "Send reset link"}</Go>
      </form>
    </SignInPage>
  );
}

interface ResetProps {
  copy: { title: string; intro: string; done: string; submit: string };
  token: boolean;
  password: string;
  setPassword: Changes;
  confirm: string;
  setConfirm: Changes;
  ready: boolean;
  save: () => void;
  pending: boolean;
  saved: boolean;
  problem?: string;
}

export function PhoneReset({ copy, token, password, setPassword, confirm, setConfirm, ready, save, pending, saved, problem }: Readonly<ResetProps>) {
  if (!token) {
    return (
      <SignInPage back="/login" title={copy.title}>
        <div className="signin-stack">
          <Problem>This link is missing its token. Request a new one.</Problem>
          <Go asChild><Link to="/forgot-password">Request a new link</Link></Go>
          <ToSignIn quiet />
        </div>
      </SignInPage>
    );
  }
  if (saved) {
    return (
      <SignInPage key="saved" answer back="/login" icon={CheckCircle2} tone="good" title={copy.done} text="Redirecting you to sign in...">
        <div className="signin-stack"><ToSignIn /></div>
      </SignInPage>
    );
  }
  return (
    <SignInPage key="ask" back="/login" title={copy.title} text={copy.intro}>
      <form className="signin-stack" onSubmit={only(save)}>
        {problem && <Problem>{problem}</Problem>}
        <NewPassword id="reset-password" label="New password" value={password} onChange={setPassword} hint="At least 8 characters." />
        <NewPassword id="reset-password-confirm" label="Confirm password" value={confirm} onChange={setConfirm} problem={confirm && password !== confirm ? "Passwords don't match." : null} />
        <Go type="submit" disabled={pending || !ready} aria-busy={pending}>{pending ? "Saving…" : copy.submit}</Go>
      </form>
    </SignInPage>
  );
}

interface ForcedProps {
  name?: string;
  current: string;
  setCurrent: Changes;
  next: string;
  setNext: Changes;
  confirm: string;
  setConfirm: Changes;
  wrong: string | null;
  save: () => void;
  pending: boolean;
  signOut: ReactNode;
}

export function PhoneForcedPassword({ name, current, setCurrent, next, setNext, confirm, setConfirm, wrong, save, pending, signOut }: Readonly<ForcedProps>) {
  const whose = name ? `${name}, your` : "Your";
  return (
    <SignInPage
      icon={ShieldAlert}
      tone="warn"
      title="Choose your own password"
      text={`${whose} current password was set by an administrator, so someone else knows it. Choose a new one to continue. It takes a moment.`}
    >
      <form className="signin-stack" onSubmit={only(save)}>
        <NewPassword id="forced-current" label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
        <NewPassword id="forced-next" label="New password" value={next} onChange={setNext} hint="At least 8 characters." />
        <NewPassword id="forced-confirm" label="Confirm new password" value={confirm} onChange={setConfirm} problem={next && confirm ? wrong : null} />
        <Go type="submit" disabled={pending || Boolean(wrong) || !current} aria-busy={pending}>{pending ? "Saving…" : "Change password and continue"}</Go>
        {signOut}
      </form>
    </SignInPage>
  );
}

interface FindProps {
  step: "email" | "code" | "done";
  title: string;
  text: string;
  /** The registered field of the page's form. */
  email: ComponentProps<"input">;
  emailProblem?: string;
  code: string;
  setCode: Changes;
  codeProblem?: string;
  send: (event: FormEvent) => void;
  verify: (event: FormEvent) => void;
  otherEmail: () => void;
  again: () => void;
  busy: boolean;
  workspaces: SignupWorkspaceLink[];
}

export function PhoneFindWorkspace({ step, title, text, email, emailProblem, code, setCode, codeProblem, send, verify, otherEmail, again, busy, workspaces }: Readonly<FindProps>) {
  if (step === "code") {
    return (
      <SignInPage key="code" back={otherEmail} backLabel="Back to the address" title="Enter your 6-digit code" text={text}>
        <form className="signin-stack" onSubmit={verify}>
          <Labelled id="find-code" label="Verification code" problem={codeProblem}>
            <CodeInput id="find-code" autoFocus value={code} onChange={setCode} aria-invalid={Boolean(codeProblem)} aria-describedby="find-code-wrong" />
          </Labelled>
          <Go type="submit" disabled={busy} aria-busy={busy}>{busy ? "Checking…" : "Continue"}</Go>
          <button type="button" onClick={otherEmail} className="signin-link focus-ring justify-self-start">Use a different email address</button>
        </form>
      </SignInPage>
    );
  }
  if (step === "done") {
    const found: LucideIcon | undefined = workspaces.length ? Building2 : undefined;
    return (
      <SignInPage key="done" answer back="/login" icon={found} title={title} text={text}>
        <div className="signin-stack signin-found">
          <WorkspaceLinkList workspaces={workspaces} />
          {workspaces.length === 0 && <PhoneGlobe size={120} still className="mx-auto" />}
          {workspaces.length === 0 && (
            <p className="signin-text">
              If your team uses a different address for you, try that one. Otherwise ask a colleague for your workspace link. Anyone signed in can read
              it from their address bar.
            </p>
          )}
          <Go type="button" variant="outline" onClick={again}>Look up another address</Go>
        </div>
      </SignInPage>
    );
  }
  return (
    <SignInPage key="email" back="/login" title={title} text={text}>
      <form className="signin-stack" onSubmit={send} noValidate>
        <Labelled id="find-email" label="Work email" problem={emailProblem}>
          <IconInput icon={Mail} id="find-email" type="email" autoComplete="email" autoCapitalize="none" placeholder="you@company.com" aria-invalid={Boolean(emailProblem)} aria-describedby="find-email-wrong" {...email} />
        </Labelled>
        <Go type="submit" disabled={busy} aria-busy={busy}>{busy ? "Sending…" : "Send verification code"}</Go>
      </form>
    </SignInPage>
  );
}

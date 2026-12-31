/**
 * WHAT: the login page in the phone design. It only draws: every rule, request and message is lib/use-sign-in.ts's, which the desktop page shares.
 * There is no passkey button: the app has no passkey sign-in yet.
 * WHO renders this: pages/Login.tsx, where usePhoneSignIn() says so.
 */
import { Mail } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { isStoreApp, STORE_APP_WORKSPACES } from "../../../lib/pwa/install";
import { radioIndexForKey } from "../../../lib/radio-group-keys";
import { ssoErrorMessage } from "../../../lib/sso-error";
import { LOCAL_METHODS, SSO_PROVIDER_META, type LdapSignIn, type SignIn } from "../../../lib/use-sign-in";
import { apiUrl } from "../../../services/api";
import type { SealState } from "../../auth/FingerprintSignIn";
import type { MfaStep } from "../../MfaCodeStep";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "../../ui/form";
import { Label } from "../../ui/label";
import { Skeleton } from "../../ui/skeleton";
import { litPart, near, sunAt } from "./globe";
import { CodeInput, IconInput, PasswordInput, Problem, SignInPage } from "./parts";

const R = 108;
/** A line for each time zone, the amber one is this phone's; the lit half is the daylight of this moment. */
function Globe() {
  const [now] = useState(() => new Date());
  const here = (-now.getTimezoneOffset() / 60) * 15;
  const view = here + 24;
  const lit = litPart(sunAt(now), view, R);
  const line = (lon: number) => {
    const beside = Math.sin((near(lon - view) * Math.PI) / 180) * R;
    return `M0 ${-R}A${Math.abs(beside).toFixed(1)} ${R} 0 0 ${beside > 0 ? 1 : 0} 0 ${R}`;
  };
  const zones = Array.from({ length: 24 }, (_, i) => i * 15).filter((lon) => Math.abs(near(lon - view)) < 89);
  return (
    <svg className="signin-globe" viewBox="-112 -112 224 224" aria-hidden="true">
      <circle className="signin-sea" r={R} />
      <path className="signin-lit" d={lit.d} transform={`rotate(${lit.turn.toFixed(1)})`} />
      {zones.map((lon) => <path key={lon} className="signin-line" d={line(lon)} />)}
      {[-60, -30, 0, 30, 60].map((lat) => {
        const x = Math.cos((lat * Math.PI) / 180) * R;
        const y = -Math.sin((lat * Math.PI) / 180) * R;
        return <path key={lat} className="signin-line" d={`M${-x} ${y}H${x}`} />;
      })}
      <circle className="signin-line" r={R} />
      <path className="signin-here" d={line(here)} />
    </svg>
  );
}

/** The app's own mark, for a workspace without a logo. */
const Mark = () => (
  <svg viewBox="-12 -12 24 24" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth="1.3">
      <circle r="10.5" />
      <ellipse rx="5" ry="10.5" />
      <path d="M0-10.5V10.5M-10.5 0H10.5" />
    </g>
  </svg>
);

const SAID: Record<SealState, string> = { idle: "", error: "", scanning: "Checking your credentials…", success: "Signed in" };

/** The name of the button stays what it does; what is happening is read out beside it. */
function Submit({ label, seal, pending }: Readonly<{ label: string; seal: SealState; pending: boolean }>) {
  return (
    <>
      <Button type="submit" aria-label={label} aria-busy={pending} disabled={pending} className="signin-go">
        {pending ? "Checking…" : label}
      </Button>
      <span className="sr-only" aria-live="polite">{SAID[seal]}</span>
    </>
  );
}

const Failed = ({ children }: Readonly<{ children: ReactNode }>) => (
  <Problem>
    <strong>Sign-in failed.</strong> {children}
  </Problem>
);

function PasswordForm({ signIn: { form, failure, submit, seal, pending } }: Readonly<{ signIn: SignIn }>) {
  return (
    <Form {...form}>
      <form className="signin-stack" onSubmit={submit} noValidate>
        {failure && <Failed>{failure}</Failed>}
        <FormField control={form.control} name="email" render={({ field }) => (
          <FormItem className="signin-label">
            <FormLabel>Email</FormLabel>
            <FormControl>
              <IconInput icon={Mail} type="email" inputMode="email" autoComplete="username" autoCapitalize="none" placeholder="you@company.com" {...field} />
            </FormControl>
            <FormMessage className="signin-wrong" />
          </FormItem>
        )} />
        <FormField control={form.control} name="password" render={({ field }) => (
          <FormItem className="signin-label">
            <FormLabel>Password</FormLabel>
            <FormControl>
              <PasswordInput autoComplete="current-password" placeholder="Your password" {...field} />
            </FormControl>
            <FormMessage className="signin-wrong" />
          </FormItem>
        )} />
        <FormField control={form.control} name="rememberMe" render={({ field }) => (
          <div className="signin-check">
            <Checkbox id="rememberMe" checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(Boolean(checked))} />
            <Label htmlFor="rememberMe" className="font-normal">Remember me</Label>
          </div>
        )} />
        <div className="signin-end">
          <Link to="/forgot-password" className="signin-link focus-ring">Forgot password?</Link>
          <Submit label="Sign in" seal={seal} pending={pending} />
        </div>
      </form>
    </Form>
  );
}

function DirectoryForm({ ldap: { form, failure, submit, seal, pending } }: Readonly<{ ldap: LdapSignIn }>) {
  return (
    <Form {...form}>
      <form className="signin-stack" onSubmit={submit} noValidate>
        {failure && <Failed>{failure}</Failed>}
        <FormField control={form.control} name="email" render={({ field }) => (
          <FormItem className="signin-label">
            <FormLabel>Directory email</FormLabel>
            <FormControl>
              <IconInput icon={Mail} type="email" inputMode="email" autoComplete="username" autoCapitalize="none" placeholder="you@company.com" {...field} />
            </FormControl>
            <FormMessage className="signin-wrong" />
          </FormItem>
        )} />
        <FormField control={form.control} name="password" render={({ field }) => (
          <FormItem className="signin-label">
            <FormLabel>Directory password</FormLabel>
            <FormControl>
              <PasswordInput autoComplete="current-password" placeholder="Your password" {...field} />
            </FormControl>
            <FormMessage className="signin-wrong" />
          </FormItem>
        )} />
        <Submit label="Sign in with LDAP" seal={seal} pending={pending} />
      </form>
    </Form>
  );
}

/** One of two ways to sign in: one tab stop, the arrows move. */
function MethodPick({ signIn: { localMethod, chooseLocalMethod } }: Readonly<{ signIn: SignIn }>) {
  return (
    <div
      role="radiogroup"
      aria-label="Sign-in method"
      className="signin-pick"
      onKeyDown={(event) => {
        const index = radioIndexForKey(event.key, LOCAL_METHODS.findIndex((m) => m.id === localMethod), LOCAL_METHODS.length);
        if (index === null) return;
        event.preventDefault();
        chooseLocalMethod(LOCAL_METHODS[index].id);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
      }}
    >
      {LOCAL_METHODS.map(({ id, label, Mark: Icon }) => (
        <button key={id} type="button" role="radio" aria-checked={localMethod === id} tabIndex={localMethod === id ? 0 : -1} onClick={() => chooseLocalMethod(id)} className="focus-ring">
          <Icon aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}

function CodePage({ step }: Readonly<{ step: MfaStep }>) {
  const { code, setCode, useRecovery, error, expired, ready, pending } = step;
  const about = { id: "mfa-code", autoFocus: true, "aria-invalid": Boolean(error), "aria-describedby": error ? "mfa-error" : undefined };
  return (
    <SignInPage
      back={step.cancel}
      title={useRecovery ? "Enter a recovery code" : "Enter your 6-digit code"}
      text={useRecovery ? "One of those you saved when you set up two-factor sign-in. Each works once." : "From your authenticator app."}
    >
      <form className="signin-stack" onSubmit={step.submit}>
        <div className="signin-label">
          <Label htmlFor="mfa-code">{useRecovery ? "Recovery code" : "Verification code"}</Label>
          {useRecovery ? (
            <input {...about} key="recovery" className="signin-plain focus-ring" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="ABCDE-FGHJK" value={code} onChange={(event) => setCode(event.target.value)} />
          ) : (
            <CodeInput {...about} key="app" value={code} onChange={setCode} />
          )}
          {error && <p id="mfa-error" role="alert" className="signin-wrong">{error.message ?? "That didn't work. Try again."}</p>}
        </div>
        {expired ? (
          <Button type="button" onClick={step.cancel} className="signin-go">Start again</Button>
        ) : (
          <Button type="submit" disabled={!ready || pending} aria-busy={pending} className="signin-go">{pending ? "Checking…" : "Verify and sign in"}</Button>
        )}
        <button type="button" onClick={step.swap} className="signin-link focus-ring justify-self-start">
          {useRecovery ? "Use your authenticator app" : "Use a recovery code"}
        </button>
      </form>
    </SignInPage>
  );
}

export function PhoneSignIn({ signIn }: Readonly<{ signIn: SignIn }>) {
  const [params] = useSearchParams();
  if (signIn.mfa.asked) return <CodePage step={signIn.mfa} />;
  const { workspaceLogo, workspaceName, methodsLoading, ssoProviders, passwordEnabled, ldapEnabled, bothLocalMethods, showPasswordForm, showLdapForm } = signIn;
  const ssoProblem = ssoErrorMessage(params.get("sso_error"));
  const local = passwordEnabled || ldapEnabled;
  return (
    <div className="signin">
      <header className="signin-hero">
        <Globe />
        <Link to="/" className="signin-home focus-ring">
          {workspaceLogo ? <img src={workspaceLogo} alt="" /> : <Mark />}
          <span>{workspaceName}</span>
        </Link>
      </header>
      <main className="signin-body">
        <h1>Sign in</h1>
        <p className="signin-text">
          to <strong>{workspaceName}</strong>
          <span aria-hidden> · </span>
          <span className="sr-only">, at </span>
          {window.location.host}
        </p>
        <div className="signin-stack">
          {ssoProblem && <Failed>{ssoProblem}</Failed>}
          {methodsLoading && <Skeleton className="h-[50px] w-full rounded-[14px]" />}
          {ssoProviders.map((provider) => {
            const { path, label, Mark: Icon } = SSO_PROVIDER_META[provider];
            return (
              <Button key={provider} asChild variant="outline" className="signin-go">
                <a href={apiUrl(`/auth/sso/${path}/start`)}>
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  {label}
                </a>
              </Button>
            );
          })}
          {ssoProviders.length > 0 && local && <div className="signin-or">{showPasswordForm ? "or with a password" : "or with the company directory"}</div>}
          {bothLocalMethods && <MethodPick signIn={signIn} />}
          {showPasswordForm && <PasswordForm signIn={signIn} />}
          {showLdapForm && <DirectoryForm ldap={signIn.ldap} />}
          {!methodsLoading && !local && ssoProviders.length === 0 && (
            <p className="signin-text">No sign-in method is currently configured for this workspace. Contact your administrator.</p>
          )}
        </div>
        <div className="signin-others">
          <p>
            Not your workspace?{" "}
            {isStoreApp() ? (
              <a href={STORE_APP_WORKSPACES} className="signin-link focus-ring">Change it</a>
            ) : (
              <Link to="/find-workspace" className="signin-link focus-ring">Find yours</Link>
            )}
          </p>
          <Link to="/" className="signin-link focus-ring">New here? See what TimeSphere does</Link>
        </div>
      </main>
    </div>
  );
}

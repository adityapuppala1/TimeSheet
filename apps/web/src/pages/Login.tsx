/**
 * WHAT: the tenant login page — password form plus whichever SSO methods this org (resolved
 * from the request's subdomain server-side) has enabled: Google/Microsoft/SAML render as
 * "Continue with…" redirect buttons, LDAP renders as its own inline email/password form (`LdapLoginForm`)
 * since it's a direct bind, not a redirect.
 * WHY the available methods are fetched, not hardcoded: `authApi.ssoMethods()` reflects this
 * specific org's configuration — a different org on the same deployment may show entirely
 * different buttons, or none at all if it's SSO-only.
 *
 * THIS PAGE IS FUNCTIONAL BEFORE IT IS PRETTY. Every visual change here has to leave five paths
 * intact: password sign-in, each redirect SSO provider, the LDAP bind, forgot-password, and the
 * "no method configured" dead end. Restyle around a flow; never restructure one to fit a layout.
 *
 * WHY THE FAILURE MESSAGE IS INLINE AND NOT A TOAST: a toast disappears after a few seconds, which
 * is exactly the wrong behaviour for the one message a person needs while retyping a password — and
 * for lockout text, which explains why the next attempts will also fail. The inline panel is
 * `role="alert"`, so it is announced the moment it appears, and it persists until the next attempt.
 * It used to be paired with an error toast as well, so a screen reader announced every failure
 * twice (security audit #19); the toast is gone.
 *
 * THE WORKSPACE IS NAMED ON EVERY SIZE (security audit #19): "Sign in to <workspace> · <host>",
 * from the same public branding read the logo uses and the address bar's own host — the honest
 * answer to "am I on the right workspace?". It used to appear on desktop only when a logo was set.
 *
 * LAYOUT: a two-panel split at `lg` and up — `AuthBrandPanel` on the LEFT, form on the right —
 * collapsing to the form alone below that. The form is FIRST in the DOM and moved into the second
 * column with `lg:order-2`, so a keyboard or screen-reader user lands on the email field before
 * any decoration, with no skip-link needed. (An earlier version of this comment said the opposite;
 * the visual order is brand-then-form, the DOM order is form-then-brand, and that inversion is the
 * whole point.) The panel is also `hidden` below `lg`, and its canvas checks the same breakpoint in
 * JS — CSS alone would still mount and run the animation on a phone.
 *
 * WHO renders this: `App.tsx`'s `/login` route.
 */
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Network,
  ScanFace,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { z } from "zod";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "../components/ui/form";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { MfaCodeStep } from "../components/MfaCodeStep";
import { apiUrl, authApi, brandingApi, brandingLogoUrl, isMaintenanceLockoutError, type LoginResponse } from "../services/api";
import { useAuthStore } from "../store/auth";
import { isStoreApp, STORE_APP_WORKSPACES } from "../lib/pwa/install";
import { ssoErrorMessage } from "../lib/sso-error";
import { safeReturnTo } from "../utils/return-to";
import { radioIndexForKey } from "../lib/radio-group-keys";
import { AuthBrandPanel } from "../components/marketing/AuthBrandPanel";
import { FingerprintSignIn, type SealState } from "../components/auth/FingerprintSignIn";
import { GoogleMark, LdapMark, MicrosoftMark, SamlMark } from "../components/ui/provider-marks";

// LDAP has no entry here — it's a direct bind, not a redirect, so it gets its own inline form
// (see LdapLoginForm below) instead of a "Continue with…" button.
const SSO_PROVIDER_META = {
  GOOGLE: { label: "Continue with Google", short: "Google", path: "google", Mark: GoogleMark },
  MICROSOFT: { label: "Continue with Microsoft", short: "Microsoft", path: "microsoft", Mark: MicrosoftMark },
  SAML: { label: "Continue with single sign-on", short: "Single sign-on", path: "saml", Mark: SamlMark }
} as const;

const schema = z.object({
  email: z.string().email("Enter a valid work email"),
  password: z.string().min(8, "At least 8 characters"),
  rememberMe: z.boolean().optional()
});

type FormData = z.infer<typeof schema>;

const ldapSchema = z.object({
  email: z.string().email("Enter a valid work email"),
  password: z.string().min(1, "Password is required")
});

type LdapFormData = z.infer<typeof ldapSchema>;

/** Whatever the API said went wrong, kept on screen until the next attempt — and the ONLY
 *  announcement of it: `role="alert"` is read out the moment it renders. */
function SignInError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-300"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>
        <strong className="font-semibold">Sign-in failed.</strong> {message}
      </span>
    </p>
  );
}

/**
 * Why the last SSO attempt came back here, when it did. The API redirects every SSO failure to this
 * page with `?sso_error=<code>` rather than leaving the person on a raw JSON error on its own host;
 * lib/sso-error.ts holds the words. Its own component, reading the URL itself, so `Login` — already
 * at the cognitive-complexity ceiling — gains no branch.
 */
function SsoFailureNotice() {
  const [params] = useSearchParams();
  const message = ssoErrorMessage(params.get("sso_error"));
  return message ? (
    <div className="mt-6">
      <SignInError message={message} />
    </div>
  ) : null;
}

/** Caps Lock is the single most common cause of a "wrong password" that isn't one. */
function CapsLockHint() {
  return (
    <span className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-warning">
      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
      Caps Lock is on
    </span>
  );
}

/** Turns whatever the API returned into something a person can act on. */
function messageFor(error: any): string {
  return error?.response?.data?.message ?? "Unable to sign in. Check your credentials, or ask an admin whether the account is active.";
}

/** LDAP's own compact form — same shape as the password form above, but posts to
 *  /auth/login/ldap (a direct bind, see auth.controller.ts) instead of /auth/login. Kept
 *  separate rather than reusing the password form's react-hook-form instance since the two
 *  can be shown side by side (a workspace may allow both password and LDAP sign-in). */
function LdapLoginForm({ onSuccess, onStatus }: { onSuccess: (data: LoginResponse) => void; onStatus?: (state: SealState) => void }) {
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const form = useForm<LdapFormData>({ resolver: zodResolver(ldapSchema), defaultValues: { email: "", password: "" } });

  const mutation = useMutation({
    mutationFn: (values: LdapFormData) => authApi.loginLdap(values.email, values.password),
    onSuccess,
    onError: (error: any) => {
      if (isMaintenanceLockoutError(error)) return; // the api interceptor is already navigating to /maintenance
      // Inline only — SignInError is the one announcement (see the file header).
      setFailure(messageFor(error));
    }
  });

  /* Reported from an effect rather than from the mutation callbacks: `isPending` flips on the
     render that starts the request, and a parent setState called during this component's render
     would be a React warning at best and a loop at worst. */
  /* One derivation, used twice: for this form's own sensor and for the status it reports upward.
     Computing it in two places is how the two would eventually disagree. */
  let ldapSeal: SealState = "idle";
  if (mutation.isPending) ldapSeal = "scanning";
  else if (mutation.isSuccess) ldapSeal = "success";
  else if (failure) ldapSeal = "error";

  useEffect(() => {
    onStatus?.(ldapSeal);
  }, [ldapSeal, onStatus]);

  return (
    <Form {...form}>
      <form
        className="grid gap-4"
        onSubmit={form.handleSubmit((values) => {
          setFailure(undefined);
          mutation.mutate(values);
        })}
      >
        {failure && <SignInError message={failure} />}
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Directory email</FormLabel>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden />
                <FormControl>
                  <Input className="pl-9" autoComplete="username" placeholder="you@company.com" {...field} />
                </FormControl>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              {/* "Directory password", not "Password": when a workspace enables both methods this
                  form sits below the password form, and two identically-labelled fields on one
                  page are ambiguous to a screen reader and to anyone automating the page. */}
              <FormLabel>Directory password</FormLabel>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden />
                <FormControl>
                  <Input
                    className="pl-9 pr-10"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="••••••••"
                    {...field}
                    onKeyUp={(event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState("CapsLock"))}
                    // Spread first, then wrapped: react-hook-form's own onBlur marks the field
                    // touched and runs validation, so it has to still be called.
                    onBlur={() => {
                      setCapsLock(false);
                      field.onBlur();
                    }}
                  />
                </FormControl>
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="focus-ring absolute right-2 top-2 grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {capsLock && <CapsLockHint />}
              <FormMessage />
            </FormItem>
          )}
        />
        {/* The same sensor as the password form, so switching tabs does not switch metaphors
            halfway through signing in. Its own state, because this form owns its own mutation. */}
        <FingerprintSignIn state={ldapSeal} disabled={mutation.isPending} label="Sign in with LDAP" />
      </form>
    </Form>
  );
}

/** The two local sign-in methods the radio group switches between, in display order. */
const LOCAL_METHODS = [
  { id: "password", label: "Password", Mark: Lock },
  { id: "ldap", label: "Directory", Mark: LdapMark }
] as const;

/** Shown under the form on phones, where `AuthBrandPanel` is deliberately absent. */
const MOBILE_PROOF = [
  { icon: ShieldCheck, text: "Rotating sessions" },
  { icon: Sparkles, text: "AI off by default" },
  { icon: ScanFace, text: "Faces never leave your server" }
];

/**
 * Which state the fingerprint sensor should show.
 *
 * A function of its four inputs and nothing else, hoisted out of `Login` because that component sits
 * at the project's cognitive-complexity ceiling (`lint-baseline.json`) and the apex redirect below
 * pushed it one over. Raising the ceiling for an early return would have been the wrong trade; this
 * is the same logic, named, and the component lost three branches rather than gaining one.
 *
 * The order IS the precedence: an in-flight password submit outranks whatever the LDAP form last
 * reported. Only one of the two forms is ever mounted, so they cannot be in flight together.
 */
function sealStateFor(ldapStatus: SealState, isPending: boolean, isSuccess: boolean, failure: string | undefined): SealState {
  if (isPending) return "scanning";
  if (isSuccess) return "success";
  if (failure) return "error";
  return ldapStatus;
}

export function Login() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const setSession = useAuthStore((s) => s.setSession);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    // Unticked by default (security audit #14): unticked now means a browser-session cookie, so
    // closing the browser signs the person out. Staying signed in is the choice somebody makes, not
    // the one a shared or borrowed machine makes for them.
    defaultValues: { email: "", password: "", rememberMe: false }
  });

  // Defaults to "password enabled, no SSO providers" while loading — the existing,
  // pre-SSO behavior — so the page never flashes blank or broken for a workspace that hasn't
  // configured SSO (the overwhelming common case) just because this query hasn't resolved yet.
  const ssoMethods = useQuery({ queryKey: ["auth", "sso-methods"], queryFn: authApi.ssoMethods });
  // Public read, like sso-methods beside it — the workspace's own logo belongs on their sign-in
  // page, and it has to render before anyone is authenticated.
  const branding = useQuery({ queryKey: ["branding"], queryFn: brandingApi.get, staleTime: Infinity });
  const workspaceLogo = brandingLogoUrl(branding.data);
  // Display name first, then the organisation's own name (multi-org, or any non-default workspace),
  // and only then the product: two workspaces open side by side must never both say "TimeSphere".
  const workspaceName = branding.data?.displayName?.trim() || branding.data?.workspaceName?.trim() || "TimeSphere";
  const passwordEnabled = ssoMethods.data?.passwordEnabled ?? true;
  const allProviders = ssoMethods.data?.providers ?? [];
  // LDAP is a direct bind, not a redirect, so it's rendered as its own inline form (below)
  // rather than joining the "Continue with…" button list.
  const ssoProviders = allProviders.filter((p): p is "GOOGLE" | "MICROSOFT" | "SAML" => p !== "LDAP");
  const ldapEnabled = allProviders.includes("LDAP");

  /* A workspace can enable BOTH password and LDAP sign-in, and until now both forms rendered one
     under the other — two "email" fields and two "password" fields on one page. That is ambiguous
     to anyone reading the page and genuinely ambiguous to a screen reader (the LDAP labels were
     already prefixed "Directory" to work around it), and it is the kind of thing that makes a
     sign-in page feel unfinished. A picker shows one at a time. Neither FORM changed — only which
     of them is on screen — and when just one method is enabled there is no picker at all. */
  const bothLocalMethods = passwordEnabled && ldapEnabled;
  const [localMethod, setLocalMethod] = useState<"password" | "ldap">("password");
  const showPasswordForm = passwordEnabled && (!bothLocalMethods || localMethod === "password");
  const showLdapForm = ldapEnabled && (!bothLocalMethods || localMethod === "ldap");
  const [ldapStatus, setLdapStatus] = useState<SealState>("idle");
  /* Clearing BOTH failure states matters: the seal and the inline error belong to whichever form is
     on screen, and a person who switches methods after a rejected password would otherwise land on
     the directory form already showing a red fingerprint for an attempt they have not made here. */
  const chooseLocalMethod = (method: "password" | "ldap") => {
    setLocalMethod(method);
    setLdapStatus("idle");
    setFailure(undefined);
  };

  const handleLoginSuccess = (data: LoginResponse) => {
    setSession(data.user, data.accessToken);
    toast.success(`Welcome back, ${data.user.name?.split(" ")[0] ?? "there"}!`, {
      description: "Your secure session is active."
    });
    // Back to whatever they were trying to reach, not always the dashboard. `safeReturnTo` is an
    // open-redirect guard, not a formality: `next` comes off the URL, so an unchecked value would
    // send a person who has JUST authenticated to an attacker's page — see utils/return-to.ts.
    void navigate(safeReturnTo(params.get("next")), { replace: true });
  };

  /** Set when the password was right and the account has two-factor on: the code step shows. */
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (values: FormData) => authApi.login(values.email, values.password, Boolean(values.rememberMe)),
    onSuccess: (data) => {
      if ("mfaRequired" in data) setMfaToken(data.mfaToken);
      else handleLoginSuccess(data);
    },
    onError: (error: any) => {
      if (isMaintenanceLockoutError(error)) return; // the api interceptor is already navigating to /maintenance
      // Inline only — SignInError is the one announcement (see the file header).
      setFailure(messageFor(error));
    }
  });

  /* The seal shows whichever local form is actually in play; the password mutation wins because
     the LDAP form is unmounted whenever the password one is showing, so the two can never be
     mid-flight at the same time. */
  const sealState = sealStateFor(ldapStatus, mutation.isPending, mutation.isSuccess, failure);

  /**
   * THE BARE ROOT DOMAIN IS NOT A WORKSPACE, so it must not render a workspace's sign-in page.
   *
   * On a multi-workspace deployment every organization lives at its own `<slug>.<root>`, and the
   * root itself belongs to none of them. The API resolves that request to `DEFAULT_ORG_SLUG` because
   * it has to resolve to something, which meant somebody typing the company domain without a
   * subdomain was shown one specific customer's logo, name and SSO buttons and invited to sign in.
   * The finder is the honest answer to "I know my email, not my workspace address".
   *
   * AFTER every hook, deliberately: an early return above `useState` would change the hook order
   * between the loading render and this one, which React treats as a different component.
   *
   * `apex` is false on every single-org and on-prem install — there the bare domain IS the one
   * workspace — so this branch is unreachable for them and nothing changes.
   */
  if (ssoMethods.data?.apex) return <Navigate to="/find-workspace" replace />;

  return (
    // Two panels at lg and up, one below it. The brand side is second in the DOM but painted first
    // via `order` so that on a narrow screen — where it's hidden anyway — the form is what a
    // keyboard or screen-reader user reaches first, with no skip-link needed.
    <div className="grid min-h-screen lg:grid-cols-2">
      {/* `bg-background` is OPAQUE here on purpose, and it is a fix rather than a default.
          `index.css` paints an app-wide ambient on `body::before` — a primary glow top-left and an
          ACCENT glow at 92% 10%. That amber lands precisely on this half of the screen, which was
          invisible while both halves were light and became obvious the moment the brand panel went
          dark: a warm cream corner butted against a cool near-black. Covering it here keeps the
          global ambient exactly as it is for every other page. */}
      <main className="relative flex items-center justify-center overflow-hidden bg-background px-4 py-10 sm:px-6 lg:order-2">
        <div className="pointer-events-none absolute inset-0 -z-10">
          {/* Below lg this half IS the page, so it keeps a visible pair of orbs. At lg and up only
              the faint cool wash survives, echoing the panel rather than competing with it. */}
          <div className="absolute -left-32 -top-32 h-96 w-96 rounded-full bg-primary/20 blur-3xl lg:opacity-40" />
          <div className="absolute -right-24 bottom-0 h-112 w-md rounded-full bg-info/20 blur-3xl lg:opacity-40" />
        </div>

        <div className="w-full max-w-md motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-500">
          {/* Borderless beside the brand panel — a card outline inside an already-split layout
              reads as a box within a box. It keeps its card treatment on small screens, where it
              IS the page. */}
          <Card className="border-border shadow-lg lg:border-transparent lg:bg-transparent lg:shadow-none">
            <CardContent className="pt-6 lg:px-0">
              <Link to="/" className="focus-ring mb-7 inline-flex items-center gap-3 rounded-md font-bold lg:hidden">
                {workspaceLogo ? (
                  <img src={workspaceLogo} alt={workspaceName} className="h-9 w-9 rounded-lg object-contain" />
                ) : (
                  <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-primary-foreground">T</span>
                )}
                {workspaceName}
              </Link>
              {/* Beside the brand panel (lg and up) the panel carries the product identity, so the
                  WORKSPACE mark goes here — where a company expects to see their own logo — only
                  when one is actually set. */}
              {workspaceLogo && (
                <img
                  src={workspaceLogo}
                  alt={workspaceName}
                  className="mb-6 hidden h-11 max-w-52 object-contain object-left lg:block"
                />
              )}
              <h1 className="text-2xl font-black tracking-tight">Welcome back</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Sign in to <span className="font-semibold text-foreground">{workspaceName}</span>
                <span aria-hidden> · </span>
                <span className="sr-only">, at </span>
                <span className="break-all">{window.location.host}</span>
              </p>

              <SsoFailureNotice />

              {ssoMethods.isLoading && <Skeleton className="mt-7 h-10 w-full" />}

              {ssoProviders.length > 0 && (
                /*
                  TWO ACROSS WHEN THERE ARE TWO OR MORE, one full-width row when there is one.
                  A column of full-width "Continue with ..." buttons is the shape most sign-in
                  pages default to, and with two providers it wastes a third of the panel's height
                  on two lines that say the same word twice. Side by side they read as a choice
                  between peers, which is what they are, and the provider mark is doing the
                  identifying rather than the repeated verb.

                  An odd last button spans both columns rather than sitting half-width beside a
                  gap — a lone 50% button under two others looks like a layout that broke.
                */
                <div className={`mt-7 grid gap-2.5 ${ssoProviders.length > 1 ? "grid-cols-2" : ""}`}>
                  {ssoProviders.map((provider, index) => {
                    const meta = SSO_PROVIDER_META[provider];
                    const compact = ssoProviders.length > 1;
                    const spansRow = compact && ssoProviders.length % 2 === 1 && index === ssoProviders.length - 1;
                    return (
                      <Button
                        key={provider}
                        asChild
                        variant="outline"
                        size="lg"
                        className={`justify-center gap-2.5 ${spansRow ? "col-span-2" : ""}`}
                      >
                        <a href={apiUrl(`/auth/sso/${meta.path}/start`)}>
                          <meta.Mark className="h-[18px] w-[18px] shrink-0" />
                          {/* The short name once there is more than one: at half width "Continue
                              with Microsoft" truncates to "Continue with Micro…", which identifies
                              the provider worse than the four-square logo already sitting next to
                              it. With a single provider there is room for the full sentence. */}
                          <span className="truncate">{compact ? meta.short : meta.label}</span>
                        </a>
                      </Button>
                    );
                  })}
                </div>
              )}

              {ssoProviders.length > 0 && (passwordEnabled || ldapEnabled) && (
                <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-wide text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  or
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}

              {bothLocalMethods && (
                /* A RADIO GROUP, not tabs (security audit #19): it was `role="tab"` with no tab
                   panels and no arrow keys — announced as one widget, operated as another. Choosing
                   one of two ways to sign in is a radio group: one tab stop, arrows move between the
                   options (lib/radio-group-keys.ts), and the choice is `aria-checked`. */
                <div
                  role="radiogroup"
                  aria-label="Sign-in method"
                  className={`grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 ${ssoProviders.length > 0 ? "" : "mt-7"}`}
                  onKeyDown={(event) => {
                    const index = radioIndexForKey(event.key, LOCAL_METHODS.findIndex((m) => m.id === localMethod), LOCAL_METHODS.length);
                    if (index === null) return;
                    event.preventDefault();
                    chooseLocalMethod(LOCAL_METHODS[index].id);
                    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
                  }}
                >
                  {LOCAL_METHODS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={localMethod === option.id}
                      // Roving tabindex: the group is ONE tab stop, on the chosen option.
                      tabIndex={localMethod === option.id ? 0 : -1}
                      onClick={() => chooseLocalMethod(option.id)}
                      className={`focus-ring inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-semibold transition-all duration-200 ${
                        localMethod === option.id
                          ? "bg-card text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <option.Mark className="h-4 w-4 shrink-0" aria-hidden />
                      {option.label}
                    </button>
                  ))}
                </div>
              )}

              {mfaToken && (
                <MfaCodeStep
                  mfaToken={mfaToken}
                  onSuccess={handleLoginSuccess}
                  onCancel={() => {
                    setMfaToken(null);
                    mutation.reset();
                  }}
                />
              )}
              {showPasswordForm && !mfaToken && (
                <Form {...form}>
                  <form
                    className={ssoProviders.length > 0 || bothLocalMethods ? "mt-4 grid gap-4" : "mt-7 grid gap-4"}
                    onSubmit={form.handleSubmit((values) => {
                      setFailure(undefined);
                      mutation.mutate(values);
                    })}
                  >
                    {failure && <SignInError message={failure} />}

                    <FormField
                      control={form.control}
                      name="email"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Email</FormLabel>
                          <div className="relative">
                            <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden />
                            <FormControl>
                              <Input className="pl-9" autoComplete="username" placeholder="you@company.com" {...field} />
                            </FormControl>
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="password"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Password</FormLabel>
                          <div className="relative">
                            <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden />
                            <FormControl>
                              <Input
                                className="pl-9 pr-10"
                                type={showPassword ? "text" : "password"}
                                autoComplete="current-password"
                                placeholder="••••••••"
                                {...field}
                                // Read from the event rather than tracked globally: the modifier
                                // can be toggled while another window has focus, so the only
                                // reliable moment to ask is a keystroke in this field. Spread
                                // first, then wrapped — react-hook-form's own onBlur marks the
                                // field touched and runs validation, so it must still fire.
                                onKeyUp={(event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState("CapsLock"))}
                                onBlur={() => {
                                  setCapsLock(false);
                                  field.onBlur();
                                }}
                              />
                            </FormControl>
                            <button
                              type="button"
                              onClick={() => setShowPassword((value) => !value)}
                              aria-label={showPassword ? "Hide password" : "Show password"}
                              className="focus-ring absolute right-2 top-2 grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                          </div>
                          {capsLock && <CapsLockHint />}
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="rememberMe"
                      render={({ field }) => (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <div className="flex items-center gap-2">
                            <Checkbox
                              id="rememberMe"
                              checked={Boolean(field.value)}
                              onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                            />
                            <Label htmlFor="rememberMe" className="font-normal text-muted-foreground">
                              Remember me
                            </Label>
                          </div>
                          <Link to="/forgot-password" className="focus-ring rounded font-semibold text-primary hover:underline">
                            Forgot password?
                          </Link>
                        </div>
                      )}
                    />

                    {/* The scanner is the submit control — see FingerprintSignIn.tsx for why it is
                        a real button rather than the status light it started as. */}
                    <FingerprintSignIn state={sealState} disabled={mutation.isPending} className="mt-1" />

                    <p className="mt-2 inline-flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                      Sessions auto-refresh in the background. Sign out from the avatar menu to clear devices.
                    </p>
                  </form>
                </Form>
              )}

              {showLdapForm && (
                /* Three layouts, because this block sits in three different places. Under the
                   picker it needs no heading of its own — the picker already named it. Under the
                   SSO buttons with no password form it needs the heading and a rule. Alone on the
                   page it needs neither. */
                <div className={bothLocalMethods ? "mt-4" : ssoProviders.length > 0 ? "mt-6 border-t border-border pt-6" : "mt-7"}>
                  {!bothLocalMethods && ssoProviders.length > 0 && (
                    <p className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <Network className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      Directory (LDAP) sign-in
                    </p>
                  )}
                  <LdapLoginForm onSuccess={handleLoginSuccess} onStatus={setLdapStatus} />
                </div>
              )}

              {!ssoMethods.isLoading && !passwordEnabled && ssoProviders.length === 0 && !ldapEnabled && (
                <p className="mt-7 rounded-lg bg-muted px-3 py-3 text-sm text-muted-foreground">
                  No sign-in method is currently configured for this workspace. Contact your administrator.
                </p>
              )}

              {/* The way OUT of the wrong workspace. Every workspace has its own subdomain, so a
                  person who has landed on the wrong one — or who followed a stale bookmark — sees a
                  sign-in form that will never accept them, with nothing else on the page to explain
                  why. This is deliberately at the bottom and quiet: it matters enormously to the
                  few people who need it and is noise to everyone who arrived correctly. */}
              <p className="mt-7 text-center text-sm text-muted-foreground">
                Not your workspace?{" "}
                {isStoreApp() ? (
                  <a href={STORE_APP_WORKSPACES} className="focus-ring rounded font-semibold text-primary hover:underline">
                    Change it
                  </a>
                ) : (
                  <Link to="/find-workspace" className="focus-ring rounded font-semibold text-primary hover:underline">
                    Find yours
                  </Link>
                )}
              </p>

              {/* Phone-only stand-in for the brand panel, which is `hidden` below lg. Three short
                  claims, not the panel's full copy — this sits under a form somebody is trying to
                  submit, not beside it. */}
              <ul className="mt-8 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground lg:hidden">
                {MOBILE_PROOF.map((item) => (
                  <li key={item.text} className="inline-flex items-center gap-1.5">
                    <item.icon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                    {item.text}
                  </li>
                ))}
              </ul>

              <p className="mt-6 text-center text-xs text-muted-foreground">
                <Link to="/" className="focus-ring inline-flex items-center gap-1 rounded font-semibold text-primary hover:underline">
                  <ArrowLeft className="h-3 w-3" aria-hidden />
                  New here? See what TimeSphere does
                </Link>
              </p>
            </CardContent>
          </Card>
        </div>
      </main>

      <AuthBrandPanel />
    </div>
  );
}

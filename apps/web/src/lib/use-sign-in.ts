/**
 * WHAT: everything the login page knows and does, without a line of layout: which sign-in methods the workspace has, the two forms, the
 * second step, and what happens after a sign-in. pages/Login.tsx draws it for the desktop, components/phone/signin/PhoneSignIn.tsx for the
 * phone design. The state stands above both, so what was typed is still there when a tablet is turned.
 */
import { zodResolver } from "@hookform/resolvers/zod";
import { phoneLookOf } from "@timesheet/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate, useSearchParams } from "react-router";
import { z } from "zod";
import type { SealState } from "../components/auth/FingerprintSignIn";
import { useMfaStep } from "../components/MfaCodeStep";
import { GoogleMark, LdapMark, MicrosoftMark, SamlMark } from "../components/ui/provider-marks";
import { toast } from "../components/ui/toaster";
import { authApi, brandingApi, brandingLogoUrl, isMaintenanceLockoutError, type LoginResponse } from "../services/api";
import { useAuthStore } from "../store/auth";
import { safeReturnTo } from "../utils/return-to";
import { isStoreApp } from "./pwa/install";
import { usePhoneKeyOffer, usePhoneKeySignIn } from "./use-phone-key-sign-in";

// LDAP has no entry here — it's a direct bind, not a redirect, so it gets its own inline form
// (LdapLoginForm in pages/Login.tsx) instead of a "Continue with…" button.
export const SSO_PROVIDER_META = {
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

/** Turns whatever the API returned into something a person can act on. */
function messageFor(error: any): string {
  return error?.response?.data?.message ?? "Unable to sign in. Check your credentials, or ask an admin whether the account is active.";
}

/** The two local sign-in methods the radio group switches between, in display order. */
export const LOCAL_METHODS = [
  { id: "password", label: "Password", Mark: Lock },
  { id: "ldap", label: "Directory", Mark: LdapMark }
] as const;

/**
 * Which state the fingerprint sensor should show.
 * The order IS the precedence. Each of the two forms has its own: only one of them is ever on screen.
 */
function sealStateFor(isPending: boolean, isSuccess: boolean, failure: string | undefined): SealState {
  if (isPending) return "scanning";
  if (isSuccess) return "success";
  if (failure) return "error";
  return "idle";
}

/** Signing in with the company directory. */
function useLdapSignIn(onSuccess: (data: LoginResponse) => void) {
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

  return {
    form,
    failure,
    seal: sealStateFor(mutation.isPending, mutation.isSuccess, failure),
    pending: mutation.isPending,
    submit: form.handleSubmit((values) => {
      setFailure(undefined);
      mutation.mutate(values);
    }),
    clear: () => {
      form.reset();
      setFailure(undefined);
      mutation.reset();
    }
  };
}
export type LdapSignIn = ReturnType<typeof useLdapSignIn>;

export function useSignIn() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const setSession = useAuthStore((s) => s.setSession);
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
  const apex = ssoMethods.data?.apex === true;
  const passwordEnabled = ssoMethods.data?.passwordEnabled ?? true;
  const allProviders = ssoMethods.data?.providers ?? [];
  // LDAP is a direct bind, not a redirect, so it's rendered as its own inline form (below)
  // rather than joining the "Continue with…" button list.
  const ssoProviders = allProviders.filter((p): p is "GOOGLE" | "MICROSOFT" | "SAML" => p !== "LDAP");
  const ldapEnabled = allProviders.includes("LDAP");
  // The phone app has no way back from a provider's page yet, so it does not offer a button that ends nowhere.
  const ssoHidden = isStoreApp() && ssoProviders.length > 0;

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
  /* Clearing BOTH failure states matters: the seal and the inline error belong to whichever form is
     on screen, and a person who switches methods after a rejected password would otherwise land on
     the directory form already showing a red fingerprint for an attempt they have not made here. */
  const chooseLocalMethod = (method: "password" | "ldap") => {
    // Pressing the one that is chosen must not empty its form, or free its button while the directory is still being asked.
    if (method === localMethod) return;
    setLocalMethod(method);
    ldap.clear();
    setFailure(undefined);
  };

  const handleLoginSuccess = (data: LoginResponse) => {
    setSession(data.user, data.accessToken);
    // The phone design's Home greets by name itself, and this would lie over it.
    const greeted = phoneLookOf(data.user.phoneDesign, data.user.appearance?.look) !== null && matchMedia("(max-width: 1023.98px)").matches;
    if (!greeted) {
      toast.success(`Welcome back, ${data.user.name?.split(" ")[0] ?? "there"}!`, {
        description: "Your secure session is active."
      });
    }
    // Back to whatever they were trying to reach, not always the dashboard. `safeReturnTo` is an
    // open-redirect guard, not a formality: `next` comes off the URL, so an unchecked value would
    // send a person who has JUST authenticated to an attacker's page — see utils/return-to.ts.
    void navigate(safeReturnTo(params.get("next")), { replace: true });
  };

  const ldap = useLdapSignIn(handleLoginSuccess);
  const phoneKey = usePhoneKeySignIn({ allowed: passwordEnabled, rememberMe: () => Boolean(form.getValues("rememberMe")), onSuccess: handleLoginSuccess });
  // In the phone app only: anywhere else it goes on at once.
  const offer = usePhoneKeyOffer(handleLoginSuccess);

  /** Set when the password was right and the account has two-factor on: the code step shows. */
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (values: FormData) => authApi.login(values.email, values.password, Boolean(values.rememberMe)),
    onSuccess: async (data, { password }) => {
      if ("mfaRequired" in data) {
        setMfaToken(data.mfaToken);
        return;
      }
      // Waited for, so that the button stays busy and a second tap makes no second session.
      await offer.ask(password, data);
    },
    onError: (error: any) => {
      if (isMaintenanceLockoutError(error)) return; // the api interceptor is already navigating to /maintenance
      // Inline only — SignInError is the one announcement (see the file header).
      setFailure(messageFor(error));
    }
  });

  const mfa = useMfaStep({
    mfaToken,
    onSuccess: handleLoginSuccess,
    onCancel: () => {
      setMfaToken(null);
      mutation.reset();
    }
  });

  return {
    apex,
    methodsLoading: ssoMethods.isLoading,
    workspaceLogo,
    workspaceName,
    ssoProviders: ssoHidden ? [] : ssoProviders,
    /** Company sign-in is on, but this is the phone app, which cannot do it. */
    ssoHidden,
    passwordEnabled,
    ldapEnabled,
    bothLocalMethods,
    localMethod,
    chooseLocalMethod,
    showPasswordForm,
    showLdapForm,
    form,
    failure,
    pending: mutation.isPending,
    seal: sealStateFor(mutation.isPending, mutation.isSuccess, failure),
    submit: form.handleSubmit((values) => {
      setFailure(undefined);
      mutation.mutate(values);
    }),
    ldap,
    mfa,
    phoneKey,
    offer: offer.view
  };
}
export type SignIn = ReturnType<typeof useSignIn>;

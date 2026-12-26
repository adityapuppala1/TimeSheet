/**
 * WHAT: /joining#<token>. The joiner's private page, phone first. No account and no session, so it lives outside /app.
 * The token is read once, sent in a header, and removed from the address bar at once; nothing is kept in the browser.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { HR_JOINING_TOKEN_PATTERN, type HrPublicJoining } from "@timesheet/shared";
import { PortalBody } from "../components/joining/portal/PortalBody";
import { HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { accentScope } from "../lib/careers-accent";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { brandingLogoUrl } from "../services/api";
import { careersApi } from "../services/careers-api";
import { joiningLinkApi } from "../services/joining-link-api";

// The server's own words, so a malformed link reads like any other that does not work.
const GONE = "This link does not work any more. Open the newest email from us. If you have joined already, sign in with your work account.";
const NO_TOKEN = "Open this page from the link in the email we sent you.";

function Shell({ company, accent, children }: Readonly<{ company?: string; accent?: string | null; children: ReactNode }>) {
  const branding = useQuery({ queryKey: ["careers", "branding"], queryFn: careersApi.branding, retry: false, staleTime: Infinity });
  const logo = brandingLogoUrl(branding.data);
  const name = company?.trim() || branding.data?.displayName?.trim() || branding.data?.workspaceName?.trim() || "Joining";
  const scope = accentScope(accent);
  useEffect(() => {
    const before = document.title;
    document.title = name === "Joining" ? name : `Joining · ${name}`;
    return () => {
      document.title = before;
    };
  }, [name]);
  return (
    <main className={`min-h-screen bg-background text-foreground ${scope.className}`} style={scope.style}>
      <div className="mx-auto grid w-full max-w-xl grid-cols-1 gap-4 p-4 sm:p-6">
        <header className="flex min-w-0 items-center gap-3 border-b border-border pb-3">
          {logo ? (
            <img src={logo} alt="" className="h-9 w-9 rounded-md object-contain" />
          ) : (
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary font-bold text-primary-foreground">{Array.from(name)[0].toUpperCase()}</span>
          )}
          <b className="min-w-0 flex-1 break-words">{name}</b>
        </header>
        {children}
      </div>
    </main>
  );
}

/** The token from the address, kept in memory only; the address is cleaned straight away. */
function useJoiningToken(): string {
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(() => hash.slice(1));
  if (hash.length > 1 && hash.slice(1) !== token) setToken(hash.slice(1));
  useEffect(() => {
    if (hash) runInBackground(Promise.resolve(navigate(pathname, { replace: true })));
  }, [hash, pathname, navigate]);
  return token;
}

export function JoiningLinkPage() {
  const token = useJoiningToken();
  const qc = useQueryClient();
  const usable = HR_JOINING_TOKEN_PATTERN.test(token);
  const page = useQuery({ queryKey: ["joining-link", token], queryFn: () => joiningLinkApi.get(token), enabled: usable, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 0 });
  const set = useCallback((next: HrPublicJoining) => qc.setQueryData(["joining-link", token], next), [qc, token]);
  const data = page.data;
  const missing = errorStatus(page.error) === 404;
  const closed = !usable || (missing && !data);
  return (
    <Shell company={data?.company} accent={data?.accent}>
      {page.isLoading && <Skeleton className="h-96 w-full" aria-label="Loading your joining page" />}
      {closed && (
        <div className={HR_CARD_CLASS}>
          <h1 className="text-lg font-bold">{token ? "This link has ended" : "Open your link again"}</h1>
          <p role="alert" className="text-sm">{token ? serverMessage(page.error, GONE) : NO_TOKEN}</p>
        </div>
      )}
      {!closed && page.isError && !data && (
        <div className={HR_CARD_CLASS}>
          <p role="alert" className="text-sm">{serverMessage(page.error, "The page could not be loaded.")}</p>
          <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => runInBackground(page.refetch())}>Try again</Button>
        </div>
      )}
      {usable && data && <PortalBody token={token} data={data} set={set} reload={() => page.refetch()} />}
    </Shell>
  );
}

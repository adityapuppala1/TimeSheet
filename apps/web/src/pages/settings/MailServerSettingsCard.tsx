/**
 * WHAT: the "Mail server" tab in Workspace Settings — configure outbound SMTP (host/port/user/
 * password/from-address) from the UI instead of only via apps/api/.env, with a live "test
 * connection" check and a transport-status banner.
 * WHY split into its own file: same reasoning as `ChatIntegrationsSettingsCard.tsx`'s and
 * `SecurityDevOpsSettingsCard.tsx`'s header comments — each settings domain gets its own file
 * once `WorkspaceSettings.tsx` has enough tabs.
 * WHY a saved password is never round-tripped: same write-only-secret convention as
 * `EmailIntakeSettingsCard`'s IMAP password — GET only ever returns `passwordSet: boolean`.
 * WHO calls the backing API: `controllers/settings.controller.ts`'s `/mail*` routes.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, PlugZap, Save, ServerCog } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { SmtpMark } from "../../components/ui/connector-marks";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { useAreaPoll } from "../../components/settings/settings-area";
import { settingsApi } from "../../services/api";
import { runInBackground } from "../../lib/run-in-background";

interface Draft {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  fromAddress: string;
  maxConnections: number;
  maxMessagesPerWindow: number;
  rateWindowMs: number;
}

export function MailServerSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings", "mail"], queryFn: settingsApi.getMail });
  const refetchInterval = useAreaPoll(30_000);
  const status = useQuery({ queryKey: ["settings", "mail", "transport-status"], queryFn: settingsApi.getMailTransportStatus, refetchInterval });

  const [draft, setDraft] = useState<Draft | null>(null);

  /**
   * Seed the form ONCE, on first load.
   *
   * This previously re-seeded on every change to `settings.data`, which meant every unsaved edit
   * was discarded by any background refetch — and React Query refetches on window focus by
   * default. Configuring SMTP is precisely the task where that hurts: the host, port and username
   * are being copied from the mail provider's own settings page in another window, so switching
   * tabs to fetch the next value silently wiped the previous one.
   *
   * Re-seeding after a successful save is handled in the mutation, where the server's stored
   * values are the right thing to show.
   */
  const hydrated = useRef(false);
  useEffect(() => {
    if (!settings.data || hydrated.current) return;
    hydrated.current = true;
    setDraft({
      host: settings.data.host ?? "",
      port: settings.data.port,
      secure: settings.data.secure,
      user: settings.data.user ?? "",
      // Never seeded from the server — the API does not return it, and pre-filling a password box
      // with anything invites saving a placeholder over a working credential.
      password: "",
      fromAddress: settings.data.fromAddress ?? "",
      maxConnections: settings.data.maxConnections,
      maxMessagesPerWindow: settings.data.maxMessagesPerWindow,
      rateWindowMs: settings.data.rateWindowMs
    });
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () =>
      settingsApi.updateMail({
        host: draft!.host || null,
        port: draft!.port,
        secure: draft!.secure,
        user: draft!.user || null,
        password: draft!.password || undefined,
        fromAddress: draft!.fromAddress || null,
        maxConnections: draft!.maxConnections,
        maxMessagesPerWindow: draft!.maxMessagesPerWindow,
        rateWindowMs: draft!.rateWindowMs
      }),
    onSuccess: () => {
      toast.success("Saved");
      setDraft((d) => (d ? { ...d, password: "" } : d));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "mail"] }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "mail", "transport-status"] }));
    },
    onError: (err: any) => toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." })
  });

  const testConnection = useMutation({
    mutationFn: () =>
      settingsApi.testMailConnection(
        draft
          ? { host: draft.host || undefined, port: draft.port, secure: draft.secure, user: draft.user || undefined, password: draft.password || undefined }
          : undefined
      ),
    onSuccess: (res) => {
      if (res.ok) toast.success("Connection succeeded", { description: res.message });
      else toast.error("Connection failed", { description: res.message });
    },
    onError: (err: any) => toast.error("Could not test connection", { description: err?.response?.data?.message ?? "Try again." })
  });

  return (
    <div className="grid gap-5">
      <TransportStatusBanner status={status.data} loading={status.isLoading} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            {/* SMTP's own mark rather than the generic mail glyph — this workspace also has an
                IMAP intake card, and two identical envelopes for "mail out" and "mail in" is
                exactly the ambiguity the marks exist to remove. */}
            <SmtpMark className="h-4 w-4 text-primary" />
            SMTP connection
          </CardTitle>
          <CardDescription>
            Configure outbound email here to override <code>apps/api/.env</code>'s <code>SMTP_*</code> vars — leave everything blank to keep
            using the .env values (useful for a self-hosted deployment that manages secrets outside the app).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {settings.isLoading || !draft ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>SMTP host</Label>
                  <Input value={draft.host} disabled={readOnly} onChange={(e) => setDraft({ ...draft, host: e.target.value })} placeholder="smtp.gmail.com" />
                </div>
                <div className="grid gap-1.5">
                  <Label>Port</Label>
                  <Input
                    type="number"
                    value={draft.port}
                    disabled={readOnly}
                    onChange={(e) => setDraft({ ...draft, port: Number(e.target.value) || 587 })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Username</Label>
                  <Input value={draft.user} disabled={readOnly} onChange={(e) => setDraft({ ...draft, user: e.target.value })} placeholder="you@yourdomain.com" />
                </div>
                <div className="grid gap-1.5">
                  <Label>Password {settings.data?.passwordSet && <span className="font-normal text-muted-foreground">(saved — leave blank to keep)</span>}</Label>
                  <Input
                    type="password"
                    value={draft.password}
                    disabled={readOnly}
                    onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                    placeholder={settings.data?.passwordSet ? "••••••••" : "App password or SMTP password"}
                  />
                </div>
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label>From address</Label>
                  <Input
                    value={draft.fromAddress}
                    disabled={readOnly}
                    onChange={(e) => setDraft({ ...draft, fromAddress: e.target.value })}
                    placeholder='TimeSphere <no-reply@yourdomain.com>'
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-md border border-border px-3 py-2.5">
                <div>
                  <p className="text-sm font-medium">Use TLS (port 465)</p>
                  <p className="text-xs text-muted-foreground">Off for STARTTLS on port 587 (most providers, including Gmail) — on for implicit TLS on 465.</p>
                </div>
                <Switch checked={draft.secure} onCheckedChange={(value) => setDraft({ ...draft, secure: value })} disabled={readOnly} />
              </div>

              {/*
                THE THROTTLE. Before it existed, every send opened its own SMTP connection and
                fired immediately, and notifications are dispatched detached - so a bulk approval
                of twenty timesheets, or the daily reminder sweep across a fifty-person workspace,
                opened that many simultaneous connections in one tick. Office 365 permits three.
                That is where the "frequent rate limits" came from, and it was self-inflicted.

                Surfaced as settings rather than constants because the right numbers depend
                entirely on the relay: a dedicated one is entitled to go much faster, a shared
                mailbox needs to go slower, and guessing wrong costs a rejected send.
              */}
              <div className="grid gap-3 rounded-md border border-border p-3">
                <div>
                  <p className="text-sm font-medium">Sending rate</p>
                  <p className="text-xs text-muted-foreground">
                    How fast this workspace is allowed to hand messages to the relay. Anything over the limit waits its
                    turn instead of being rejected, and a send the provider still refuses is retried automatically for
                    about half an hour before it is given up on. Defaults sit under Office 365's 30-per-minute and
                    three-connection caps.
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-max-connections">Simultaneous connections</Label>
                    <Input
                      id="mail-max-connections"
                      type="number"
                      min={1}
                      max={20}
                      value={draft.maxConnections}
                      disabled={readOnly}
                      onChange={(e) => setDraft({ ...draft, maxConnections: Number(e.target.value) || 1 })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-max-messages">Messages per window</Label>
                    <Input
                      id="mail-max-messages"
                      type="number"
                      min={1}
                      max={5000}
                      value={draft.maxMessagesPerWindow}
                      disabled={readOnly}
                      onChange={(e) => setDraft({ ...draft, maxMessagesPerWindow: Number(e.target.value) || 1 })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-rate-window">Window (seconds)</Label>
                    <Input
                      id="mail-rate-window"
                      type="number"
                      min={1}
                      max={3600}
                      // Stored in milliseconds because that is what nodemailer's rateDelta takes;
                      // shown in seconds because nobody thinks about a sending rate in ms.
                      value={Math.round(draft.rateWindowMs / 1000)}
                      disabled={readOnly}
                      onChange={(e) => setDraft({ ...draft, rateWindowMs: (Number(e.target.value) || 1) * 1000 })}
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Currently: at most <strong>{draft.maxMessagesPerWindow}</strong> message
                  {draft.maxMessagesPerWindow === 1 ? "" : "s"} every <strong>{Math.round(draft.rateWindowMs / 1000)}s</strong>, over up to{" "}
                  <strong>{draft.maxConnections}</strong> connection{draft.maxConnections === 1 ? "" : "s"}.
                </p>
              </div>

              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => save.mutate()} disabled={save.isPending}>
                    {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Save
                  </Button>
                  <Button variant="outline" onClick={() => testConnection.mutate()} disabled={testConnection.isPending || !draft.host}>
                    {testConnection.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}Test connection
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function TransportStatusBanner({ status, loading }: { status?: import("../../services/api").MailTransportStatus; loading: boolean }) {
  if (loading || !status) return null;

  if (!status.configured) {
    return (
      <Alert variant="destructive">
        <AlertCircle />
        <AlertTitle>No SMTP configured anywhere — emails will NOT be delivered</AlertTitle>
        <AlertDescription>
          Neither this page nor <code>apps/api/.env</code> has SMTP credentials set. Fill in the form below, or set{" "}
          <code>SMTP_HOST</code>/<code>SMTP_PORT</code>/<code>SMTP_USER</code>/<code>SMTP_PASS</code> in <code>apps/api/.env</code> and restart.
        </AlertDescription>
      </Alert>
    );
  }

  if (status.verified === false) {
    return (
      <Alert variant="destructive">
        <AlertCircle />
        <AlertTitle>SMTP transport reachable but verification failed</AlertTitle>
        <AlertDescription>
          <p>
            Connected to <strong>{status.host}:{status.port}</strong> (secure: {String(status.secure)}, user: {status.user ?? "—"}, source:{" "}
            <Badge variant="muted">{status.configSource}</Badge>) but authentication or TLS negotiation failed:
          </p>
          <p className="mt-2 rounded-md bg-background/40 p-2 font-mono text-xs">{status.verifyError}</p>
        </AlertDescription>
      </Alert>
    );
  }

  if (status.fromIssues.length > 0) {
    return (
      <Alert variant="warning">
        <AlertCircle />
        <AlertTitle>SMTP works but the From address will likely be dropped or marked as spam</AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {status.fromIssues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="success">
      <ServerCog />
      <AlertTitle>SMTP transport verified</AlertTitle>
      <AlertDescription>
        Sending via <strong>{status.host}:{status.port}</strong> as <strong>{status.from}</strong> — source: <Badge variant="info">{status.configSource}</Badge>
      </AlertDescription>
    </Alert>
  );
}

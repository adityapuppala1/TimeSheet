/** WHAT: Workspace settings, Email channels tab: may people in this workspace get notifications on their devices? */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PushSettingsInput } from "@timesheet/shared";
import { Smartphone } from "lucide-react";
import { runInBackground } from "../../lib/run-in-background";
import { sayError } from "../../lib/buddy/errors";
import { PUSH_KEY, PUSH_SETTINGS_KEY, pushApi } from "../../services/push-api";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { usePushWork } from "./use-push-work";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function PushSettingsCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: PUSH_SETTINGS_KEY, queryFn: pushApi.settings, retry: false });
  const { busy, run } = usePushWork();
  const save = (change: PushSettingsInput) =>
    run(async () => {
      queryClient.setQueryData(PUSH_SETTINGS_KEY, await pushApi.saveSettings(change));
      await queryClient.invalidateQueries({ queryKey: PUSH_KEY, exact: true });
    });
  const view = query.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Smartphone className="h-4 w-4 text-primary" aria-hidden="true" />
          Notifications on devices
        </CardTitle>
        <CardDescription>People switch them on for each phone or computer, in their profile. They say that there is news, never a message, a salary or the reason for a leave.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {query.isLoading && <Skeleton className="h-11 w-full" />}
        {query.isError && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            <p>{sayError(query.error, "This setting could not be loaded.")}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>Try again</Button>
          </div>
        )}
        {view?.server.problem && (
          <Alert variant="warning">
            <AlertTitle>The server is not set up for this</AlertTitle>
            <AlertDescription>{view.server.problem}</AlertDescription>
          </Alert>
        )}
        {view && (
          <label className="flex min-h-[52px] cursor-pointer items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Allow notifications on devices</span>
              <span className="block text-sm text-muted-foreground">
                {view.devices === 0 ? "Nobody has a device yet." : `${count(view.devices, "device", "devices")} of ${count(view.people, "person", "people")}.`} They travel through Google, Apple, Mozilla or Microsoft, encrypted.
              </span>
            </span>
            {/* Not disabled while it saves, which would drop the focus to the page. */}
            <Switch checked={view.enabled} disabled={!view.enabled && !view.server.ready && !busy} aria-disabled={busy} onCheckedChange={(on) => !busy && save({ enabled: on })} aria-label="Allow notifications on devices" />
          </label>
        )}
        {/* undefined: a server from before this choice. */}
        {view?.decideAllowed !== undefined && (
          <label className="flex min-h-[52px] cursor-pointer items-center gap-3 border-t border-border pt-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Allow deciding from notifications</span>
              <span className="block text-sm text-muted-foreground">
                Approvers can then choose, each for themselves, that a notification says who asks for what and has a button to approve it, also on a locked phone. For leave, work from home, comp-off, overtime, attendance corrections and timesheets. Switching this off ends every button already sent.
              </span>
            </span>
            <Switch checked={view.decideAllowed} aria-disabled={busy} onCheckedChange={(on) => !busy && save({ decideAllowed: on })} aria-label="Allow deciding from notifications" />
          </label>
        )}
      </CardContent>
    </Card>
  );
}

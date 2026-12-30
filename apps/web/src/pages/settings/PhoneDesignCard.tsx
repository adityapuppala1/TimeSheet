/** WHAT: Workspace settings, Branding tab: the new design of the phone screens, on or off, and which look people get. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PhoneDesign } from "@timesheet/shared";
import { Palette } from "lucide-react";
import { useRef, useState } from "react";
import { LookPicker } from "../../components/settings/LookPicker";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { sayError } from "../../lib/buddy/errors";
import { runInBackground } from "../../lib/run-in-background";
import { brandingApi } from "../../services/api";
import { useAuthStore } from "../../store/auth";

const KEY = ["branding", "phone-design"];

export function PhoneDesignCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: brandingApi.phoneDesign, retry: false });
  const [busy, setBusy] = useState(false);
  // `busy` is drawn a moment later. The second press of a double click can come before that.
  const working = useRef(false);
  const design = query.data;

  const save = (change: Partial<PhoneDesign>) => {
    if (!design || working.current) return;
    working.current = true;
    setBusy(true);
    runInBackground(
      brandingApi
        .savePhoneDesign({ ...design, ...change })
        .then((saved) => {
          queryClient.setQueryData(KEY, saved);
          // This person's own screen follows at once. Everybody else's does the next time they open the app.
          const { user, setUser } = useAuthStore.getState();
          if (user) setUser({ ...user, phoneDesign: saved });
        })
        .catch((error: unknown) => toast.error(sayError(error, "The phone design could not be saved.")))
        .finally(() => {
          working.current = false;
          setBusy(false);
        })
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Palette className="h-4 w-4 text-primary" aria-hidden="true" />
          Phone design
        </CardTitle>
        <CardDescription>The new design for phones and tablets. It is still being built: so far it changes colours, letters, corners and icons. Computers stay as they are.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {query.isLoading && <Skeleton className="h-11 w-full" />}
        {query.isError && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            <p>{sayError(query.error, "This setting could not be loaded.")}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>Try again</Button>
          </div>
        )}
        {design && (
          <>
            <label className="flex min-h-[52px] cursor-pointer items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">New phone design</span>
                <span className="block text-sm text-muted-foreground">Everybody in the workspace gets it the next time they open the app.</span>
              </span>
              {/* Not disabled while it saves, which would drop the focus to the page. */}
              <Switch checked={design.enabled} aria-disabled={busy} onCheckedChange={(enabled) => save({ enabled })} aria-label="New phone design" />
            </label>
            {design.enabled && (
              <>
                <LookPicker label={design.fixed ? "Look for everybody" : "Look people start with"} value={design.look} busy={busy} onChange={(look) => save({ look })} />
                <label className="flex min-h-[52px] cursor-pointer items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">Same look for everybody</span>
                    <span className="block text-sm text-muted-foreground">Off: each person can choose in their profile.</span>
                  </span>
                  <Switch checked={design.fixed} aria-disabled={busy} onCheckedChange={(fixed) => save({ fixed })} aria-label="Same look for everybody" />
                </label>
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

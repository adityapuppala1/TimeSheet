/**
 * WHAT: Profile, "Home-screen widget": whether the person's day may stand on this phone's home screen, what exactly is shown, and the button that adds the widget.
 * WHO renders this: pages/Profile.tsx. Only in the Android app; elsewhere there is no such row.
 */
import { useQueryClient } from "@tanstack/react-query";
import { LayoutGrid } from "lucide-react";
import { useId, useState } from "react";
import { chooseHomeWidget, hasHomeWidget, homeWidget, useWantsHomeWidget } from "../../../lib/home-widget";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { Button } from "../../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../ui/card";
import { Switch } from "../../ui/switch";
import { SettingSheet } from "../self/SettingSheet";
import { HOME_WIDGET_KEY, useHomeWidgetState } from "./HomeWidgetSync";

const BY_HAND = "Hold an empty place on your home screen, choose Widgets, then TimeSphere.";

export function HomeWidgetRow() {
  const userId = useAuthStore((s) => s.user?.id);
  if (!userId || !hasHomeWidget()) return null;
  return (
    <SettingSheet icon={LayoutGrid} title="Home-screen widget" text="Your day on this phone's home screen" anchor="#widget">
      <Card id="widget" className="scroll-mt-20">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <LayoutGrid className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <CardTitle>Home-screen widget</CardTitle>
              <CardDescription>Your day at a glance, and a button that opens the app where you punch in.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4">
          <Choice userId={userId} />
        </CardContent>
      </Card>
    </SettingSheet>
  );
}

function Choice({ userId }: Readonly<{ userId: string }>) {
  const hint = useId();
  const queryClient = useQueryClient();
  const on = useWantsHomeWidget(userId);
  const { data: state } = useHomeWidgetState();
  const [byHand, setByHand] = useState(false);
  const add = async () => {
    setByHand(!(await homeWidget.add()));
    await queryClient.invalidateQueries({ queryKey: HOME_WIDGET_KEY });
  };
  return (
    <>
      <label className="flex min-h-[52px] cursor-pointer items-center gap-3 py-1">
        <span className="min-w-0 flex-1 text-sm font-medium">Show my day on the home screen</span>
        <Switch checked={on} onCheckedChange={(next) => chooseHomeWidget(userId, next)} aria-label="Show my day on the home screen" aria-describedby={hint} />
      </label>
      <div id={hint} className="grid gap-2 text-sm text-muted-foreground">
        <p>It shows today&apos;s shift or that you are off, when you punched in or out, and the days you have left of up to three kinds of leave, with their names.</p>
        <p>Everybody who sees your home screen can read it. Your name, your workspace&apos;s address and the reason for a day off are never there.</p>
        <p>It goes when the day is over, when you sign out, and when you switch this off. Closing the app alone does not remove it.</p>
      </div>
      {on && state && !state.placed && (
        <div className="grid justify-items-start gap-2 border-t border-border pt-4">
          <p className="text-sm">The widget is not on your home screen yet.{state.canAdd ? "" : ` ${BY_HAND}`}</p>
          {state.canAdd && <Button type="button" className="min-h-[44px]" onClick={() => runInBackground(add())}>Add the widget</Button>}
          {byHand && <p role="status" className="text-sm text-muted-foreground">Your phone did not ask. {BY_HAND}</p>}
        </div>
      )}
      {on && state?.placed && <p role="status" className="border-t border-border pt-4 text-sm">The widget is on your home screen. It follows what you do in this app. A punch made elsewhere shows when you open the app again.</p>}
    </>
  );
}

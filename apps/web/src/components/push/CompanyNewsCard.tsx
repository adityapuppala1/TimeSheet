/** WHAT: Workspace settings, Email channels tab: which notices TimeSphere makes by itself. A server from before this has none, and then there is no card. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { COMPANY_NEWS_WORDS, companyNewsKinds, type PushSettingsInput } from "@timesheet/shared";
import { PartyPopper } from "lucide-react";
import { PUSH_SETTINGS_KEY, pushApi } from "../../services/push-api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Switch } from "../ui/switch";
import { usePushWork } from "./use-push-work";

export function CompanyNewsCard() {
  const queryClient = useQueryClient();
  // The same answer as the card above it, which also shows when it can't be loaded.
  const news = useQuery({ queryKey: PUSH_SETTINGS_KEY, queryFn: pushApi.settings, retry: false }).data?.news;
  const { busy, run } = usePushWork();
  const save = (change: PushSettingsInput) => run(async () => {
      queryClient.setQueryData(PUSH_SETTINGS_KEY, await pushApi.saveSettings(change));
    });
  if (!news) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <PartyPopper className="h-4 w-4 text-primary" aria-hidden="true" />
          Company news
        </CardTitle>
        <CardDescription>Told in the morning, in the app and on people's devices, never by email. Birthdays and work anniversaries need Celebrations, and leave out everybody who chose not to be shown there.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-x-8 sm:grid-cols-2">
        {companyNewsKinds.map((kind) => {
          const { title, help } = COMPANY_NEWS_WORDS[kind];
          return (
            <label key={kind} className="flex min-h-[52px] cursor-pointer items-center gap-3 border-t border-border py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{title}</span>
                <span className="block text-sm text-muted-foreground">{help}</span>
              </span>
              {/* Not disabled while it saves, which would drop the focus to the page. */}
              <Switch checked={news[kind]} aria-disabled={busy} onCheckedChange={(on) => !busy && save({ [kind]: on })} aria-label={title} />
            </label>
          );
        })}
      </CardContent>
    </Card>
  );
}

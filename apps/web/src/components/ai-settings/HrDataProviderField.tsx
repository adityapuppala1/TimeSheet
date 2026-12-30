/** "HR data uses": the one provider HR data may go to. With one chosen, HR AI stops when it fails; nothing falls back to another. */
import { useId } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { resolveProviderLabel, type GlobalAISettings } from "@timesheet/shared";
import { AlertTriangle } from "lucide-react";
import { settingsApi, type AIProviderConfigRow } from "../../services/api";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { toast } from "../ui/toaster";

const SAME = "same";
const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
const nameOf = (row: AIProviderConfigRow) => row.label?.trim() || resolveProviderLabel(row.provider, row.baseUrl);
/** Two rows can have the same name, so the model is shown too. */
const optionOf = (row: AIProviderConfigRow) => `${nameOf(row)} (${row.model})`;

export function HrDataProviderField({ rows, chosenId, readOnly }: { rows: readonly AIProviderConfigRow[]; chosenId: string | null; readOnly: boolean }) {
  const id = useId();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: settingsApi.setHrDataProvider,
    onSuccess: ({ hrDataProviderId }) => {
      queryClient.setQueryData<GlobalAISettings>(["settings", "ai"], (old) => old && { ...old, hrDataProviderId });
      toast.success("Saved");
    },
    onError: (error) => toast.error("Could not save", { description: serverMessage(error, "Try again.") })
  });
  const chosen = rows.find((r) => r.id === chosenId);
  const stopped = chosenId !== null && !chosen?.enabled;
  // Switched-off providers cannot be chosen; the chosen one stays listed so the box is never blank.
  const options = rows.filter((r) => r.enabled || r.id === chosenId);
  return (
    <div className="grid gap-2 rounded-lg border border-border p-4">
      <Label htmlFor={id}>HR data uses</Label>
      <Select value={chosenId ?? SAME} disabled={readOnly || save.isPending} onValueChange={(value) => save.mutate(value === SAME ? null : value)}>
        <SelectTrigger id={id} aria-describedby={`${id}-hint`} className="min-h-[44px] w-full sm:max-w-md">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={SAME}>Same as the rest</SelectItem>
          {options.map((row) => (
            <SelectItem key={row.id} value={row.id}>{optionOf(row)}</SelectItem>
          ))}
          {chosenId !== null && !chosen && <SelectItem value={chosenId}>A provider that was removed</SelectItem>}
        </SelectContent>
      </Select>
      <p id={`${id}-hint`} className="text-xs leading-5 text-muted-foreground">
        Covers hiring, onboarding, policies, performance, leave, attendance, celebrations and HR reports, AI help in Buddy Chat, and Ask AI and agents once they have read HR data. With a provider chosen
        here, those features never send HR data to another one: if it does not answer, they stop and say so. One exception: what somebody types into Ask AI goes to the usual
        provider until HR data has been looked up in that conversation.
      </p>
      {stopped && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>AI for HR data is stopped</AlertTitle>
          <AlertDescription>The chosen provider is switched off or removed. Switch it on, or choose another one here.</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

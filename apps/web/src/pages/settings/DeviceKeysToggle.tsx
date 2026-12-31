/** The workspace's switch for "Sign in with fingerprint or face", beside the other sign-in methods (SsoSettingsCard.tsx). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ToggleRow } from "../../components/settings/settings-sections";
import { toast } from "../../components/ui/toaster";
import { deviceKeysApi } from "../../services/device-keys-api";

const KEY = ["auth", "device-keys", "settings"];

export function DeviceKeysToggle({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: KEY, queryFn: deviceKeysApi.settings, retry: false });
  const save = useMutation({
    mutationFn: deviceKeysApi.saveSettings,
    onSuccess: (saved) => {
      queryClient.setQueryData(KEY, saved);
      toast.success(saved.enabled ? "Fingerprint and face sign-in is on" : "Fingerprint and face sign-in is off");
    },
    onError: () => toast.error("Could not save. Try again.")
  });
  if (!settings.data) return null;
  return (
    <ToggleRow
      label="Allow fingerprint or face sign-in in the phone app"
      hint="Each person switches it on for their own phone, after entering their password. The password is not saved, and no fingerprint or face reaches TimeSphere. Switched off, everyone signs in with their password again."
      checked={settings.data.enabled}
      disabled={readOnly || save.isPending}
      onChange={(enabled) => save.mutate({ enabled })}
    />
  );
}

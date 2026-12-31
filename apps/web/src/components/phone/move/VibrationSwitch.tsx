/** "Vibration" beside the look of the app: only in the phone design, and only where the phone can vibrate. */
import { useId, useState } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { buzz, canVibrate, setVibration, vibrationOn } from "../../../lib/phone-motion";
import { Label } from "../../ui/label";
import { Switch } from "../../ui/switch";

export function VibrationSwitch() {
  const frame = usePhoneFrame();
  const [on, setOn] = useState(vibrationOn);
  const id = useId();
  if (!frame || !canVibrate()) return null;
  return (
    <div className="mt-3 flex min-h-[56px] items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-2">
      <div className="min-w-0">
        <Label htmlFor={id} className="font-semibold">Vibration</Label>
        <p className="text-xs text-muted-foreground">A short buzz after saving, sending and approving. Kept on this phone.</p>
      </div>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={(next) => {
          setVibration(next);
          setOn(next);
          if (next) buzz("done");
        }}
      />
    </div>
  );
}

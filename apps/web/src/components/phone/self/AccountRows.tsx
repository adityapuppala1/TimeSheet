/** The two switches and the way out, on the Account tab of the phone design. */
import { LogOut, Moon, Rows4 } from "lucide-react";
import { useId } from "react";
import { useAccountActions } from "../../AccountMenu";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import "../../../phone-kit.css";
import "./self.css";

interface SwitchProps {
  icon: typeof Moon;
  title: string;
  text: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}

function SwitchRow({ icon: Icon, title, text, checked, onChange }: Readonly<SwitchProps>) {
  const id = useId();
  return (
    <li>
      <label htmlFor={id} className="self-switch">
        <span className="flex items-center gap-3">
          <span className="phone-tile" data-tone="main"><Icon aria-hidden="true" /></span>
          <span className="min-w-0">
            <span className="phone-item-title">{title}</span>
            <span className="phone-item-text">{text}</span>
          </span>
        </span>
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
      </label>
    </li>
  );
}

export function AppearanceSwitches({ dark, compact, onDark, onCompact }: Readonly<{ dark: boolean; compact: boolean; onDark: (on: boolean) => void; onCompact: (on: boolean) => void }>) {
  return (
    <ul className="phone-list">
      <SwitchRow icon={Moon} title="Dark appearance" text="Saved to your profile" checked={dark} onChange={onDark} />
      <SwitchRow icon={Rows4} title="Compact" text="More on the screen" checked={compact} onChange={onCompact} />
    </ul>
  );
}

export function SignOutButton() {
  const { signOut } = useAccountActions();
  return (
    <Button type="button" variant="outline" className="self-wide text-destructive" onClick={signOut}>
      <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />Sign out
    </Button>
  );
}

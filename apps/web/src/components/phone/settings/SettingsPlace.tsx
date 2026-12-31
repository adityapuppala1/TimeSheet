/** Workspace settings in the phone design: a list of areas, and each area as its own screen. The address stays ?tab=, so links and the back button work. */
import { permissions } from "@timesheet/shared";
import { ArrowLeft, UserPlus } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { settingsAreaColour } from "../../../lib/phone-area";
import { usePhoneFrame } from "../../../lib/phone-look";
import { useAuthStore } from "../../../store/auth";
import { settingsTabsFor } from "../../../utils/settings-tabs";
import { PageHead } from "../PageHead";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import { SETTINGS_GROUPS } from "./areas";
import { useLeaveArea } from "./leave-area";
import "./settings.css";

/** The area the address names, or "" for the list. `?billing=` is the payment page coming back. */
function areaIn(params: URLSearchParams, allowed: ReadonlySet<string>): string {
  const tab = params.get("tab");
  if (tab && allowed.has(tab)) return tab;
  return params.has("billing") && allowed.has("billing") ? "billing" : "";
}

export function useSettingsPlace(role: string | undefined, tab: string, setTab: (tab: string) => void) {
  const phone = usePhoneFrame();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const fromList = useRef(false);
  // Turned from the desktop width: the area that was on the screen stays, with what was typed in it, and the address follows.
  const wide = useRef(false);
  if (!phone) wide.current = true;
  // The list was on the screen, with this tab behind it: turned to the desktop width and back, it is the list again.
  const listOver = useRef<string | null>(null);
  const been = useRef(false);
  if (phone) been.current = true;
  const named = areaIn(params, settingsTabsFor(role));
  const turned = phone && wide.current && named !== tab && !(named === "" && listOver.current === tab);
  if (phone && !turned) {
    wide.current = false;
    listOver.current = named ? null : tab;
  }
  let shown = tab;
  if (phone && !turned) shown = named;

  useEffect(() => {
    if (turned) void navigate({ search: `?tab=${tab}` }, { replace: true });
  }, [turned]); // eslint-disable-line react-hooks/exhaustive-deps

  const onFocusCapture = useLeaveArea(phone, shown, params.has("section"));

  const open = (next: string) => {
    if (!phone) return setTab(next);
    if (!shown) fromList.current = true;
    void navigate({ search: `?tab=${next}` });
  };
  const back = () => {
    if (fromList.current) {
      fromList.current = false;
      void navigate(-1);
    } else void navigate({ search: "" }, { replace: true });
  };
  // `stays`: once this visit was on a phone, an opened area stays on the page.
  return { phone, shown, open, back, stays: been.current, onFocusCapture };
}

export function PhoneSettingsHead({ area, onBack, description }: Readonly<{ area: string; onBack: () => void; description: string }>) {
  const found = SETTINGS_GROUPS.flatMap((g) => g.areas).find((a) => a.value === area);
  if (!found) return <PageHead title="Workspace settings" description={description} />;
  return (
    <header className="phone-set-head">
      <button type="button" className="focus-ring" aria-label="Back to all settings" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
      </button>
      <div className="min-w-0">
        <h1 tabIndex={-1}>{found.name}</h1>
        <p>{found.text}</p>
      </div>
    </header>
  );
}

export function PhoneAreas({ role, onOpen }: Readonly<{ role: string | undefined; onOpen: (area: string) => void }>) {
  const allowed = settingsTabsFor(role);
  const users = useAuthStore((s) => s.user?.permissions.includes(permissions.USERS_MANAGE));
  return (
    <div className="phone-set-areas" data-tour="settings-tabs">
      {/* Not a settings tab: the page where people are added, which an admin looks for here. */}
      {users && (
        <PhoneSection title="People">
          <PhoneList>
            <PhoneItem icon={UserPlus} title="Users" text="Add, invite and manage sign-ins" to="/app/users" />
          </PhoneList>
        </PhoneSection>
      )}
      {SETTINGS_GROUPS.map((group) => {
        const areas = group.areas.filter((a) => allowed.has(a.value));
        if (areas.length === 0) return null;
        return (
          <PhoneSection key={group.name} title={group.name}>
            <PhoneList>
              {areas.map((a) => (
                <PhoneItem key={a.value} area={settingsAreaColour(a.value)} icon={a.icon} title={a.name} text={a.text} onClick={() => onOpen(a.value)} />
              ))}
            </PhoneList>
          </PhoneSection>
        );
      })}
    </div>
  );
}

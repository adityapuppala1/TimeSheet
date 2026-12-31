/** A checklist task that opens a part of joining or assets (D14). The system ticks it off when that part is done. */
import { Link } from "react-router";
import { HR_CHECKLIST_ACTION_LABELS, permissions, type HrChecklistAction } from "@timesheet/shared";
import { useAuthStore } from "../../store/auth";

const HR_TAB: Record<HrChecklistAction, string> = {
  DETAILS: "portal",
  POLICIES: "portal",
  ASSETS: "assets",
  ASSETS_BACK: "assets",
  BUDDY: "plan",
  FIRST_WEEK: "plan",
  GOALS: "plan",
  APPOINTMENT_LETTER: "letters",
  BACKGROUND_CHECK: "background",
  HANDOVER: "handover",
  CLEARANCE: "clearance",
  EXIT_LETTERS: "letters"
};

const OWN: Partial<Record<HrChecklistAction, string>> = { DETAILS: "/app/profile?tab=bank-ids", POLICIES: "/app/profile?tab=policies", ASSETS: "/app/my-assets", ASSETS_BACK: "/app/my-assets" };

interface Subject {
  id: string;
  preJoiner?: boolean;
}

export function actionPath(action: HrChecklistAction, subject: Subject, mode: "mine" | "hr", viewer: { id: string; hrView: boolean }): string | null {
  if (mode === "mine" && subject.id === viewer.id) return OWN[action] ?? null;
  if (!viewer.hrView) {
    if (HR_TAB[action] === "plan") return "/app/my-joiners";
    return HR_TAB[action] === "assets" ? "/app/people/assets" : null;
  }
  const id = encodeURIComponent(subject.id);
  if (subject.preJoiner) return `/app/people/onboarding/${id}?tab=${HR_TAB[action]}`;
  return HR_TAB[action] === "portal" ? `/app/people/${id}` : `/app/people/${id}#${HR_TAB[action]}`;
}

export function ChecklistActionLink({ action, subject, mode }: Readonly<{ action: HrChecklistAction; subject: Subject; mode: "mine" | "hr" }>) {
  const user = useAuthStore((s) => s.user);
  const to = actionPath(action, subject, mode, { id: user?.id ?? "", hrView: user?.permissions.includes(permissions.HR_VIEW) === true });
  if (!to) return null;
  return (
    <Link to={to} className="focus-ring inline-flex min-h-[44px] items-center rounded font-medium text-primary underline-offset-2 hover:underline">
      {`Open: ${HR_CHECKLIST_ACTION_LABELS[action]}`}
    </Link>
  );
}

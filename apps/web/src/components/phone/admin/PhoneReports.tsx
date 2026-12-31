/** Reports in the phone design: a list, then one report. The reports themselves are the page's own. */
import { ArrowLeft, BarChart3, CalendarCheck, FileSpreadsheet, FileText, FolderTree, ShieldCheck, Ticket, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Button } from "../../ui/button";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./admin.css";

export type ReportId = "timesheets" | "analytics" | "attendance" | "projects" | "tickets" | "status" | "attestations";

const REPORTS: { id: ReportId; icon: LucideIcon; title: string; text: string }[] = [
  { id: "timesheets", icon: FileSpreadsheet, title: "Timesheet report", text: "Filter, group and export" },
  { id: "analytics", icon: BarChart3, title: "Timesheet analytics", text: "Whether the hours were a reasonable amount" },
  { id: "attendance", icon: CalendarCheck, title: "Attendance and leave", text: "Days present, away and on leave" },
  { id: "projects", icon: FolderTree, title: "Project hours", text: "Logged hours per project" },
  { id: "tickets", icon: Ticket, title: "Tickets", text: "Figures and tickets by priority" },
  { id: "status", icon: FileText, title: "Status report", text: "A written summary of the work" },
  { id: "attestations", icon: ShieldCheck, title: "Work attestations", text: "Proof of approved hours for a client" }
];

/** Which report is open, kept in the address so that Back returns to the list. */
export function useOpenReport() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("report");
  const open = REPORTS.find((r) => r.id === asked)?.id ?? null;
  const show = (id: ReportId | null) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set("report", id);
      else next.delete("report");
      return next;
    });
  return { open, show };
}

/**
 * One part of the page: always shown on the desktop, on a phone only while its report is the open one. Once shown it stays,
 * out of sight, so that what was chosen or written in it survives the way back to the list and a turn of the screen.
 */
export function ReportPart({ phone, id, open, children }: Readonly<{ phone: boolean; id: ReportId; open: ReportId | null; children: ReactNode }>) {
  const visible = !phone || open === id;
  const [seen, setSeen] = useState(visible);
  if (visible && !seen) setSeen(true);
  if (!visible && !seen) return null;
  return <div className={visible ? "contents" : "hidden"}>{children}</div>;
}

export function PhoneReports({ open, onShow, attendance }: Readonly<{ open: ReportId | null; onShow: (id: ReportId | null) => void; attendance: boolean }>) {
  if (open) {
    return (
      <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => onShow(null)}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All reports
      </Button>
    );
  }
  return (
    <PhoneSection title="Reports">
      <PhoneList>
        {REPORTS.filter((r) => r.id !== "attendance" || attendance).map((r) => <PhoneItem key={r.id} icon={r.icon} title={r.title} text={r.text} onClick={() => onShow(r.id)} />)}
      </PhoneList>
    </PhoneSection>
  );
}

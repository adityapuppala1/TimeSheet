/** How a punch was made, in words. One list for the person's own day, the team's pages and the map. */
import type { AttendanceSourceKind } from "@prisma/client";

const SOURCE_LABELS: Record<AttendanceSourceKind, string> = {
  WEB: "Web",
  API: "API",
  WEBHOOK: "Integration",
  MCP: "AI assistant",
  CSV: "Import",
  REGULARIZATION: "Correction",
  KIOSK: "Kiosk"
};

/** The phone apps add their name to the browser's own (WorkspaceActivity.java, WorkspaceViewController.swift). Anyone can send that name: it is a label for people, never proof of a device. */
export const isPhoneApp = (userAgent: string | null | undefined): boolean => /(?:^|\s)TimeSphereApp\//.test(userAgent ?? "");

/** A named integration ("Front door biometric") says more than its kind ever could. */
export function punchSourceLabel(record: { source: AttendanceSourceKind; sourceRef?: { name: string } | null; userAgent: string | null }): string {
  if (record.sourceRef?.name) return record.sourceRef.name;
  return record.source === "WEB" && isPhoneApp(record.userAgent) ? "Phone app" : SOURCE_LABELS[record.source];
}

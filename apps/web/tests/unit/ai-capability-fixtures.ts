/** Invented capabilities for the AI tab tests. */
import type { AutonomyEntry } from "../../src/services/api";

export function capability(id: string, over: Partial<AutonomyEntry> = {}): AutonomyEntry {
  return {
    capability: id,
    title: id,
    description: `Does ${id}.`,
    requestedLevel: "SUGGEST",
    effectiveLevel: "SUGGEST",
    maxLevel: "SUGGEST",
    clampedReason: null,
    ceilingReason: null,
    actsOnUntrustedInput: false,
    featureEnabled: true,
    claimedBy: null,
    featureToggle: null,
    area: "tickets",
    reads: null,
    control: { source: "ai", key: `${id}Enabled` },
    enabled: true,
    lockedReason: null,
    options: [],
    usage: { sharedWith: null, calls30d: 0, failures30d: 0, costUsd30d: 0, lastUsedAt: null },
    ...over
  };
}

export const CATALOGUE: AutonomyEntry[] = [
  capability("triage", {
    title: "Ticket triage",
    actsOnUntrustedInput: true,
    requestedLevel: "AUTO_APPLY",
    effectiveLevel: "AUTO_APPLY",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "Triage never goes further.",
    reads: "Reads the ticket text.",
    usage: { sharedWith: null, calls30d: 40, failures30d: 0, costUsd30d: 1.5, lastUsedAt: "2026-12-20T10:00:00.000Z" }
  }),
  capability("standup", {
    title: "Personal stand-up",
    area: "reports",
    enabled: false,
    usage: { sharedWith: null, calls30d: 2, failures30d: 1, costUsd30d: 0.004, lastUsedAt: "2026-12-01T10:00:00.000Z" }
  }),
  capability("hr_job_description", { title: "Job description draft", area: "hiring", control: { source: "hrms", key: "JOB_DESCRIPTION" }, enabled: false, lockedReason: "Hiring is switched off." }),
  capability("hr_policy_answers", { title: "Answers from policies", area: "people", control: { source: "hrms", key: "POLICY_ANSWERS" } }),
  capability("attendance_insights", {
    title: "Attendance insights",
    area: "attendance",
    control: { source: "attendance", key: "aiInsights" },
    options: [
      { key: "self", label: "For each person", hint: "Their own figures.", enabled: true },
      { key: "manager", label: "For managers", hint: "Their team's figures.", enabled: false },
      { key: "org", label: "For the organisation", hint: "Company figures.", enabled: false }
    ]
  }),
  capability("schedule_adjustment", { title: "Fix schedule conflicts", area: "planning", control: null, usage: null })
];
